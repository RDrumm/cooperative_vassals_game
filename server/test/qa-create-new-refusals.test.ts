/**
 * What games with generated maps refuse that the fixed map did not (#334): seat counts under four, map settings the
 * generator cannot build, and units on or ordered to roadless Mountains or water. It uses only HTTP routes and
 * `createGame` options that existed before #334, so it can be run against that code, where every case fails.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const TOKEN = "qa-token-0123456789-abcdef";

interface Reveal {
  map: { spaces: string[]; terrain: Record<string, string>; edges: { from: string; to: string }[] };
  units: { id: string }[];
}

describe("new refusals of #334", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let accountId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000 }),
      pool: db.pool,
      wall: new FakeWallClock(),
    });
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name: "Alice" } });
    accountId = response.json<{ account_id: string }>().account_id;
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const post = (url: string, payload: object): Promise<LightMyRequestResponse> =>
    app.inject({ method: "POST", url, headers: { "x-qa-token": TOKEN }, payload });

  const code = (response: LightMyRequestResponse): string => response.json<{ error: { code: string } }>().error.code;

  /** Guards that the create route refuses one, two and three seats and makes no game. */
  it("refuses fewer than four seats", async () => {
    for (const seats of [1, 2, 3]) {
      const response = await post("/qa/games", { accountIds: [accountId], seats });
      assert.equal(response.statusCode, 400, String(seats));
    }
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 0);
  });

  /** Guards that settings the ruleset accepts but no map can be built from are a 400 and store nothing. */
  it("refuses map settings the generator cannot build", async () => {
    await assert.rejects(
      createGame(db.pool, new FakeWallClock(), { seed: 1, ruleset: { map_hold_spacing_hexes: 2 } }),
      { statusCode: 400, code: "invalid_map_settings" },
    );
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 0);
  });

  /** Guards that a unit can be neither spawned on nor ordered to Mountains or water without a road. */
  it("refuses roadless mountains and rivers", async () => {
    const created = await post("/qa/games", { accountIds: [accountId], seed: 1 });
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json<{ id: string }>().id;
    const revealed = await app.inject({ url: `/qa/games/${id}/reveal`, headers: { "x-qa-token": TOKEN } });
    const { map, units } = revealed.json<Reveal>();
    const roaded = new Set(map.edges.flatMap((edge) => [edge.from, edge.to]));
    const wall = map.spaces.find(
      (space) => ["mountains", "river", "lake"].includes(map.terrain[space] ?? "") && !roaded.has(space),
    );
    assert.ok(wall !== undefined, "the map has roadless mountains or river");
    const spawn = await post(`/qa/games/${id}/units`, { kind: "scout", seat: 0, space: wall });
    assert.deepEqual([spawn.statusCode, code(spawn)], [400, "impassable_space"]);
    const order = await post(`/qa/games/${id}/units/${units[0]?.id ?? ""}/order`, { destination: wall });
    assert.deepEqual([order.statusCode, code(order)], [400, "unreachable_space"]);
  });
});
