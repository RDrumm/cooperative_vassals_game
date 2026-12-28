/**
 * Regression tests for who is sent a seat's view at all, written before the supply joined it (#502) and passing on the
 * code from before: the player view goes to the account that holds a seat of the game and to nobody else, and view-as
 * needs the QA token and a sandbox game. Whatever the view carries rests on these refusals.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";

describe("who is sent a seat's view", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000 }),
      pool: db.pool,
      wall,
    });
    accountIds = [];
    tokens = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accountIds.push(registered.account_id);
      tokens.push(registered.token);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** A game in which only Alice and Bob hold a seat. */
  function game(sandbox: boolean): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds: accountIds.slice(0, 2) });
  }

  function get(url: string, headers: Record<string, string>): Promise<LightMyRequestResponse> {
    return app.inject({ method: "GET", url, headers });
  }

  const asPlayer = (index: number): Record<string, string> => ({ authorization: `Bearer ${tokens[index] as string}` });

  /** Guards that an account with no seat in a game, no token at all and an unknown game each get no view. */
  it("sends no view to an account without a seat, or without a token", async () => {
    const id = await game(false);
    assert.equal((await get(`/games/${id}/view`, asPlayer(0))).statusCode, 200, "control");
    const outsider = await get(`/games/${id}/view`, asPlayer(2));
    assert.equal(outsider.statusCode, 404);
    assert.equal(outsider.body, (await get(`/games/${randomUUID()}/view`, asPlayer(2))).body);
    assert.equal((await get(`/games/${id}/view`, {})).statusCode, 401);
  });

  /** Guards that an account that lost its seat gets no view of it any more. */
  it("sends no view to an account that no longer holds the seat", async () => {
    const id = await game(false);
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1 AND index = 1", [id]);
    assert.equal((await get(`/games/${id}/view`, asPlayer(1))).statusCode, 404);
  });

  /** Guards view-as: no token and a player's token are refused, and so is a game that is not a sandbox. */
  it("serves view-as only with the QA token, on a sandbox game", async () => {
    const sandbox = await game(true);
    const real = await game(false);
    const qa = { "x-qa-token": TOKEN };
    assert.equal((await get(`/qa/games/${sandbox}/view/0`, qa)).statusCode, 200, "control");
    assert.equal((await get(`/qa/games/${sandbox}/view/0`, {})).statusCode, 401);
    assert.equal((await get(`/qa/games/${sandbox}/view/0`, asPlayer(0))).statusCode, 401);
    assert.equal((await get(`/qa/games/${real}/view/0`, qa)).statusCode, 403);
  });
});
