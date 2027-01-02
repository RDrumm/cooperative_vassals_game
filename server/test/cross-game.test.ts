/** Covers isolation between games: two games side by side with the same seats, slots, accounts and idempotency keys, where settling, sending, QA actions, views, push and the settle timer of one game never read or write the other's rows. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { PushDispatcher } from "../src/push/dispatcher.ts";
import { FakePushSender } from "../src/push/sender.ts";
import { bearerHandlers, sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { qaAdvance, qaDeliverNow, qaHandlers, qaPause, qaResume, qaSetRefresh, qaSetSpeed } from "../src/world/qa.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { SettleTimer } from "../src/world/timer.ts";
import type { Scheduler } from "../src/world/timer.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, defineHandlers, payloadText, testConfig, visibleMessages } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** Registers an account through the real route. */
async function register(app: FastifyInstance, name: string): Promise<{ id: string; token: string }> {
  const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
  assert.equal(response.statusCode, 201);
  const body = response.json<{ account_id: string; token: string }>();
  return { id: body.account_id, token: body.token };
}

/** Longer than a whole round trip between two holds (12 hops). */
const ROUND_TRIP_MS = 8_000_000;
const HOPS_PER_ROUND_TRIP = 12;

describe("two games side by side", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: { ...bearerHandlers, ...qaHandlers } };
  });
  afterEach(async () => {
    await db.close();
  });

  function newGame(options: Partial<CreateGameOptions> = {}): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ...options });
  }

  async function send(
    gameId: string,
    body: string,
    extra: { fromSeat?: number; toSeat?: number; idempotencyKey?: string } = {},
  ): Promise<string> {
    const sent = await sendMessage(world, {
      gameId,
      fromSeat: 0,
      toSeat: 1,
      body,
      accountId: NO_PLAYER, idempotencyKey: randomUUID(),
      ...extra,
    });
    return sent.messageId;
  }

  /** Every row that belongs to one game, in a stable order, for "nothing here changed" comparisons. */
  async function rowsOf(gameId: string): Promise<Record<string, unknown[]>> {
    const queries: Record<string, string> = {
      games: "SELECT * FROM games WHERE id = $1",
      game_rng_keys: "SELECT * FROM game_rng_keys WHERE game_id = $1",
      seats: "SELECT * FROM seats WHERE game_id = $1 ORDER BY index",
      bearers: "SELECT * FROM bearers WHERE game_id = $1 ORDER BY seat, slot",
      messages: "SELECT * FROM messages WHERE game_id = $1 ORDER BY id",
      events: "SELECT * FROM events WHERE game_id = $1 ORDER BY sequence",
      event_log: "SELECT * FROM event_log WHERE game_id = $1 ORDER BY sequence",
      push_outbox: "SELECT * FROM push_outbox WHERE game_id = $1 ORDER BY message_id",
    };
    const rows: Record<string, unknown[]> = {};
    for (const [table, sql] of Object.entries(queries)) {
      rows[table] = (await db.pool.query(sql, [gameId])).rows;
    }
    return rows;
  }

  /** Guards that a settle works on one game's queue and rows only: with the same bearer slot travelling in both games and both due, a full round trip settled for A leaves every row of B as it was (events still queued, bearer still travelling, message undelivered, revision unmoved), and B's own settle then leaves A alone. */
  it("settles one game's events without touching the other", async () => {
    const a = await newGame();
    const b = await newGame();
    await send(a, "in-a");
    await send(b, "in-b");
    const untouchedB = await rowsOf(b);
    wall.advance(ROUND_TRIP_MS);

    assert.equal((await settle(world, a)).processed, HOPS_PER_ROUND_TRIP);
    assert.deepEqual(await rowsOf(b), untouchedB);
    const settledA = await rowsOf(a);
    assert.equal(settledA["events"]?.length, 0, "control: A's journey is over");
    assert.equal(settledA["push_outbox"]?.length, 1, "control: A's message was delivered");

    assert.equal((await settle(world, b)).processed, HOPS_PER_ROUND_TRIP);
    assert.deepEqual(await rowsOf(a), settledA);
  });

  /** Guards the send command's lookups: an idempotency key used in one game creates a new message in the other, the free bearer is taken from the sending game only (with every bearer of A away a send waits even though B has free ones, and B still sends), and a seat that exists only in another game is unknown. */
  it("sends using only the sending game's messages, bearers and seats", async () => {
    const a = await newGame({ seats: 2 });
    const b = await newGame();
    const idempotencyKey = randomUUID();
    const inA = await send(a, "in-a", { idempotencyKey });
    const inB = await send(b, "in-b", { idempotencyKey });
    assert.notEqual(inB, inA, "the same key in another game is a new message");

    await send(a, "second-in-a");
    const beforeB = await rowsOf(b);
    await send(a, "third-in-a");
    assert.deepEqual((await db.pool.query("SELECT 1 FROM messages WHERE body = 'third-in-a'")).rows, []);
    await assert.rejects(send(a, "to-seat-2", { fromSeat: 1, toSeat: 2 }), { code: "seat_not_found" });
    assert.deepEqual(await rowsOf(b), beforeB);

    await send(b, "second-in-b");
    const slots = await db.pool.query<{ game_id: string; slot: number; state: string }>(
      "SELECT game_id, slot, state FROM bearers WHERE seat = 0 AND game_id = $1 ORDER BY slot",
      [b],
    );
    assert.deepEqual(slots.rows.map((row) => row.state), ["outbound", "outbound"]);
  });

  /** Guards QA delivery: delivering a bearer now in one sandbox game cancels that game's pending arrival only; the same seat and slot in the other game keeps its arrival and its undelivered message. */
  it("delivers a bearer now without cancelling the other game's arrival", async () => {
    const a = await newGame({ sandbox: true });
    const b = await newGame({ sandbox: true });
    await send(a, "in-a");
    await send(b, "in-b");
    const untouchedB = await rowsOf(b);

    await qaDeliverNow(world, a, 0, 0);
    assert.deepEqual(await rowsOf(b), untouchedB);
    const delivered = await visibleMessages(world, a, 1);
    assert.deepEqual(delivered.map((m) => m.body), ["in-a"], "control: A's message arrived");
  });

  /** Guards QA clock changes: pausing, resuming, speeding up, advancing and setting the refresh interval of one sandbox game leave the other game's clock, revision, queue and log unchanged. */
  it("changes one game's clock and settings only", async () => {
    const a = await newGame({ sandbox: true });
    const b = await newGame({ sandbox: true });
    await send(a, "in-a");
    await send(b, "in-b");
    const untouchedB = await rowsOf(b);

    await qaPause(world, a);
    await qaResume(world, a);
    await qaSetSpeed(world, a, 5);
    await qaSetRefresh(world, a, 2);
    await qaAdvance(world, a, ROUND_TRIP_MS);
    assert.deepEqual(await rowsOf(b), untouchedB);
  });

  /** Guards the view over HTTP when the same accounts sit in both games on different seats: each game's view gives the caller that game's seat, bearers, messages and revision, and nothing from the other game. */
  it("builds each view from its own game, for accounts that sit in both", async () => {
    const app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    try {
      const alice = await register(app, "Alice");
      const bob = await register(app, "Bob");
      // Alice is seat 0 in A and seat 1 in B; Bob the other way round.
      const a = await newGame({ accountIds: [alice.id, bob.id] });
      const b = await newGame({ accountIds: [bob.id, alice.id] });
      const view = async (gameId: string, token: string): Promise<SeatView> => {
        const response = await app.inject({
          method: "GET",
          url: `/games/${gameId}/view`,
          headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(response.statusCode, 200);
        return response.json<SeatView>();
      };
      const untouchedB = await view(b, alice.token);
      const inA = await send(a, "in-a");

      const aliceInA = await view(a, alice.token);
      assert.equal(aliceInA.seat, 0);
      assert.deepEqual(aliceInA.messages.map((m) => m.id), [inA]);
      assert.deepEqual(aliceInA.units.bearers.map((u) => u.state), ["outbound", "at_hold"]);

      const aliceInB = await view(b, alice.token);
      assert.equal(aliceInB.seat, 1);
      assert.deepEqual(aliceInB, untouchedB, "A's send changed nothing in B's view");

      await send(b, "in-b");
      const bobInB = await view(b, bob.token);
      assert.equal(bobInB.seat, 0);
      assert.deepEqual(bobInB.messages.map((m) => m.body), ["in-b"]);
      assert.deepEqual(bobInB.units.bearers.map((u) => [u.slot, u.state]), [[0, "outbound"], [1, "at_hold"]]);
      assert.deepEqual((await view(a, alice.token)).messages.map((m) => m.body), ["in-a"]);
    } finally {
      await app.close();
    }
  });

  /** Guards message reads without HTTP: the view and the message query for a seat return that game's messages only, although the other game has messages for the same seat numbers. */
  it("lists only the asked game's messages", async () => {
    const a = await newGame();
    const b = await newGame();
    await send(a, "in-a");
    await send(b, "in-b");
    wall.advance(ROUND_TRIP_MS);
    for (const seat of [0, 1]) {
      assert.deepEqual((await visibleMessages(world, a, seat)).map((m) => m.body), ["in-a"]);
      assert.deepEqual((await visibleMessages(world, b, seat)).map((m) => m.body), ["in-b"]);
    }
  });

  /** Guards push addressing: a delivery in one game notifies the devices of that game's recipient seat only, not the account sitting on the same seat number in another game. */
  it("pushes a delivery to the recipient of its own game only", async () => {
    const app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    const ids: string[] = [];
    try {
      for (const name of ["Sender", "RecipientA", "RecipientB"]) {
        const { id } = await register(app, name);
        await db.pool.query("INSERT INTO device_tokens (token, account_id, platform) VALUES ($1, $2, 'android')", [
          `device-${name}`,
          id,
        ]);
        ids.push(id);
      }
    } finally {
      await app.close();
    }
    const [sender, recipientA, recipientB] = ids as [string, string, string];
    const a = await newGame({ accountIds: [sender, recipientA] });
    await newGame({ accountIds: [sender, recipientB] });
    await send(a, "in-a");
    wall.advance(ROUND_TRIP_MS);
    await settle(world, a);

    const sent = new FakePushSender();
    const dispatcher = new PushDispatcher(db.pool, sent, { warn: (): void => undefined });
    dispatcher.notify();
    await dispatcher.idle();
    await dispatcher.stop();
    assert.deepEqual(sent.sent.map((s) => s.token), ["device-RecipientA"]);
  });
});

describe("SettleTimer with two games", () => {
  /** Records the pending timeout instead of waiting for it. */
  class RecordingScheduler implements Scheduler {
    pending: { callback: () => void; delayMs: number } | null = null;

    setTimeout(callback: () => void, delayMs: number): unknown {
      this.pending = { callback, delayMs };
      return this.pending;
    }

    clearTimeout(handle: unknown): void {
      if (this.pending === handle) {
        this.pending = null;
      }
    }
  }

  let db: TestDatabase;
  let wall: FakeWallClock;
  let scheduler: RecordingScheduler;
  let seen: string[];
  let timer: SettleTimer;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    scheduler = new RecordingScheduler();
    seen = [];
    const handlers = defineHandlers({
      note: (context) => {
        seen.push(payloadText(context.event.payload));
        return null;
      },
    });
    timer = new SettleTimer({ pool: db.pool, wall, handlers }, { scheduler });
  });
  afterEach(async () => {
    await timer.stop();
    await db.close();
  });

  async function gameWithEvent(speed: number, dueAt: number, note: string): Promise<void> {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await db.pool.query("UPDATE games SET clock_speed = $2 WHERE id = $1", [id, speed]);
    await scheduleEvent(db.pool, id, "note", dueAt, note);
  }

  /** Guards the wake-up time: each game's next event is read from that game's own queue and converted with its own clock, so a faster game's clock is never applied to a slower game's earlier-numbered event. */
  it("times each game's wake-up from its own queue and clock", async () => {
    await gameWithEvent(1, 5_000, "slow"); // due after 5 s of wall time
    await gameWithEvent(10, 100_000, "fast"); // due after 10 s of wall time
    timer.start();
    await timer.whenIdle();
    assert.equal(scheduler.pending?.delayMs, 5_000);
    assert.deepEqual(seen, []);
  });

  /** Guards the re-arm after a settle: the follow-up check looks at the settled game's queue only, so another game's pending event is not read with the settled game's clock (which would wake the timer far too early). */
  it("does not time another game's event with the settled game's clock", async () => {
    await gameWithEvent(10, 50_000, "a"); // due after 5 s of wall time
    await gameWithEvent(1, 60_000, "b"); // due after 60 s of wall time
    timer.start();
    await timer.whenIdle();
    wall.advance(5_000);
    scheduler.pending?.callback();
    await timer.whenIdle();
    assert.deepEqual(seen, ["a"]);
    assert.equal(scheduler.pending?.delayMs, 30_000, "B is 55 s away, so the 30 s maximum sleep");
  });
});
