/**
 * Regression tests written before raiders replaced the enemy marker (#415): everything a player was not sent about an
 * enemy, and everything the QA enemy tools refused, stays that way. They pass against the marker and against raiders,
 * so they use only spaces outside the King's land, one enemy to a space, and a paused clock.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const TOKEN = "qa-token-0123456789-abcdef";

describe("hidden enemies stay hidden", () => {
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
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 10_000 }),
      pool: db.pool,
      wall,
    });
    accountIds = [];
    tokens = [];
    for (const name of ["Alice", "Bob"]) {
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

  const qa = (method: "GET" | "POST", url: string, payload?: object, token = TOKEN): Promise<LightMyRequestResponse> =>
    app.inject({ method, url, headers: { "x-qa-token": token }, ...(payload === undefined ? {} : { payload }) });

  async function pausedGame(): Promise<string> {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, accountIds });
    assert.equal((await qa("POST", `/qa/games/${id}/pause`, {})).statusCode, 200);
    return id;
  }

  async function spawnEnemy(id: string, space: string): Promise<string> {
    const response = await qa("POST", `/qa/games/${id}/units`, { kind: "enemy", space });
    assert.equal(response.statusCode, 201, response.body);
    return response.json<{ unitId: string }>().unitId;
  }

  async function intel(id: string, seat: number, space: string, percent: number): Promise<void> {
    assert.equal((await qa("POST", `/qa/games/${id}/intel`, { seat, space, percent })).statusCode, 200);
  }

  async function view(id: string, seat: number): Promise<{ view: SeatView; body: string }> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${id}/view`,
      headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return { view: response.json<SeatView>(), body: response.body };
  }

  /** Everything in a view but the two fields that move for any event in the game. */
  const content = (seen: SeatView): unknown => ({ ...seen, revision: 0, serverTime: 0 });

  /** Guards the filter: no intel, part intel, another seat's intel, and full intel outside vision each leave the view as it was, with no id in it. */
  it("leaves no trace of an enemy the seat may not see", async () => {
    const id = await pausedGame();
    await intel(id, 0, "a1", 99);
    await intel(id, 1, "a2", 100);
    await intel(id, 0, "b1", 100);
    const before = (await view(id, 0)).view;
    const hidden = [
      await spawnEnemy(id, "a1"),
      await spawnEnemy(id, "a2"),
      await spawnEnemy(id, "b1"),
      await spawnEnemy(id, "c1"),
    ];
    const after = await view(id, 0);
    assert.deepEqual(content(after.view), content(before));
    for (const enemy of hidden) {
      assert.equal(after.body.includes(enemy), false);
    }
  });

  /** Guards the entry's shape: a seen enemy is its id and space and nothing else, whatever is stored about it, and only to the seat whose intel it is. */
  it("sends a seen enemy as its id and space only", async () => {
    const id = await pausedGame();
    const enemy = await spawnEnemy(id, "a1");
    await intel(id, 0, "a1", 100);
    assert.deepEqual((await view(id, 0)).view.units.enemies, [{ id: enemy, space: "a1" }]);
    assert.deepEqual((await view(id, 1)).view.units.enemies, []);
    assert.equal((await view(id, 1)).body.includes(enemy), false);
  });

  /** Guards the QA tools: they refuse a game that is not a sandbox, a bad token, an unknown space and a seat on an enemy, and leave no enemy behind. */
  it("refuses the enemy tools what they refused before", async () => {
    const real = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, accountIds });
    const sandbox = await pausedGame();
    const body = { kind: "enemy", space: "a1" };
    const enemy = await spawnEnemy(sandbox, "a2");
    for (const [response, status, code] of [
      [await qa("POST", `/qa/games/${real}/units`, body), 403, "not_sandbox"],
      [await qa("POST", `/qa/games/${real}/units/${enemy}/remove`, {}), 403, "not_sandbox"],
      [await qa("GET", `/qa/games/${real}/reveal`), 403, "not_sandbox"],
      [await qa("POST", `/qa/games/${sandbox}/units`, body, "wrong-token-value"), 401, "unauthorized"],
      [await qa("POST", `/qa/games/${sandbox}/units`, { kind: "enemy", space: "nowhere" }), 400, "unknown_space"],
      [await qa("POST", `/qa/games/${sandbox}/units`, { ...body, seat: 0 }), 400, "bad_request"],
    ] as const) {
      assert.equal(response.statusCode, status, response.body);
      assert.equal(response.json<{ error: { code: string } }>().error.code, code);
    }
    const stored = await db.pool.query<{ id: string }>("SELECT id FROM enemies");
    assert.deepEqual(stored.rows.map((row) => row.id), [enemy]);
  });

  /** Guards the routes: no player route lists the game's enemies, with the seat's token or without. */
  it("has no player route that reveals enemies", async () => {
    const id = await pausedGame();
    await spawnEnemy(id, "a1");
    for (const url of [`/games/${id}/reveal`, `/games/${id}/enemies`]) {
      const response = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${tokens[0] as string}` } });
      assert.equal(response.statusCode, 404, url);
    }
  });
});
