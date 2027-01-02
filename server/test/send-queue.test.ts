/**
 * Covers orders and messages that wait for a free bearer (#496, MH-02): queueing through the send routes, the limit,
 * leaving by itself in list order when a bearer is free in every way one becomes free, the send time being the departure,
 * remove and move, what drops a waiting item, and that nothing of one reaches another seat.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { destroyBearer } from "../src/world/bearers.ts";
import type { BearerContext } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { Json } from "../src/world/game.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { kickSeat } from "../src/world/inactivity.ts";
import { qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { removeUnit, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

/** One bearer hop on flat ground. */
const HOP = 600_000;
/** A message from hold A to hold B and back is six hops each way. */
const ROUND_TRIP = 12 * HOP;
const HOUR = 3_600_000;

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

describe("orders and messages waiting for a bearer", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let gameId: string;
  let tokens: string[] = [];

  async function newGame(overrides: Record<string, number> = {}, sandbox = false): Promise<void> {
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, ruleset: { ...FLAT_GROUND, ...overrides } });
    tokens = [];
    for (const [index, name] of ["Alice", "Bob", "Cy"].entries()) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId, index, registered.account_id,
      ]);
    }
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    await newGame();
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function post(path: string, payload: Record<string, unknown>, seat = 0): Promise<Reply> {
    const response = await app.inject({
      method: "POST",
      url: `/games/${gameId}/${path}`,
      headers: { authorization: `Bearer ${tokens[seat] as string}` },
      payload,
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  }

  const message = (body: string, idempotencyKey: string = randomUUID(), toSeat = 1): Promise<Reply> =>
    post("messages", { toSeat, body, idempotencyKey });
  const order = (unitId: string, destination: SpaceId, idempotencyKey: string = randomUUID()): Promise<Reply> =>
    post("orders", { unitId, destination, idempotencyKey });

  /** Posts a send that must be answered as waiting, and returns its id. */
  async function queued(reply: Promise<Reply>): Promise<string> {
    const { status, body } = await reply;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body["queued"], true, JSON.stringify(body));
    assert.equal("sentAt" in body, false);
    return (body["messageId"] ?? body["orderId"]) as string;
  }

  /** Takes both of seat 0's bearers, the second `gap` after the first, and returns when each is home. */
  async function busy(gap = HOP): Promise<[number, number]> {
    const start = (await settle(world, gameId)).gameNow;
    assert.equal((await message("first out")).status, 200);
    await advanceTo(start + gap);
    assert.equal((await message("second out")).status, 200);
    return [start + ROUND_TRIP, start + gap + ROUND_TRIP];
  }

  async function advanceTo(gameMs: number): Promise<void> {
    wall.advance(gameMs - (await settle(world, gameId)).gameNow);
    await settle(world, gameId);
  }

  async function view(seat = 0): Promise<SeatView> {
    const response = await app.inject({
      method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return response.json<SeatView>();
  }

  const waiting = async (seat = 0): Promise<string[]> => (await view(seat)).sendQueue.items.map((item) => item.id);

  async function rows<T extends object>(sql: string, parameters: unknown[] = [gameId]): Promise<T[]> {
    return (await db.pool.query<T>(sql, parameters)).rows;
  }

  async function sentAt(table: "messages" | "orders", id: string): Promise<number | null> {
    const found = await rows<{ sent_at: string }>(`SELECT sent_at FROM ${table} WHERE id = $1`, [id]);
    return found[0] === undefined ? null : Number(found[0].sent_at);
  }

  const spawn = (space: SpaceId, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId, seat, kind: "soldier", space });

  const destinationOf = async (unitId: string): Promise<string | null> =>
    (await rows<{ destination: string | null }>("SELECT destination FROM units WHERE id = $1", [unitId]))[0]?.destination ?? null;

  /** Runs a server function that no route calls, in a transaction under the game lock, at the game time now. */
  async function inGame(run: (context: BearerContext) => Promise<unknown>): Promise<void> {
    await runCommand(world, gameId, async ({ client, game, now }) => {
      const schedule = (kind: string, dueAt: number, payload?: Json): Promise<void> =>
        scheduleEvent(client, gameId, kind, dueAt, payload);
      await run({ client, gameId, config: game.config, map: FIXTURE_WORLD, now, schedule });
      return { value: null, changed: true };
    });
  }

  /** Guards the whole trip of a message: no refusal, nothing stored for it until a bearer is home, then it leaves by itself with the same id and its send time is that moment. */
  it("queues a message and sends it when a bearer is home", async () => {
    const [first] = await busy();
    const id = await queued(post("messages", { toSeat: 2, body: "later", place: "c1", idempotencyKey: randomUUID() }));
    assert.deepEqual((await view()).sendQueue, {
      limit: 10, items: [{ id, kind: "message", toSeat: 2, body: "later", place: "c1" }],
    });
    assert.equal(await sentAt("messages", id), null);
    await advanceTo(first - 1);
    assert.deepEqual(await waiting(), [id]);
    await advanceTo(first);
    assert.deepEqual(await waiting(), []);
    assert.equal(await sentAt("messages", id), first);
    const carrying = (await view()).units.bearers.find((bearer) => bearer.messageId === id);
    assert.equal(carrying?.state, "outbound");
    await advanceTo(first + ROUND_TRIP);
    const received = (await view(2)).messages.find((one) => one.id === id);
    assert.deepEqual([received?.body, received?.place, received?.sentAt], ["later", "c1", first]);
  });

  /** Guards the order of leaving: items go in the order added, each with the next bearer home, not all at once. */
  it("sends in the order added, one with each free bearer", async () => {
    const [first, second] = await busy();
    const a = await queued(message("a"));
    const b = await queued(message("b"));
    const c = await queued(message("c"));
    await advanceTo(first);
    assert.deepEqual(await waiting(), [b, c]);
    await advanceTo(second);
    assert.deepEqual(await waiting(), [c]);
    assert.deepEqual([await sentAt("messages", a), await sentAt("messages", b)], [first, second]);
  });

  /** Guards that a new send never passes what waits, even if a bearer stands free before the queue has left. */
  it("puts a new send behind what waits", async () => {
    await busy();
    const a = await queued(message("a"));
    await db.pool.query("UPDATE bearers SET state = 'at_hold', route = NULL, from_index = NULL, to_index = NULL, departed_at = NULL, arrives_at = NULL, message_id = NULL WHERE game_id = $1", [gameId]);
    await db.pool.query("DELETE FROM events WHERE game_id = $1 AND kind = 'bearer_arrive'", [gameId]);
    const b = await queued(message("b"));
    const unit = await spawn("a2");
    const c = await queued(order(unit, "hub"));
    assert.deepEqual(await waiting(), [a, b, c]);
  });

  /** Guards "newest order wins" counting from departure: an order queued before a QA order but leaving after it is the newer one. */
  it("counts an order as given when its bearer leaves", async () => {
    const [first] = await busy();
    const unit = await spawn("a2");
    const id = await queued(order(unit, "hub"));
    // Given to the unit at once, after the waiting order was queued.
    await db.pool.query("UPDATE units SET order_seq = $2 WHERE id = $1", [unit, 2 * HOP]);
    await advanceTo(first);
    assert.equal(await sentAt("orders", id), first);
    await advanceTo(first + 2 * HOP);
    assert.equal(await destinationOf(unit), "hub");
  });

  /** Guards an order for a unit in the hold: it leaves in its turn, applies at once, and the same bearer takes the next item. */
  it("hands a waiting order to a unit in the hold without using the bearer", async () => {
    const [first] = await busy();
    const unit = await spawn("A_hold");
    const id = await queued(order(unit, "a2"));
    const after = await queued(message("after"));
    await advanceTo(first);
    assert.equal(await destinationOf(unit), "a2");
    assert.deepEqual(await waiting(), []);
    assert.deepEqual([await sentAt("orders", id), await sentAt("messages", after)], [first, first]);
  });

  /** Guards a bearer freed by handing an order over in the hold, where the unit walked to it. */
  it("sends when an order's bearer meets its unit in the hold", async () => {
    const unit = await spawn("a1");
    assert.equal((await message("far")).status, 200);
    assert.equal((await order(unit, "hub")).status, 200);
    const id = await queued(message("next"));
    await setUnitDestination(world, { gameId, unitId: unit, destination: "A_hold" });
    await advanceTo(300_000);
    assert.equal(await sentAt("messages", id), 300_000);
    assert.deepEqual(await waiting(), []);
  });

  /** Guards a bearer that comes back after being destroyed: it takes what waited. */
  it("sends when a destroyed bearer is back", async () => {
    await busy(0);
    const id = await queued(message("after the loss"));
    const now = (await settle(world, gameId)).gameNow;
    await destroyBearer(world, { gameId, seat: 0, slot: 0 });
    await destroyBearer(world, { gameId, seat: 0, slot: 1 });
    await advanceTo(now + 24 * HOUR - 1);
    assert.deepEqual(await waiting(), [id]);
    await advanceTo(now + 24 * HOUR);
    assert.equal(await sentAt("messages", id), now + 24 * HOUR);
  });

  /** Guards the limit, which orders and messages share and which the config sets; a free slot takes another. */
  it("refuses more than the limit", async () => {
    await newGame({ send_queue_limit: 2 });
    await busy();
    const unit = await spawn("a2");
    const a = await queued(message("a"));
    await queued(order(unit, "hub"));
    for (const full of [await message("c"), await order(unit, "a1")]) {
      assert.equal(full.status, 409);
      assert.equal((full.body["error"] as { code: string }).code, "send_queue_full");
    }
    assert.equal((await view()).sendQueue.limit, 2);
    assert.equal((await waiting()).length, 2);
    assert.equal((await post(`queued/${a}/remove`, {})).status, 200);
    await queued(message("c"));
  });

  /** Guards that a waiting send is checked as a sent one is: nothing invalid gets on the list. */
  it("refuses an invalid send instead of queueing it", async () => {
    await busy();
    const theirs = await spawn("b1", 1);
    const own = await spawn("a2");
    const codes: string[] = [];
    for (const reply of [
      await message("  "),
      await message("to myself", randomUUID(), 0),
      await post("messages", { toSeat: 1, body: "x", place: "nowhere", idempotencyKey: randomUUID() }),
      await order(theirs, "hub"),
      await post("orders", { unitId: own, destination: "nowhere", idempotencyKey: randomUUID() }),
    ]) {
      codes.push((reply.body["error"] as { code: string }).code);
    }
    assert.deepEqual(codes, ["message_empty", "message_to_self", "unknown_space", "game_not_found", "unknown_space"]);
    assert.deepEqual(await waiting(), []);
  });

  /** Guards retries: the same key answers the queued reply while it waits and after it was removed, the sent reply with its time once it has left, and queues nothing again; orders and messages keep their own keys. */
  it("answers a repeated key with the first reply", async () => {
    const [first] = await busy();
    const unit = await spawn("a2");
    const key = randomUUID();
    const id = await queued(message("once", key));
    const orderId = await queued(order(unit, "hub", key));
    assert.notEqual(orderId, id);
    assert.equal(await queued(message("once", key)), id);
    assert.equal(await queued(order(unit, "hub", key)), orderId);
    assert.deepEqual(await waiting(), [id, orderId]);
    assert.equal((await post(`queued/${orderId}/remove`, {})).status, 200);
    assert.equal(await queued(order(unit, "hub", key)), orderId);
    const ordered = await queued(order(unit, "a1"));
    await advanceTo(first);
    assert.deepEqual((await message("once", key)).body, { messageId: id, sentAt: first });
    assert.equal(await queued(order(unit, "hub", key)), orderId);
    assert.deepEqual(await waiting(), [ordered]);
    assert.equal((await rows("SELECT 1 FROM messages WHERE game_id = $1 AND body = 'once'")).length, 1);
  });

  /** Guards remove: the item never leaves, and one that is gone, has left or is another seat's is not found. */
  it("removes a waiting item", async () => {
    const [first, second] = await busy();
    const a = await queued(message("a"));
    const b = await queued(message("b"));
    const notFound = async (id: string, seat = 0): Promise<void> => {
      const reply = await post(`queued/${id}/remove`, {}, seat);
      assert.equal(reply.status, 404);
      assert.equal((reply.body["error"] as { code: string }).code, "queued_not_found");
    };
    await notFound(b, 1);
    await notFound("not-a-uuid");
    assert.equal((await post(`queued/${b.toUpperCase()}/remove`, {})).status, 200);
    await notFound(b);
    await advanceTo(first);
    await notFound(a);
    await advanceTo(second + ROUND_TRIP);
    assert.equal(await sentAt("messages", b), null);
  });

  /** Guards move: the list and the order of leaving change, a move that changes nothing keeps the revision, and unknown ids move nothing. */
  it("reorders waiting items", async () => {
    const [first, second] = await busy();
    const a = await queued(message("a"));
    const b = await queued(message("b"));
    const c = await queued(message("c"));
    const move = (id: string, before: string | null, seat = 0): Promise<Reply> => post(`queued/${id}/move`, { before }, seat);
    assert.equal((await move(c, a)).status, 200);
    assert.deepEqual(await waiting(), [c, a, b]);
    assert.equal((await move(c, null)).status, 200);
    assert.deepEqual(await waiting(), [a, b, c]);
    const { revision } = await view();
    for (const [id, before] of [[c, null], [a, a], [a, b]] as const) {
      assert.equal((await move(id, before)).status, 200);
    }
    assert.equal((await view()).revision, revision);
    for (const reply of [await move(a, randomUUID()), await move(randomUUID(), null), await move(a, null, 1)]) {
      assert.equal(reply.status, 404);
    }
    assert.equal((await post(`queued/${a}/move`, {})).status, 400);
    assert.deepEqual(await waiting(), [a, b, c]);
    assert.equal((await move(b, a)).status, 200);
    await advanceTo(first);
    assert.deepEqual(await waiting(), [a, c]);
    await advanceTo(second);
    assert.deepEqual([await sentAt("messages", b), await sentAt("messages", a)], [first, second]);
  });

  /** Guards a unit that is removed: its waiting orders go with it and the other items stay. */
  it("drops the orders of a removed unit", async () => {
    await busy();
    const gone = await spawn("a2");
    const stays = await spawn("a2");
    await queued(order(gone, "hub"));
    const other = await queued(order(stays, "hub"));
    const letter = await queued(message("stays"));
    await inGame((context) => removeUnit(context.client, context, gone));
    assert.deepEqual(await waiting(), [other, letter]);
  });

  /** Guards a Soldier destroyed in a fight: its waiting order goes with it. */
  it("drops the orders of a Soldier killed in a fight", async () => {
    await newGame({ bearers_per_seat: 1, soldier_health: 1, raider_health: 100, respawn_hours: 1000 }, true);
    await destroyBearer(world, { gameId, seat: 0, slot: 0 });
    const unit = await spawn("b2");
    await queued(order(unit, "hub"));
    await qaSpawnUnit(world, gameId, { kind: "enemy", space: "b2" });
    await qaSetIntel(world, gameId, 0, "b2", 100);
    for (let round = 1; round <= 200 && (await rows("SELECT 1 FROM units WHERE id = $1", [unit])).length > 0; round += 1) {
      await advanceTo((await settle(world, gameId)).gameNow + HOUR);
    }
    assert.deepEqual(await rows("SELECT 1 FROM units WHERE id = $1", [unit]), [], "the Soldier died");
    assert.deepEqual(await rows("SELECT 1 FROM queued_sends WHERE game_id = $1"), []);
  });

  /** Guards the last check before leaving: an order whose unit is gone takes no bearer and the next item gets it. */
  it("skips an order whose unit is gone", async () => {
    const [first] = await busy();
    const unit = await spawn("a2");
    const dead = await queued(order(unit, "hub"));
    const letter = await queued(message("next"));
    await db.pool.query("DELETE FROM units WHERE id = $1", [unit]);
    await advanceTo(first);
    assert.equal(await sentAt("orders", dead), null);
    assert.equal(await sentAt("messages", letter), first);
  });

  /** Guards a frozen seat: what waited never leaves, and the list stays empty for whoever takes the seat. */
  it("drops the list when the seat freezes", async () => {
    const [, second] = await busy();
    const id = await queued(message("never"));
    await inGame((context) => kickSeat(context, 0, "inactivity"));
    assert.deepEqual(await rows("SELECT 1 FROM queued_sends WHERE game_id = $1"), []);
    await advanceTo(second + ROUND_TRIP);
    assert.equal(await sentAt("messages", id), null);
  });

  /** Guards privacy: while it waits, no other seat's view or push holds anything of it, and its recipient gets it only at delivery. */
  it("shows a waiting item to its sender only", async () => {
    const [first] = await busy();
    const unit = await spawn("a2");
    const secret = `secret-${randomUUID()}`;
    const letter = await queued(message(secret));
    const command = await queued(order(unit, "hub"));
    for (const seat of [1, 2]) {
      const seen = await view(seat);
      assert.deepEqual(seen.sendQueue.items, []);
      const text = JSON.stringify(seen);
      for (const hidden of [secret, letter, command]) {
        assert.equal(text.includes(hidden), false, `seat ${String(seat)}`);
      }
    }
    assert.deepEqual(await rows("SELECT 1 FROM push_outbox WHERE message_id = $2 AND game_id = $1", [gameId, letter]), []);
    assert.deepEqual((await view()).sendQueue.items, [
      { id: letter, kind: "message", toSeat: 1, body: secret },
      { id: command, kind: "order", unitId: unit, destination: "hub" },
    ]);
    await advanceTo(first);
    assert.equal(JSON.stringify(await view(1)).includes(secret), false, "not before delivery");
  });
});
