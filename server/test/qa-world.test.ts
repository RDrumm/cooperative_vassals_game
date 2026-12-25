/** Covers the QA tools for units, orders and fog (#200): spawn, remove, order at once, set intel and reveal-all, what each refuses, how each is logged, that reveal-all stays out of every player route, and the CLI commands. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { HELP, runCli } from "../src/qa-cli.ts";
import type { FetchLike } from "../src/qa-cli.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaSpawnUnit } from "../src/world/qa.ts";
import type { RevealView } from "../src/world/qa-reveal.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
const SECRET = "the-secret-body";
/** A hop along an undamaged road into an open space. */
const HOP_MS = 300_000;
/** Game time a Scout needs to fill an open space's intel. */
const RISE_MS = 3_600_000;
const HOUR = 3_600_000;

type Call = readonly ["GET" | "POST", string, object?];

/** The routes added by #200, with a valid body each. */
const newCalls = (id: string, unit: string): Call[] => [
  ["POST", `/qa/games/${id}/units`, { seat: 0, kind: "scout", space: "A_hold" }],
  ["POST", `/qa/games/${id}/units`, { kind: "enemy", space: "A_hold" }],
  ["POST", `/qa/games/${id}/units/${unit}/remove`, {}],
  ["POST", `/qa/games/${id}/units/${unit}/order`, { destination: "a1" }],
  ["POST", `/qa/games/${id}/intel`, { seat: 0, space: "a1", percent: 100 }],
  ["GET", `/qa/games/${id}/reveal`],
];

describe("QA tools for units, orders and fog", () => {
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

  function send(call: Call, headers: Record<string, string>): Promise<LightMyRequestResponse> {
    const [method, url, payload] = call;
    return app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  }

  const asQa = (...call: Call): Promise<LightMyRequestResponse> => send(call, { "x-qa-token": TOKEN });

  function game(sandbox = true): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds });
  }

  async function ok<T>(...call: Call): Promise<T> {
    const response = await asQa(...call);
    assert.ok(response.statusCode === 200 || response.statusCode === 201, `${call[1]}: ${response.body}`);
    return response.json<T>();
  }

  async function spawn(id: string, kind: string, space: string, seat?: number): Promise<string> {
    const body = seat === undefined ? { kind, space } : { seat, kind, space };
    return (await ok<{ unitId: string }>("POST", `/qa/games/${id}/units`, body)).unitId;
  }

  const order = (id: string, unit: string, destination: string): Promise<{ orderId: string }> =>
    ok("POST", `/qa/games/${id}/units/${unit}/order`, { destination });

  const setIntel = (id: string, seat: number, space: string, percent: number): Promise<unknown> =>
    ok("POST", `/qa/games/${id}/intel`, { seat, space, percent });

  const viewAs = (id: string, seat: number): Promise<SeatView> => ok("GET", `/qa/games/${id}/view/${String(seat)}`);

  const reveal = (id: string): Promise<RevealView> => ok("GET", `/qa/games/${id}/reveal`);

  async function playerView(id: string, seat: number): Promise<LightMyRequestResponse> {
    const response = await send(["GET", `/games/${id}/view`], { authorization: `Bearer ${tokens[seat] as string}` });
    assert.equal(response.statusCode, 200);
    return response;
  }

  async function state(gameId: string): Promise<unknown> {
    const tables: Record<string, unknown> = {};
    for (const table of ["units", "enemies", "intel", "orders", "bearers", "events", "event_log", "messages"]) {
      const rows = await db.pool.query(`SELECT * FROM ${table} WHERE game_id = $1 ORDER BY 1, 2, 3`, [gameId]);
      tables[table] = rows.rows;
    }
    tables["games"] = (await db.pool.query("SELECT * FROM games WHERE id = $1", [gameId])).rows;
    return tables;
  }

  async function assertRefused(call: Call, status: number, code: string): Promise<void> {
    const response = await asQa(...call);
    assert.equal(response.statusCode, status, `${call[1]} ${JSON.stringify(call[2])}: ${response.body}`);
    assert.equal(response.json<{ error: { code: string } }>().error.code, code, call[1]);
  }

  async function qaLog(id: string, kind: string): Promise<{ actor: string; payload: unknown; outcome: unknown }[]> {
    const rows = await db.pool.query<{ actor: string; payload: unknown; outcome: unknown }>(
      "SELECT actor, payload, outcome FROM event_log WHERE game_id = $1 AND kind = $2 ORDER BY due_at, sequence",
      [id, kind],
    );
    return rows.rows;
  }

  async function unitRow(unit: string): Promise<{ space: string; destination: string | null } | undefined> {
    const rows = await db.pool.query<{ space: string; destination: string | null }>(
      "SELECT space, destination FROM units WHERE id = $1",
      [unit],
    );
    return rows.rows[0];
  }

  /** Guards the token on every new route: none, a wrong one and a player's session token get the same 401 and change nothing. */
  it("refuses every new route without the QA token, a player's token included", async () => {
    const id = await game();
    const unit = await spawn(id, "soldier", "A_hold", 0);
    const before = await state(id);
    for (const call of newCalls(id, unit)) {
      const missing = await send(call, {});
      assert.equal(missing.statusCode, 401, call[1]);
      for (const headers of [
        { "x-qa-token": "x".repeat(TOKEN.length) },
        { authorization: `Bearer ${tokens[0] as string}` },
        { "x-qa-token": tokens[0] as string },
      ] as Record<string, string>[]) {
        const refused = await send(call, headers);
        assert.equal(refused.statusCode, 401, call[1]);
        assert.equal(refused.body, missing.body, call[1]);
      }
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards the rate limit on every new route: with a budget of 3 a minute, three wrong tokens are refused with 401 and the next call, even with the right token, gets 429 and changes nothing. Fails if a new route is registered outside the limited scope or the limiter is dropped. */
  it("rate limits every new route", async () => {
    const id = await game();
    const unit = await spawn(id, "soldier", "A_hold", 0);
    const before = await state(id);
    for (const call of newCalls(id, unit)) {
      await app.close();
      await start({ qaRateLimit: 3 });
      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push((await send(call, { "x-qa-token": "x".repeat(TOKEN.length) })).statusCode);
      }
      assert.deepEqual(statuses, [401, 401, 401], call[1]);
      await assertRefused(call, 429, "rate_limited");
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards the sandbox rule on every new route: a real game answers 403 not_sandbox and nothing in it changes or is logged. */
  it("refuses a real game on every new route", async () => {
    const id = await game(false);
    const unit = randomUUID();
    await db.pool.query("INSERT INTO units (game_id, id, seat, kind, space) VALUES ($1, $2, 0, 'soldier', 'A_hold')", [id, unit]);
    wall.advance(1000);
    const before = await state(id);
    for (const call of newCalls(id, unit)) {
      await assertRefused(call, 403, "not_sandbox");
    }
    // A malformed unit id must not skip the sandbox check.
    await assertRefused(["POST", `/qa/games/${id}/units/nope/remove`, {}], 403, "not_sandbox");
    await assertRefused(["POST", `/qa/games/${id}/units/nope/order`, { destination: "a1" }], 403, "not_sandbox");
    assert.deepEqual(await state(id), before);
  });

  /** Guards finished, unknown and malformed games on every new route: 409 for a finished one, 404 otherwise, and no change. */
  it("refuses finished and unknown games on every new route", async () => {
    const id = await game();
    const unit = await spawn(id, "soldier", "A_hold", 0);
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
    const before = await state(id);
    for (const call of newCalls(id, unit)) {
      await assertRefused(call, 409, "game_finished");
    }
    assert.deepEqual(await state(id), before);
    for (const unknown of [randomUUID(), "not-a-uuid"]) {
      for (const call of newCalls(unknown, unit)) {
        await assertRefused(call, 404, "game_not_found");
      }
    }
  });

  /** Guards that with QA off none of the new routes exists, even with the right token. */
  it("serves none of the new routes when QA is off", async () => {
    const id = await game();
    await app.close();
    await start({ qaEnabled: false });
    for (const call of newCalls(id, randomUUID())) {
      await assertRefused(call, 404, "not_found");
    }
  });

  /** Guards the race where a game finishes after the sandbox check: the command answers 409 and queues, changes and logs nothing. */
  it("refuses to act on a game that finished mid-call", async () => {
    const id = await game();
    const racing = new Proxy(db.pool, {
      get(target, property): unknown {
        if (property === "query") {
          return async (...args: unknown[]): Promise<unknown> => {
            const answer = await (target.query as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            await target.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
            return answer;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    await assert.rejects(
      qaSpawnUnit({ ...world, pool: racing }, id, { kind: "soldier", seat: 0, space: "A_hold" }),
      (error: unknown) => error instanceof AppError && error.statusCode === 409 && error.code === "game_finished",
    );
    assert.equal((await db.pool.query("SELECT 1 FROM units")).rowCount, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE kind <> 'seat_inactivity'")).rowCount, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM event_log")).rowCount, 0);
  });

  /** Guards spawn: every unit kind appears for its seat, a raider for none, and each is logged with actor qa under the returned id. */
  it("spawns units and raiders, logged with actor qa", async () => {
    const id = await game();
    const ids: string[] = [];
    for (const kind of ["soldier", "scout", "builder"]) {
      ids.push(await spawn(id, kind, "b1", 1));
    }
    const enemy = await spawn(id, "enemy", "b2");
    const all = await reveal(id);
    assert.deepEqual(
      all.units.map((unit) => [unit.id, unit.seat, unit.kind, unit.space]).sort(),
      [[ids[0], 1, "soldier", "b1"], [ids[1], 1, "scout", "b1"], [ids[2], 1, "builder", "b1"]].sort(),
    );
    assert.deepEqual(all.enemies, [{ id: enemy, space: "b2" }]);
    assert.deepEqual((await viewAs(id, 1)).units.own.map((unit) => unit.id).sort(), [...ids].sort());
    const log = await qaLog(id, "qa_spawn_unit");
    assert.deepEqual(log.map((row) => row.actor), ["qa", "qa", "qa", "qa"]);
    assert.deepEqual(log[3]?.payload, { kind: "enemy", space: "b2", unitId: enemy });
    assert.deepEqual(log[0]?.payload, { seat: 1, kind: "soldier", space: "b1", unitId: ids[0] });
    // The Scout started scouting.
    assert.ok(all.seats[1]?.intel.some((entry) => entry.space === "b1" && entry.rising));
  });

  /** Guards the spawn rules: a unit needs a seat of this game, a raider takes none, and bad kinds and spaces are refused without a trace. */
  it("refuses bad spawns and leaves no trace", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, seats: 2 });
    const before = await state(id);
    const url = `/qa/games/${id}/units`;
    for (const body of [
      { kind: "scout", space: "a1" },
      { seat: -1, kind: "scout", space: "a1" },
      { seat: 0.5, kind: "scout", space: "a1" },
      { seat: "0", kind: "scout", space: "a1" },
      { seat: 0, kind: "raider", space: "a1" },
      { seat: 0, kind: "scout" },
      { seat: 0, kind: "scout", space: 4 },
      { seat: 0, kind: "enemy", space: "a1" },
    ]) {
      await assertRefused(["POST", url, body], 400, "bad_request");
    }
    await assertRefused(["POST", url, { seat: 2, kind: "scout", space: "a1" }], 404, "seat_not_found");
    await assertRefused(["POST", url, { seat: 0, kind: "scout", space: "nowhere" }], 400, "unknown_space");
    await assertRefused(["POST", url, { kind: "enemy", space: "nowhere" }], 400, "unknown_space");
    assert.deepEqual(await state(id), before);
  });

  /** Guards remove: a moving Scout goes with its pending arrival and its coverage, a raider goes, both logged; an unknown id or another game's unit is a 404. */
  it("removes units and raiders", async () => {
    const id = await game();
    const other = await game();
    const scout = await spawn(id, "scout", "A_hold", 0);
    const enemy = await spawn(id, "enemy", "a1");
    const foreign = await spawn(other, "soldier", "A_hold", 0);
    const foreignEnemy = await spawn(other, "enemy", "a1");
    wall.advance(RISE_MS);
    const before = await state(id);
    for (const unit of [foreign, foreignEnemy, randomUUID(), "nope"]) {
      await assertRefused(["POST", `/qa/games/${id}/units/${unit}/remove`, {}], 404, "unit_not_found");
    }
    assert.deepEqual(await state(id), before);
    assert.ok((await unitRow(foreign)) !== undefined);

    await ok("POST", `/qa/games/${id}/units/${enemy.toUpperCase()}/remove`, {});
    assert.deepEqual((await reveal(id)).enemies, []);
    await ok("POST", `/qa/games/${id}/units/${scout}/remove`, {});
    const after = await reveal(id);
    assert.deepEqual(after.units, []);
    assert.ok(after.seats[0]?.intel.every((entry) => !entry.rising));
    assert.deepEqual((await qaLog(id, "qa_remove_unit")).map((row) => [row.actor, row.outcome]), [
      ["qa", { unitId: enemy, removed: "enemy" }],
      ["qa", { unitId: scout, removed: "unit" }],
    ]);

    const mover = await spawn(id, "soldier", "A_hold", 0);
    await order(id, mover, "hub");
    await ok("POST", `/qa/games/${id}/units/${mover}/remove`, {});
    const pending = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'unit_arrive'", [id]);
    assert.equal(pending.rowCount, 0);
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: 10 * HOP_MS });
  });

  /** Guards the QA order: it moves the unit at once using no bearer, its own space stops it, and it is logged with actor qa and an order of the owner's. */
  it("applies an order at once, without a bearer", async () => {
    const id = await game();
    const unit = await spawn(id, "soldier", "B_hold", 1);
    const first = await order(id, unit, "hub");
    const all = await reveal(id);
    assert.equal(all.units[0]?.travel?.destination, "hub");
    assert.ok(all.bearers.every((bearer) => bearer.state === "at_hold"));
    assert.deepEqual(all.orders.map((entry) => [entry.id, entry.senderSeat, entry.unitId, entry.destination]), [
      [first.orderId, 1, unit, "hub"],
    ]);
    assert.equal(all.units[0].orderSeq, all.orders[0]?.seq);
    await order(id, unit, "B_hold");
    assert.deepEqual(await unitRow(unit), { space: "B_hold", destination: null });
    const log = await qaLog(id, "qa_order");
    assert.deepEqual(log.map((row) => row.actor), ["qa", "qa"]);
    assert.deepEqual(log[0]?.outcome, { seat: 1, orderId: first.orderId, result: "applied" });
  });

  /** Guards "newest send wins" for QA orders: an older order still on its bearer is ignored when it arrives, and a later player order still applies, even with the clock paused. */
  it("beats an older order on the way and loses to a newer one", async () => {
    const id = await game();
    await ok("POST", `/qa/games/${id}/pause`, {});
    const unit = await spawn(id, "soldier", "hub", 0);
    await sendOrder(world, { gameId: id, fromSeat: 0, unitId: unit, destination: "B_hold", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    await order(id, unit, "c1");
    await order(id, unit, "hub");
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: 10 * HOUR });
    assert.deepEqual(await unitRow(unit), { space: "hub", destination: null });
    const arrivals = await db.pool.query<{ outcome: { result: string } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'bearer_arrive'",
      [id],
    );
    assert.ok(arrivals.rows.some((row) => JSON.stringify(row.outcome).includes("ignored")));

    await sendOrder(world, { gameId: id, fromSeat: 0, unitId: unit, destination: "a1", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: 10 * HOUR });
    assert.deepEqual(await unitRow(unit), { space: "a1", destination: null });
  });

  /** Guards the order refusals: an unknown unit, another game's unit, a raider and a bad destination change nothing. */
  it("refuses bad orders and leaves no trace", async () => {
    const id = await game();
    const other = await game();
    const unit = await spawn(id, "soldier", "hub", 0);
    const enemy = await spawn(id, "enemy", "b2");
    const foreign = await spawn(other, "soldier", "hub", 0);
    const before = await state(id);
    for (const target of [foreign, enemy, randomUUID(), "nope"]) {
      await assertRefused(["POST", `/qa/games/${id}/units/${target}/order`, { destination: "a1" }], 404, "unit_not_found");
    }
    await assertRefused(["POST", `/qa/games/${id}/units/${unit}/order`, { destination: "nowhere" }], 400, "unknown_space");
    await assertRefused(["POST", `/qa/games/${id}/units/${unit}/order`, {}], 400, "bad_request");
    assert.deepEqual(await state(id), before);
    assert.deepEqual(await unitRow(foreign), { space: "hub", destination: null });
  });

  /** Guards set intel on a paused clock: full intel shows a raider inside vision to that seat only, less than full hides it, 0 removes the row, and each is logged with actor qa. */
  it("sets intel for one seat on one space", async () => {
    const id = await game();
    await ok("POST", `/qa/games/${id}/pause`, {});
    const enemy = await spawn(id, "enemy", "a1");
    await spawn(id, "soldier", "a1", 1);
    await setIntel(id, 0, "a1", 100);
    const full = await viewAs(id, 0);
    assert.deepEqual(full.units.enemies, [{ id: enemy, space: "a1" }]);
    assert.deepEqual(full.intel.map((entry) => [entry.space, entry.level, entry.rising]), [["a1", 1_000_000, false]]);
    assert.deepEqual((await viewAs(id, 1)).units.enemies, []);
    assert.deepEqual((await viewAs(id, 1)).intel, []);
    await setIntel(id, 0, "a1", 99);
    assert.deepEqual((await viewAs(id, 0)).units.enemies, []);
    assert.equal((await viewAs(id, 0)).intel[0]?.level, 990_000);
    await setIntel(id, 0, "a1", 0);
    assert.deepEqual((await viewAs(id, 0)).intel, []);
    assert.equal((await db.pool.query("SELECT 1 FROM intel")).rowCount, 0);
    // The raider's own raids and leaving stay queued.
    const queued = await db.pool.query<{ kind: string }>("SELECT kind FROM events WHERE game_id = $1 AND kind <> 'seat_inactivity' ORDER BY due_at, sequence", [id]);
    assert.deepEqual(queued.rows.map((row) => row.kind), ["raider_raid", "raider_raid", "raider_raid", "raider_leave"]);
    const log = await qaLog(id, "qa_set_intel");
    assert.deepEqual(log.map((row) => row.actor), ["qa", "qa", "qa"]);
    assert.deepEqual(log[0]?.payload, { seat: 0, space: "a1", percent: 100 });
  });

  /** Guards that normal rules continue after a set: uncovered full intel is lost as soon as time moves, and drains to nothing. */
  it("lets set intel drain where no Scout covers the space", async () => {
    const id = await game();
    await spawn(id, "enemy", "a1");
    await setIntel(id, 0, "a1", 100);
    wall.advance(1);
    assert.deepEqual((await viewAs(id, 0)).units.enemies, []);
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: 2 * HOUR });
    assert.deepEqual((await viewAs(id, 0)).intel, []);
    assert.equal((await db.pool.query("SELECT 1 FROM intel")).rowCount, 0);
  });

  /** Guards that normal rules continue after a set: on a space the seat's Scout covers, the level rises from the set value and reaches full. */
  it("lets set intel rise where the seat's Scout covers the space", async () => {
    const id = await game();
    const enemy = await spawn(id, "enemy", "a1");
    await spawn(id, "scout", "A_hold", 0);
    await setIntel(id, 0, "a1", 50);
    const half = (await viewAs(id, 0)).intel.find((entry) => entry.space === "a1");
    assert.deepEqual([half?.level, half?.rising, half?.changesAt], [500_000, true, RISE_MS / 2]);
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: RISE_MS / 2 });
    assert.deepEqual((await viewAs(id, 0)).units.enemies, [{ id: enemy, space: "a1" }]);
    await setIntel(id, 0, "a1", 0);
    await ok("POST", `/qa/games/${id}/advance`, { durationMs: RISE_MS });
    assert.deepEqual((await viewAs(id, 0)).units.enemies, [{ id: enemy, space: "a1" }]);
  });

  /** Guards the designer's rule that intel alone reveals nothing: full intel set outside vision shows neither the raider nor another seat's unit. */
  it("shows nothing for full intel outside vision", async () => {
    const id = await game();
    await ok("POST", `/qa/games/${id}/pause`, {});
    const enemy = await spawn(id, "enemy", "b1");
    const unit = await spawn(id, "soldier", "b1", 1);
    await setIntel(id, 0, "b1", 100);
    const response = await playerView(id, 0);
    assert.deepEqual(response.json<SeatView>().units.enemies, []);
    assert.deepEqual(response.json<SeatView>().units.allies, []);
    assert.ok(!response.body.includes(enemy) && !response.body.includes(unit));
  });

  /** Guards set intel's input: percent is a whole number from 0 to 100, the seat must be in the game and the space on the map. */
  it("refuses bad intel settings and leaves no trace", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, seats: 2 });
    const before = await state(id);
    const url = `/qa/games/${id}/intel`;
    for (const body of [
      { seat: 0, space: "a1", percent: 101 },
      { seat: 0, space: "a1", percent: -1 },
      { seat: 0, space: "a1", percent: 0.5 },
      { seat: 0, space: "a1" },
      { space: "a1", percent: 5 },
      { seat: 0, percent: 5 },
    ]) {
      await assertRefused(["POST", url, body], 400, "bad_request");
    }
    await assertRefused(["POST", url, { seat: 2, space: "a1", percent: 5 }], 404, "seat_not_found");
    await assertRefused(["POST", url, { seat: 0, space: "nowhere", percent: 5 }], 400, "unknown_space");
    assert.deepEqual(await state(id), before);
  });

  /** Guards reveal-all: it holds every seat's units, raiders, bearers with their real destinations, orders, intel, vision and messages, and never a message body. */
  it("reveals everything but message bodies", async () => {
    const id = await game();
    const far = await spawn(id, "soldier", "C_hold", 2);
    const scout = await spawn(id, "scout", "B_hold", 1);
    const enemy = await spawn(id, "enemy", "c1");
    const sent = await sendMessage(world, { gameId: id, fromSeat: 1, toSeat: 2, body: SECRET, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    const ordered = await sendOrder(world, { gameId: id, fromSeat: 0, unitId: await spawn(id, "soldier", "hub", 0), destination: "a1", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    const response = await asQa("GET", `/qa/games/${id}/reveal`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.ok(!response.body.includes(SECRET));
    assert.ok(!response.body.includes('"body"'));
    const all = response.json<RevealView>();
    assert.deepEqual([all.gameId, all.status], [id, "running"]);
    assert.equal(all.units.length, 3);
    assert.ok(all.units.some((unit) => unit.id === far && unit.seat === 2));
    assert.ok(all.units.some((unit) => unit.id === scout && unit.seat === 1));
    assert.deepEqual(all.enemies, [{ id: enemy, space: "c1" }]);
    assert.deepEqual(all.seats.map((seat) => seat.seat), [0, 1, 2]);
    assert.deepEqual(all.seats[2]?.vision, ["C_hold", "c1", "hub"]);
    assert.ok((all.seats[1]?.intel.length ?? 0) > 0);
    const carrier = all.bearers.find((bearer) => bearer.orderId === ordered.orderId);
    assert.deepEqual([carrier?.seat, carrier?.travel?.destination], [0, "hub"]);
    assert.equal(all.orders[0]?.id, ordered.orderId);
    assert.deepEqual(all.messages, [{ id: sent.messageId, fromSeat: 1, toSeat: 2, sentAt: 0, deliveredAt: null }]);
    assert.equal(all.map.edges.length, 7);
  });

  /** Guards that revealing changes nothing, and that no player view is any wider before or after it. */
  it("does not widen any player view or view-as", async () => {
    const id = await game();
    const hidden = [await spawn(id, "soldier", "C_hold", 2), await spawn(id, "enemy", "c1")];
    const before = (await playerView(id, 0)).body;
    const stored = await state(id);
    await reveal(id);
    assert.deepEqual(await state(id), stored);
    const after = (await playerView(id, 0)).body;
    assert.equal(after, before);
    const seen = (await asQa("GET", `/qa/games/${id}/view/0`)).body;
    for (const secret of hidden) {
      assert.ok(!after.includes(secret) && !seen.includes(secret));
    }
    const asPlayer = await send(["GET", `/games/${id}/reveal`], { authorization: `Bearer ${tokens[0] as string}` });
    assert.equal(asPlayer.statusCode, 404);
  });

  /** Guards the isolation of the unfiltered loader: of all server source files, only the QA routes import it. */
  it("is imported by the QA routes alone", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const importers = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => /(from|import\()\s*["'][^"']*qa-reveal(\.ts)?["']/.test(readFileSync(join(src, file), "utf8")))
      .map((file) => relative(src, join(src, file)));
    assert.deepEqual(importers, ["qa-routes.ts"]);
  });

  /** Guards the CLI commands against the real app: each is listed in the help, calls its route and prints the JSON, and bad arguments are usage errors. */
  it("drives the new commands from the command-line tool", async () => {
    const fetchViaInject: FetchLike = async (url, init) => {
      const response = await app.inject({
        method: init.method as "GET" | "POST",
        url: url.replace("http://qa.test", ""),
        headers: init.headers,
        ...(init.body === undefined ? {} : { payload: init.body }),
      });
      return { status: response.statusCode, text: () => Promise.resolve(response.body) };
    };
    const run = async (args: string[], token = TOKEN): Promise<{ code: number; out: string; err: string }> => {
      let out = "";
      let err = "";
      const code = await runCli(args, {
        env: { QA_URL: "http://qa.test", QA_TOKEN: token },
        fetch: fetchViaInject,
        out: (t) => { out += t; },
        err: (t) => { err += t; },
      });
      return { code, out, err };
    };
    for (const command of ["spawn", "remove", "order", "intel", "reveal"]) {
      assert.ok(HELP.includes(`  ${command} `), command);
    }
    const id = await game();
    const spawned = await run(["spawn", id, "0", "scout", "A_hold"]);
    assert.equal(spawned.code, 0, spawned.err);
    const unit = (JSON.parse(spawned.out) as { unitId: string }).unitId;
    assert.equal((await run(["spawn", id, "enemy", "a1"])).code, 0);
    assert.equal((await run(["order", id, unit, "a1"])).code, 0);
    assert.equal((await run(["intel", id, "1", "hub", "40"])).code, 0);
    const shown = JSON.parse((await run(["reveal", id])).out) as RevealView;
    assert.deepEqual([shown.units.length, shown.enemies.length, shown.units[0]?.travel?.destination], [1, 1, "a1"]);
    assert.equal(shown.seats[1]?.intel[0]?.level, 400_000);
    assert.equal((await run(["remove", id, unit])).code, 0);
    assert.equal((await run(["remove", id, unit])).code, 1);
    for (const args of [
      ["spawn", id, "scout", "A_hold"],
      ["spawn", id, "0", "enemy"],
      ["spawn", id, "x", "scout", "A_hold"],
      ["spawn", id, "enemy"],
      ["remove", id],
      ["order", id, unit],
      ["intel", id, "0", "a1"],
      ["intel", id, "0", "a1", "half"],
      ["reveal"],
    ]) {
      assert.equal((await run(args)).code, 2, args.join(" "));
    }
    const refused = await run(["reveal", id], "wrong-wrong-wrong-wrong");
    assert.equal(refused.code, 1);
    assert.equal((JSON.parse(refused.err) as { error: { code: string } }).error.code, "unauthorized");
  });
});
