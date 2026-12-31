/**
 * Covers the QA command that makes a raider raid at once (#466): that it raids by the normal rules (damage, a battle
 * when the raided space or the raider's own is protected, nothing while fighting), keeps the raider's queued raids, is
 * logged as a `qa` event, what it refuses, and the CLI command. The raid rules themselves are in `raids.test.ts`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { HELP, runCli } from "../src/qa-cli.ts";
import type { FetchLike } from "../src/qa-cli.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const TOKEN = "qa-token-0123456789-abcdef";

describe("QA raid command", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  async function start(overrides: Partial<Config> = {}): Promise<void> {
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 10_000, ...overrides }),
      pool: db.pool,
      wall,
    });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    await start();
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

  /** What a raid on an undamaged road says it hit. */
  const ROAD_HIT = [{ kind: "road", seat: null, level: 1, taken: [] }];

  function game(sandbox = true): Promise<string> {
    return createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox,
      accountIds,
      ...(sandbox ? { randomRaiders: false } : {}),
      // Nobody ever hits, so a fight lasts as long as a test.
      ruleset: { ...FLAT_GROUND, soldier_hit_percent: 0, raider_hit_percent: 0 },
    });
  }

  function post(url: string, payload: object, headers: Record<string, string> = { "x-qa-token": TOKEN }): Promise<LightMyRequestResponse> {
    return app.inject({ method: "POST", url, headers, payload });
  }

  const raidUrl = (id: string, raider: string): string => `/qa/games/${id}/units/${raider}/raid`;

  /** Calls the route and returns what the answer says the raid did. */
  async function raidNow(id: string, raider: string): Promise<unknown> {
    const response = await post(raidUrl(id, raider), {});
    assert.equal(response.statusCode, 200, response.body);
    const answer = response.json<{ unitId: string; raid: unknown }>();
    assert.equal(answer.unitId, raider);
    return answer.raid;
  }

  async function spawn(id: string, payload: object): Promise<string> {
    const response = await post(`/qa/games/${id}/units`, payload);
    assert.equal(response.statusCode, 201, response.body);
    return response.json<{ unitId: string }>().unitId;
  }

  const raider = (id: string, space: string): Promise<string> => spawn(id, { kind: "enemy", space });
  const soldier = (id: string, space: string): Promise<string> => spawn(id, { kind: "soldier", seat: 0, space });
  const scout = (id: string, space: string): Promise<string> => spawn(id, { kind: "scout", seat: 0, space });

  async function column(sql: string, id: string): Promise<string[]> {
    const rows = await db.pool.query<{ value: string }>(sql, [id]);
    return rows.rows.map((row) => row.value);
  }

  const damaged = (id: string): Promise<string[]> =>
    column("SELECT space AS value FROM space_damage WHERE game_id = $1 ORDER BY 1", id);
  const fights = (id: string): Promise<string[]> =>
    column("SELECT space AS value FROM fights WHERE game_id = $1 ORDER BY 1", id);
  const raiderSpace = (id: string): Promise<string[]> =>
    column("SELECT space AS value FROM enemies WHERE game_id = $1", id);
  const queuedRaids = (id: string): Promise<string[]> =>
    column("SELECT due_at AS value FROM events WHERE game_id = $1 AND kind = 'raider_raid' ORDER BY due_at", id);

  async function state(id: string): Promise<unknown> {
    const tables: Record<string, unknown> = {};
    for (const table of ["units", "enemies", "space_damage", "fights", "events", "event_log"]) {
      const rows = await db.pool.query(`SELECT * FROM ${table} WHERE game_id = $1 ORDER BY 1, 2, 3`, [id]);
      tables[table] = rows.rows;
    }
    tables["games"] = (await db.pool.query("SELECT * FROM games WHERE id = $1", [id])).rows;
    return tables;
  }

  async function assertRefused(url: string, headers: Record<string, string>, status: number, code: string): Promise<void> {
    const response = await post(url, {}, headers);
    assert.equal(response.statusCode, status, response.body);
    assert.equal(response.json<{ error: { code: string } }>().error.code, code);
  }

  /** Guards the point of the command: an unprotected road is damaged without time passing, the queued raids stay, and the raid is logged as `qa`. */
  it("damages a road at once and keeps the raider's queued raids", async () => {
    const id = await game();
    const enemy = await raider(id, "c1");
    const queued = await queuedRaids(id);
    assert.equal(queued.length, 3);
    assert.deepEqual(await raidNow(id, enemy), { target: "c1", damaged: true, movedTo: null, hit: ROAD_HIT, fighting: false });
    assert.deepEqual(await damaged(id), ["c1"]);
    assert.deepEqual(await queuedRaids(id), queued);
    const log = await db.pool.query<{ actor: string; outcome: unknown }>(
      "SELECT actor, outcome FROM event_log WHERE game_id = $1 AND kind = 'qa_raid'",
      [id],
    );
    const outcome = { enemyId: enemy, target: "c1", damaged: true, movedTo: null, hit: ROAD_HIT, fighting: false };
    assert.deepEqual(log.rows, [{ actor: "qa", outcome }]);
  });

  /** Guards the normal protection rules: a protected target, or a protected space of the raider's own (#441), starts a battle and damages nothing. */
  it("starts a battle when the raided space or the raider's own is protected", async () => {
    const cases = [
      { from: "A_hold", soldierAt: "a1", scoutAt: "a1" },
      // Full intel on hub and the spaces beside it (a2, not a1): only the raider's own space is protected.
      { from: "a2", soldierAt: "a1", scoutAt: "hub" },
    ];
    for (const { from, soldierAt, scoutAt } of cases) {
      const id = await game();
      await soldier(id, soldierAt);
      await scout(id, scoutAt);
      // No raider appears on a hold, so it is moved there.
      const enemy = await raider(id, from === "A_hold" ? "b2" : from);
      await db.pool.query("UPDATE enemies SET space = $2 WHERE game_id = $1", [id, from]);
      // The Scout needs a few hours at most to bring its ground to full intel; no raid is due that soon.
      wall.advance(3 * 3_600_000);
      const did = (await raidNow(id, enemy)) as { damaged: boolean; movedTo: string; fighting: boolean };
      // The raid that starts a fight did not find one running.
      assert.deepEqual([did.damaged, did.movedTo, did.fighting], [false, soldierAt, false], from);
      assert.deepEqual(await damaged(id), [], from);
      assert.deepEqual(await raiderSpace(id), [soldierAt], from);
      assert.deepEqual(await fights(id), [soldierAt], from);
    }
  });

  /** Guards that the command does not get past the rule that a fighting raider does not raid, and that the answer says why nothing happened. */
  it("does nothing while the raider fights", async () => {
    const id = await game();
    await soldier(id, "a1");
    await scout(id, "a1");
    const enemy = await raider(id, "a1");
    wall.advance(3 * 3_600_000);
    await raidNow(id, enemy);
    assert.deepEqual(await fights(id), ["a1"]);
    assert.deepEqual(await raidNow(id, enemy), { target: null, damaged: false, movedTo: null, hit: [], fighting: true });
    assert.deepEqual(await damaged(id), []);
    assert.deepEqual(await raiderSpace(id), ["a1"]);
  });

  /** Guards that a raid with no road to damage is told apart from one skipped for a fight, and that each call answers with its own raid. */
  it("says when a raid found nothing to damage", async () => {
    const id = await game();
    const enemy = await raider(id, "c1");
    assert.deepEqual(await raidNow(id, enemy), { target: "c1", damaged: true, movedTo: null, hit: ROAD_HIT, fighting: false });
    assert.deepEqual(await raidNow(id, enemy), { target: null, damaged: false, movedTo: null, hit: [], fighting: false });
  });

  /** Guards ids that are no raider of this game: unknown, malformed, a unit's and another game's raider are 404, with nothing changed or logged. */
  it("refuses an id that is not a raider of the game", async () => {
    const id = await game();
    const unit = await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a1" });
    const elsewhere = await raider(await game(), "a2");
    const before = await state(id);
    for (const other of [randomUUID(), "not-a-uuid", unit, elsewhere]) {
      await assertRefused(raidUrl(id, other), { "x-qa-token": TOKEN }, 404, "raider_not_found");
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards the token: none, a wrong one and a player's session token get 401 and nothing changes. */
  it("is refused without the QA token", async () => {
    const id = await game();
    const enemy = await raider(id, "a2");
    const before = await state(id);
    const player = tokens[0] as string;
    for (const headers of [
      {},
      { "x-qa-token": "x".repeat(TOKEN.length) },
      { "x-qa-token": player },
      { authorization: `Bearer ${player}` },
    ] as Record<string, string>[]) {
      await assertRefused(raidUrl(id, enemy), headers, 401, "unauthorized");
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards the sandbox rule and finished and unknown games: the call is refused and nothing changes. */
  it("is refused in a real game, a finished game and an unknown game", async () => {
    const real = await game(false);
    const finished = await game();
    const enemy = await raider(finished, "a2");
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [finished]);
    for (const [id, status, code] of [
      [real, 403, "not_sandbox"],
      [finished, 409, "game_finished"],
    ] as const) {
      const before = await state(id);
      for (const other of [enemy, "not-a-uuid"]) {
        await assertRefused(raidUrl(id, other), { "x-qa-token": TOKEN }, status, code);
      }
      assert.deepEqual(await state(id), before);
    }
    await assertRefused(raidUrl(randomUUID(), enemy), { "x-qa-token": TOKEN }, 404, "game_not_found");
  });

  /** Guards that with QA off the route does not exist. */
  it("is not served when QA is off", async () => {
    const id = await game();
    const enemy = await raider(id, "a2");
    await app.close();
    await start({ qaEnabled: false });
    await assertRefused(raidUrl(id, enemy), { "x-qa-token": TOKEN }, 404, "not_found");
  });

  /** Guards the CLI: `raid` is in the help, calls the route and prints its JSON, and bad arguments are a usage error. */
  it("has a CLI command", async () => {
    const id = await game();
    const enemy = await raider(id, "a2");
    const fetchViaInject: FetchLike = async (url, init) => {
      const response = await app.inject({
        method: init.method as "GET" | "POST",
        url: new URL(url).pathname,
        headers: init.headers,
        ...(init.body === undefined ? {} : { payload: init.body }),
      });
      return { status: response.statusCode, text: () => Promise.resolve(response.body) };
    };
    let out = "";
    let err = "";
    const run = (args: string[]): Promise<number> =>
      runCli(args, {
        env: { QA_URL: "http://qa.test", QA_TOKEN: TOKEN },
        fetch: fetchViaInject,
        out: (text) => { out += text; },
        err: (text) => { err += text; },
      });
    assert.ok(HELP.includes("  raid <game> <raider> "));
    assert.equal(await run(["raid", id, enemy]), 0, err);
    const printed = JSON.parse(out) as { unitId: string; raid: { damaged: boolean } };
    assert.deepEqual([printed.unitId, printed.raid.damaged], [enemy, true]);
    assert.deepEqual(await damaged(id), ["a1"]);
    assert.equal(await run(["raid", id]), 2);
    assert.equal(await run(["raid", id, enemy, "extra"]), 2);
  });
});
