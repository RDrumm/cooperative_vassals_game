/**
 * Regression tests for what training at the hold (#508) rests on, written before it and passing on the code from before:
 * a seat's view goes to nobody who does not hold a seat, another seat's supply is in no view or QA reveal, and a unit
 * standing at its own hold is not shown to a seat that has no vision or intel there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSetSupply, qaSpawnUnit } from "../src/world/qa.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
/** An amount nothing else in a view is likely to be. */
const MARKER = 87;

describe("what training must not loosen", () => {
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
  function game(): Promise<string> {
    return createGame(db.pool, wall, {
      map: FIXTURE_MAP, seed: 1, sandbox: true, randomRaiders: false, accountIds: accountIds.slice(0, 2),
      ruleset: { vision_radius_hops: 1, unit_vision_radius_hops: 1 },
    });
  }

  function get(url: string, headers: Record<string, string>): Promise<LightMyRequestResponse> {
    return app.inject({ method: "GET", url, headers });
  }

  const asPlayer = (index: number): Record<string, string> => ({ authorization: `Bearer ${tokens[index] as string}` });
  const qa = { "x-qa-token": TOKEN };

  /** Guards who is sent a view at all: not a stranger, not a caller without a token, not an account that lost its seat. */
  it("sends no view to anyone without a seat", async () => {
    const id = await game();
    assert.equal((await get(`/games/${id}/view`, asPlayer(1))).statusCode, 200, "control");
    assert.equal((await get(`/games/${id}/view`, asPlayer(2))).statusCode, 404);
    assert.equal((await get(`/games/${id}/view`, {})).statusCode, 401);
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1 AND index = 1", [id]);
    assert.equal((await get(`/games/${id}/view`, asPlayer(1))).statusCode, 404);
    assert.equal((await get(`/games/${randomUUID()}/view`, asPlayer(0))).statusCode, 404);
  });

  /** Guards the supply being its owner's only: another seat's view and the QA reveal carry none of it. */
  it("sends a seat's supply to no other seat and not in the reveal", async () => {
    const id = await game();
    await qaSetSupply({ pool: db.pool, wall, handlers: worldHandlers }, id, 0, "food", MARKER);
    const own = (await get(`/games/${id}/view`, asPlayer(0))).body;
    assert.ok(own.includes(`"amount":${String(MARKER)}`), "control");
    assert.equal((await get(`/games/${id}/view`, asPlayer(1))).body.includes(`"amount":${String(MARKER)}`), false);
    const reveal = await get(`/qa/games/${id}/reveal`, qa);
    assert.equal(reveal.statusCode, 200);
    assert.equal(reveal.body.includes(`"amount":${String(MARKER)}`), false);
    assert.equal("supply" in reveal.json<Record<string, unknown>>(), false);
  });

  /** Guards a unit at its own hold being hidden from a seat that neither sees nor knows the space. */
  it("shows a unit at its hold to no seat without vision there", async () => {
    const id = await game();
    const { unitId } = await qaSpawnUnit(
      { pool: db.pool, wall, handlers: worldHandlers }, id, { kind: "soldier", seat: 0, space: "A_hold" });
    assert.ok((await get(`/games/${id}/view`, asPlayer(0))).body.includes(unitId), "control");
    assert.equal((await get(`/games/${id}/view`, asPlayer(1))).body.includes(unitId), false);
  });
});
