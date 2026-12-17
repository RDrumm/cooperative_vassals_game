/**
 * Regression tests for what was already refused in a game where one seat has been kicked, before that seat was frozen
 * (#301): the kicked account and outsiders, and the other seats' bad messages and orders. They are written to pass both
 * before and after that change, so they use only the routes and calls that existed before it.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { DAY_MS } from "../src/world/inactivity.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { sendOrder } from "../src/world/orders.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

interface Account {
  id: string;
  token: string;
}

interface Reply {
  status: number;
  code: string | undefined;
}

describe("refusals in a game with a kicked seat", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  /** Seat 0's account, kicked before each test. */
  let alice: Account;
  /** Holds seat 1. */
  let bob: Account;
  /** In no seat. */
  let mallory: Account;
  let gameId: string;
  let aliceUnit: string;
  let bobUnit: string;

  async function register(name: string): Promise<Account> {
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
    const registered = response.json<{ account_id: string; token: string }>();
    return { id: registered.account_id, token: registered.token };
  }

  async function call(route: string, account: Account, payload?: Record<string, unknown>): Promise<Reply> {
    const response = await app.inject({
      method: payload === undefined ? "GET" : "POST",
      url: `/games/${gameId}/${route}`,
      headers: { authorization: `Bearer ${account.token}` },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: response.statusCode, code: response.json<{ error?: { code: string } }>().error?.code };
  }

  const message = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
    toSeat: 0,
    body: "hello",
    idempotencyKey: randomUUID(),
    ...fields,
  });
  const order = (unitId: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({
    unitId,
    destination: "hub",
    idempotencyKey: randomUUID(),
    ...fields,
  });

  async function rows(table: "messages" | "orders"): Promise<number> {
    return (await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount ?? 0;
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    alice = await register("Alice");
    bob = await register("Bob");
    mallory = await register("Mallory");
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, accountIds: [alice.id, bob.id] });
    aliceUnit = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "a1" });
    bobUnit = await spawnUnit(world, { gameId, seat: 1, kind: "soldier", space: "b1" });
    wall.advance(2 * DAY_MS);
    assert.equal((await call("view", bob)).status, 200);
    wall.advance(DAY_MS);
    await settle(world, gameId);
    const seats = await db.pool.query<{ account_id: string | null }>(
      "SELECT account_id FROM seats WHERE game_id = $1 AND index < 2 ORDER BY index",
      [gameId],
    );
    assert.deepEqual(seats.rows, [{ account_id: null }, { account_id: bob.id }], "Alice alone is kicked");
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** Guards that neither the kicked account nor an outsider can read or act in the game, whatever they ask. */
  it("refuses the kicked account and an outsider on every game route", async () => {
    for (const account of [alice, mallory]) {
      for (const [route, payload] of [
        ["view", undefined],
        ["view?since=0", undefined],
        ["messages", message({ toSeat: 1 })],
        ["orders", order(aliceUnit)],
      ] as const) {
        assert.deepEqual(await call(route, account, payload), { status: 404, code: "game_not_found" }, route);
      }
    }
    assert.equal(await rows("messages"), 0);
    assert.equal(await rows("orders"), 0);
  });

  /** Guards the other seats' message rules: self, unknown seat, empty, too long and a bad key create nothing. */
  it("refuses another seat's bad messages", async () => {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ toSeat: 1 }, 400, "message_to_self"],
      [{ toSeat: 99 }, 404, "seat_not_found"],
      [{ body: " " }, 400, "message_empty"],
      [{ body: "x".repeat(DEFAULT_RULESET.message_max_length + 1) }, 400, "message_too_long"],
      [{ idempotencyKey: "nope" }, 400, "bad_request"],
    ];
    for (const [fields, status, code] of cases) {
      assert.deepEqual(await call("messages", bob, message(fields)), { status, code }, code);
    }
    assert.equal(await rows("messages"), 0);
  });

  /** Guards ownership and the map: the kicked seat's units are not another seat's to order. */
  it("refuses another seat's bad orders, the kicked seat's units included", async () => {
    for (const unitId of [aliceUnit, randomUUID()]) {
      assert.deepEqual(await call("orders", bob, order(unitId)), { status: 404, code: "game_not_found" });
    }
    const nowhere = order(bobUnit, { destination: "nowhere" });
    assert.deepEqual(await call("orders", bob, nowhere), { status: 400, code: "unknown_space" });
    assert.equal(await rows("orders"), 0);
  });

  /** Guards the bearer limit and finished games for the seats that still have a player. */
  it("refuses another seat with no free bearer, and in a finished game", async () => {
    for (let sent = 0; sent < DEFAULT_RULESET.bearers_per_seat; sent += 1) {
      assert.equal((await call("messages", bob, message())).status, 200);
    }
    assert.deepEqual(await call("messages", bob, message()), { status: 409, code: "no_bearer_available" });
    assert.deepEqual(await call("orders", bob, order(bobUnit)), { status: 409, code: "no_bearer_available" });
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    assert.deepEqual(await call("messages", bob, message()), { status: 409, code: "game_finished" });
    assert.deepEqual(await call("orders", bob, order(bobUnit)), { status: 409, code: "game_finished" });
    assert.equal(await rows("messages"), DEFAULT_RULESET.bearers_per_seat);
    assert.equal(await rows("orders"), 0);
  });

  /** Guards the calls with no player: a seat or unit that is not in the game is still refused. */
  it("refuses a no-player call for a seat or unit that is not there", async () => {
    const from = { gameId, accountId: NO_PLAYER, idempotencyKey: randomUUID() } as const;
    await assert.rejects(sendMessage(world, { ...from, fromSeat: 99, toSeat: 1, body: "hi" }), { code: "seat_not_found" });
    await assert.rejects(sendOrder(world, { ...from, fromSeat: 99, unitId: bobUnit, destination: "hub" }), {
      code: "game_not_found",
    });
    await assert.rejects(sendOrder(world, { ...from, fromSeat: 1, unitId: aliceUnit, destination: "hub" }), {
      code: "game_not_found",
    });
    assert.equal(await rows("messages"), 0);
    assert.equal(await rows("orders"), 0);
  });
});
