/**
 * The frozen seat (#301, design MH-13): a kicked seat accepts no orders or messages (the QA order excepted), what it had
 * on the way out is dropped, its units, bearers, vision and intel keep settling, messages to it still arrive, and every
 * other seat's view names it and the reason.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { queryVisibleMessages, sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { Json } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { DAY_MS, kickSeat } from "../src/world/inactivity.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import type { FreezeReason } from "../src/world/seat-access.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaOrder } from "../src/world/qa.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";

const MINUTE = 60_000;
/** The default grace period. */
const N = 3 * DAY_MS;

interface Account {
  id: string;
  token: string;
}

interface BearerRow {
  state: string;
  message_id: string | null;
  order_id: string | null;
  from_space: string | null;
  to_space: string | null;
  arrives_at: string | null;
}

describe("a frozen seat", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  /** Seats 0, 1 and 2, in order. */
  let accounts: Account[];
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    accounts = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accounts.push({ id: registered.account_id, token: registered.token });
    }
    gameId = await newGame();
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  function newGame(sandbox = false): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds: accounts.map((account) => account.id) });
  }

  /** Kicks a seat now, as the ally vote does: under the game lock, at the game's time. */
  async function freeze(seat = 0, reason: FreezeReason = "vote", game = gameId): Promise<void> {
    await runCommand(world, game, async ({ client, game: row, now }) => {
      const schedule = (kind: string, dueAt: number, payload?: Json): Promise<void> =>
        scheduleEvent(client, game, kind, dueAt, payload);
      const kicked = await kickSeat({ client, gameId: game, config: row.config, map: FIXTURE_WORLD, now, schedule }, seat, reason);
      return { value: kicked, changed: true };
    });
  }

  async function pass(ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, gameId);
  }

  const send = (fromSeat: number, toSeat: number, key: string = randomUUID()): ReturnType<typeof sendMessage> =>
    sendMessage(world, { gameId, fromSeat, accountId: NO_PLAYER, toSeat, body: "hello", idempotencyKey: key });

  const order = (unitId: string, key: string = randomUUID()): ReturnType<typeof sendOrder> =>
    sendOrder(world, { gameId, fromSeat: 0, accountId: NO_PLAYER, unitId, destination: "b2", idempotencyKey: key });

  async function bearers(seat = 0): Promise<BearerRow[]> {
    // SQL arrays count from 1, the stored indexes from 0.
    const result = await db.pool.query<BearerRow>(
      `SELECT state, message_id, order_id, route[from_index + 1] AS from_space, route[to_index + 1] AS to_space, arrives_at
       FROM bearers WHERE game_id = $1 AND seat = $2 ORDER BY slot`,
      [gameId, seat],
    );
    return result.rows;
  }

  async function view(seat: number, game = gameId): Promise<SeatView> {
    const loaded = await loadView(world, game, seat, NO_PLAYER);
    assert.ok(loaded !== null);
    return loaded;
  }

  async function count(sql: string): Promise<number> {
    return (await db.pool.query(sql)).rowCount ?? 0;
  }

  for (const reason of ["inactivity", "vote", "qa"] as const) {
    /** Guards the refusals: with no player to check, messages and orders for the seat are refused, replays included. */
    it(`accepts no message or order for a seat frozen by ${reason}`, async () => {
      const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "a1" });
      const messageKey = randomUUID();
      const orderKey = randomUUID();
      await send(0, 1, messageKey);
      await order(unitId, orderKey);
      await freeze(0, reason);
      const refused = { statusCode: 409, code: "seat_frozen" };
      await assert.rejects(send(0, 1), refused);
      await assert.rejects(send(0, 1, messageKey), refused, "a repeat");
      await assert.rejects(order(unitId), refused);
      await assert.rejects(order(unitId, orderKey), refused, "a repeat");
      assert.equal(await count("SELECT 1 FROM messages"), 1);
      assert.equal(await count("SELECT 1 FROM orders"), 1);
    });
  }

  /** Guards who is frozen: a seat that never had a player is not, so it is neither refused nor announced. */
  it("does not freeze a seat that was never kicked", async () => {
    const game = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await freeze(0, "vote", game);
    const from = { gameId: game, accountId: NO_PLAYER, idempotencyKey: randomUUID() } as const;
    await sendMessage(world, { ...from, fromSeat: 0, toSeat: 1, body: "hello" });
    assert.deepEqual((await view(1, game)).frozenSeats, []);
  });

  /** Pins the exemption (designer, 2026-12-12): the QA order still moves a frozen seat's unit. */
  it("still takes a QA order for the seat's unit, as a tester tool", async () => {
    const sandbox = await newGame(true);
    const unitId = await spawnUnit(world, { gameId: sandbox, seat: 0, kind: "soldier", space: "a1" });
    await freeze(0, "vote", sandbox);
    await qaOrder(world, sandbox, unitId, "a2");
    assert.equal((await view(0, sandbox)).units.own[0]?.travel?.destination, "a2");
  });

  /**
   * Guards the dropped message on the real inactivity path: a bearer part way there turns home empty from the space it
   * is in, and the message is never delivered nor pushed.
   */
  it("drops a message still on the way and sends its bearer home empty", async () => {
    await pass(N - 12 * MINUTE);
    const { messageId } = await send(0, 1);
    await pass(12 * MINUTE);
    const [bearer] = await bearers();
    assert.deepEqual(bearer, {
      state: "returning",
      message_id: null,
      order_id: null,
      from_space: "a1",
      to_space: "A_hold",
      arrives_at: String(N + 5 * MINUTE),
    });
    await pass(DAY_MS);
    assert.equal((await bearers())[0]?.state, "at_hold");
    assert.equal(await count("SELECT 1 FROM messages WHERE delivered_at IS NOT NULL"), 0);
    assert.equal(await count("SELECT 1 FROM push_outbox"), 0);
    assert.deepEqual(await queryVisibleMessages(db.pool, gameId, 1), []);
    const own = await queryVisibleMessages(db.pool, gameId, 0);
    assert.deepEqual(own.map((message) => [message.id, message.deliveredAt]), [[messageId, null]], "kept, undelivered");
  });

  /** Guards a bearer that has not reached its first space: it is home, empty, the moment the seat freezes. */
  it("puts a bearer on its first hop straight back at the hold", async () => {
    await send(0, 1);
    await pass(MINUTE);
    await freeze();
    assert.equal((await bearers())[0]?.state, "at_hold");
    await pass(DAY_MS);
    assert.equal(await count("SELECT 1 FROM messages WHERE delivered_at IS NOT NULL"), 0);
  });

  /** Guards the dropped order: it never reaches its unit, which stays where it was. */
  it("drops an order still on the way", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "b1" });
    await order(unitId);
    await pass(12 * MINUTE);
    await freeze();
    assert.equal((await bearers())[0]?.order_id, null);
    await pass(DAY_MS);
    const unit = (await view(0)).units.own[0];
    assert.deepEqual([unit?.space, unit?.travel], ["b1", null]);
    assert.equal(await count("SELECT 1 FROM units WHERE order_seq IS NOT NULL"), 0);
  });

  /** Guards what already took effect: a bearer on the way home from a delivery still brings the news. */
  it("leaves a returning bearer alone", async () => {
    await send(0, 1);
    await pass(36 * MINUTE);
    assert.equal((await bearers())[0]?.state, "returning");
    await freeze();
    assert.equal((await bearers())[0]?.state, "returning");
    await pass(DAY_MS);
    assert.equal(await count("SELECT 1 FROM messages WHERE bearer_returned_at IS NOT NULL"), 1);
  });

  /** Guards the inbox (Must 4): a message already on the way to the seat, and one sent afterwards, both arrive. */
  it("still takes delivery of other seats' messages", async () => {
    await send(1, 0);
    await pass(MINUTE);
    await freeze();
    await send(2, 0);
    await pass(DAY_MS);
    const inbox = await queryVisibleMessages(db.pool, gameId, 0);
    assert.deepEqual(inbox.map((message) => message.fromSeat).sort(), [1, 2]);
    assert.ok(inbox.every((message) => message.deliveredAt !== null));
  });

  /** Guards the living world (Must 2): a moving unit arrives, and vision and a Scout's intel carry on. */
  it("keeps the seat's part of the world settling", async () => {
    const soldier = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "a1" });
    await spawnUnit(world, { gameId, seat: 0, kind: "scout", space: "b1" });
    await setUnitDestination(world, { gameId, unitId: soldier, destination: "hub" });
    await freeze();
    const before = (await view(0)).intel.find((entry) => entry.space === "b1")?.level ?? 0;
    await pass(DAY_MS);
    const after = await view(0);
    assert.equal(after.units.own.find((unit) => unit.id === soldier)?.space, "hub");
    assert.ok(after.vision.includes("hub"));
    assert.ok((after.intel.find((entry) => entry.space === "b1")?.level ?? 0) > before);
  });

  /** Guards the hold (Must 3): it stays on the map, and another seat with vision there still sees it and its units. */
  it("leaves the hold and its units for other seats to see", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "A_hold" });
    await spawnUnit(world, { gameId, seat: 1, kind: "scout", space: "a1" });
    await freeze();
    await pass(DAY_MS);
    const seen = await view(1);
    assert.ok(seen.map.spaces.includes("A_hold") && seen.vision.includes("A_hold"));
    assert.deepEqual(
      seen.units.allies.map((unit) => [unit.seat, unit.id, unit.space]),
      [[0, unitId, "A_hold"]],
    );
  });

  /**
   * Guards the notice (Must 5): every other seat's view names the seat and the reason, at once, and nothing more; the
   * revision moves, so a polling client refetches.
   */
  it("tells every other seat which seat froze and why", async () => {
    const get = async (seat: number, query = ""): Promise<Record<string, unknown>> => {
      const response = await app.inject({
        method: "GET",
        url: `/games/${gameId}/view${query}`,
        headers: { authorization: `Bearer ${(accounts[seat] as Account).token}` },
      });
      assert.equal(response.statusCode, 200);
      return response.json<Record<string, unknown>>();
    };
    const first = await get(1);
    assert.deepEqual(first["frozenSeats"], []);
    await freeze(0, "vote");
    for (const seat of [1, 2]) {
      const seen = await get(seat, `?since=${String(first["revision"])}`);
      assert.deepEqual(seen["frozenSeats"], [{ seat: 0, reason: "vote" }], `seat ${String(seat)}`);
      const text = JSON.stringify(seen);
      assert.ok(!text.includes((accounts[0] as Account).id) && !text.includes("Alice"));
    }
    assert.deepEqual((await view(0)).frozenSeats, [], "the frozen seat itself is not told");
    await freeze(2, "inactivity");
    assert.deepEqual((await get(1))["frozenSeats"], [
      { seat: 0, reason: "vote" },
      { seat: 2, reason: "inactivity" },
    ]);
  });

  /** Guards the reason on the inactivity path: the kick by the timer is announced as inactivity. */
  it("announces an inactivity kick as inactivity", async () => {
    await pass(N);
    assert.deepEqual((await view(1)).frozenSeats, [
      { seat: 0, reason: "inactivity" },
      { seat: 2, reason: "inactivity" },
    ]);
  });
});
