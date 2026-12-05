/** Covers message bearers against a real Postgres: shortest paths on the fixed map, hop-by-hop delivery timing, the return trip, bearer exhaustion and recovery, idempotent replay, validation, that an undelivered body never reaches anyone but its sender, and determinism. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { bearerHandlers, sendMessage } from "../src/world/bearers.ts";
import type { SentMessage } from "../src/world/bearers.ts";
import { createGame, loadGame } from "../src/world/game.ts";
import { shortestPath } from "../src/world/map.ts";
import { qaViewAs } from "../src/world/qa.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { createTestDatabase, visibleMessages } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

/** One edge is 10 long and the default speed is 60 s per unit, so a hop takes 10 minutes. */
const HOP_MS = 600_000;
/** Seat 0 (A_hold) to seat 1 (B_hold) is six hops; seat 0 to seat 2 (C_hold) is five. */
const A_TO_B_MS = 6 * HOP_MS;
const A_TO_C_MS = 5 * HOP_MS;

interface BearerRow {
  seat: number;
  slot: number;
  state: string;
  arrives_at: string | null;
}

describe("shortestPath", () => {
  /** Guards route finding on the fixed map: hold to hold goes through the hub, in order, both directions. */
  it("finds the route between holds", () => {
    assert.deepEqual(shortestPath("A_hold", "B_hold"), ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"]);
    assert.deepEqual(shortestPath("C_hold", "A_hold"), ["C_hold", "c1", "hub", "a2", "a1", "A_hold"]);
    assert.deepEqual(shortestPath("hub", "hub"), ["hub"]);
  });
});

describe("bearers and messages", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;

  function deps(): WorldDeps {
    return { pool: db.pool, wall, handlers: { ...bearerHandlers } };
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
  });
  afterEach(async () => {
    await db.close();
  });

  async function bearers(gameId: string, seat: number): Promise<BearerRow[]> {
    const result = await db.pool.query<BearerRow>(
      "SELECT seat, slot, state, arrives_at FROM bearers WHERE game_id = $1 AND seat = $2 ORDER BY slot",
      [gameId, seat],
    );
    return result.rows;
  }

  async function states(gameId: string, seat: number): Promise<string[]> {
    return (await bearers(gameId, seat)).map((row) => row.state);
  }

  function send(gameId: string, fromSeat: number, toSeat: number, body = "hello", key: string = randomUUID()): Promise<SentMessage> {
    return sendMessage(deps(), { gameId, fromSeat, toSeat, body, idempotencyKey: key });
  }

  async function rejectsWith(promise: Promise<unknown>, status: number, code: string): Promise<void> {
    await assert.rejects(promise, (error: unknown) => {
      return error instanceof AppError && error.statusCode === status && error.code === code;
    });
  }

  /** Every seat's view of every message body, as one string, to search for a leaked body. */
  async function everythingSeen(gameId: string, seats: number[]): Promise<Record<number, string>> {
    const seen: Record<number, string> = {};
    for (const seat of seats) {
      seen[seat] = JSON.stringify(await visibleMessages(deps(), gameId, seat));
    }
    return seen;
  }

  describe("creating a game", () => {
    /** Guards bearer setup: every seat gets exactly bearers_per_seat bearers, all at the hold, from the game's own config. */
    it("gives each seat its bearers at the hold", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, ruleset: { bearers_per_seat: 3 } });
      for (const seat of [0, 1, 2]) {
        assert.deepEqual(await states(id, seat), ["at_hold", "at_hold", "at_hold"]);
      }
    });
  });

  describe("delivery", () => {
    /** Guards hop-by-hop timing over six hops: the message is undelivered until the final arrival, then delivered_at is exactly the sum of the hop times, and each hop was its own event. */
    it("delivers after the sum of the hop times", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      const sent = await send(id, 0, 1, "march at dawn");
      assert.equal(sent.sentAt, 0);
      assert.deepEqual(await states(id, 0), ["outbound", "at_hold"]);

      wall.advance(A_TO_B_MS - 1);
      await settle(deps(), id);
      assert.equal((await visibleMessages(deps(), id, 1)).length, 0);

      wall.advance(1);
      const delivered = await visibleMessages(deps(), id, 1);
      assert.deepEqual(delivered, [
        { id: sent.messageId, fromSeat: 0, toSeat: 1, body: "march at dawn", sentAt: 0, deliveredAt: A_TO_B_MS },
      ]);

      const arrivals = await db.pool.query<{ due_at: string; outcome: { result: string } }>(
        "SELECT due_at, outcome FROM event_log WHERE game_id = $1 AND kind = 'bearer_arrive' ORDER BY due_at, sequence",
        [id],
      );
      assert.deepEqual(
        arrivals.rows.map((row) => [Number(row.due_at), row.outcome.result]),
        [
          [HOP_MS, "onward"],
          [2 * HOP_MS, "onward"],
          [3 * HOP_MS, "onward"],
          [4 * HOP_MS, "onward"],
          [5 * HOP_MS, "onward"],
          [6 * HOP_MS, "delivered"],
        ],
      );
    });

    /** Guards the route choice and the config snapshot: a shorter trip to seat 2 takes five hops, and a game created with a faster bearer uses its own stored speed. */
    it("uses the shortest route and the game's own speed", async () => {
      const slow = await createGame(db.pool, wall, { seed: 1 });
      const fast = await createGame(db.pool, wall, { seed: 1, ruleset: { bearer_seconds_per_length: 30 } });
      await send(slow, 0, 2);
      await send(fast, 0, 2);
      wall.advance(A_TO_C_MS / 2);
      assert.equal((await visibleMessages(deps(), fast, 2)).length, 1);
      assert.equal((await visibleMessages(deps(), slow, 2)).length, 0);
      wall.advance(A_TO_C_MS / 2);
      assert.equal((await visibleMessages(deps(), slow, 2)).length, 1);
    });

    /** Guards the return trip: after delivery the bearer is returning along the same route and is unavailable until it reaches its own hold, taking as long as the trip out. */
    it("returns along the same route and becomes available at home", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, ruleset: { bearers_per_seat: 1 } });
      await send(id, 0, 1);

      wall.advance(A_TO_B_MS);
      await settle(deps(), id);
      assert.deepEqual(await states(id, 0), ["returning"]);

      wall.advance(A_TO_B_MS - 1);
      await settle(deps(), id);
      assert.deepEqual(await states(id, 0), ["returning"]);

      wall.advance(1);
      await settle(deps(), id);
      assert.deepEqual(await states(id, 0), ["at_hold"]);
      const row = await db.pool.query<{ route: string | null; message_id: string | null }>(
        "SELECT route, message_id FROM bearers WHERE game_id = $1 AND seat = 0",
        [id],
      );
      assert.equal(row.rows[0]?.route, null);
      assert.equal(row.rows[0].message_id, null);
    });

    /** Guards that a long absence is caught up in one settle: sending, then nobody looking until after the whole round trip, still delivers at the right game time and frees the bearer. */
    it("catches up a whole round trip in one settle", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, ruleset: { bearers_per_seat: 1 } });
      const sent = await send(id, 0, 2);
      wall.advance(10 * A_TO_C_MS);
      const seen = await visibleMessages(deps(), id, 2);
      assert.equal(seen[0]?.deliveredAt, A_TO_C_MS);
      assert.deepEqual(await states(id, 0), ["at_hold"]);
      assert.equal(seen[0].id, sent.messageId);
    });
  });

  describe("bearer supply", () => {
    /** Guards exhaustion and recovery: with two bearers a third send fails with 409 no_bearer_available and leaves no trace, other seats are unaffected, and the first bearer back at the hold makes sending possible again. */
    it("runs out of bearers and recovers", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      await send(id, 0, 2);
      await send(id, 0, 2);
      const before = (await loadGame(db.pool, id))?.revision;
      await rejectsWith(send(id, 0, 1), 409, "no_bearer_available");
      const count = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM messages WHERE game_id = $1", [id]);
      assert.equal(count.rows[0]?.n, "2");
      assert.equal((await loadGame(db.pool, id))?.revision, before);

      await send(id, 2, 0);

      wall.advance(2 * A_TO_C_MS);
      await send(id, 0, 1);
      assert.deepEqual(await states(id, 0), ["outbound", "at_hold"]);
    });
  });

  describe("idempotency", () => {
    /** Guards replay: the same key returns the first result, creates no second message, uses no second bearer and does not move the revision. */
    it("returns the first result for a repeated key", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      const key = randomUUID();
      const first = await send(id, 0, 1, "one", key);
      const revision = (await loadGame(db.pool, id))?.revision;
      const again = await send(id, 0, 1, "different body", key);
      assert.deepEqual(again, first);
      assert.equal((await loadGame(db.pool, id))?.revision, revision);
      assert.deepEqual(await states(id, 0), ["outbound", "at_hold"]);
      const stored = await db.pool.query<{ body: string }>("SELECT body FROM messages WHERE game_id = $1", [id]);
      assert.deepEqual(
        stored.rows.map((row) => row.body),
        ["one"],
      );
    });

    /** Guards the retry that matters: after the first call took the last bearer, a repeat still answers with the first result instead of no_bearer_available, while a new key is refused. */
    it("answers a retry even when no bearer is left", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, ruleset: { bearers_per_seat: 1 } });
      const key = randomUUID();
      const first = await send(id, 0, 1, "x", key);
      assert.deepEqual(await send(id, 0, 1, "x", key), first);
      await rejectsWith(send(id, 0, 1, "x"), 409, "no_bearer_available");
    });

    /** Guards scoping: keys are per sender, so another seat reusing the same key sends its own message. */
    it("scopes keys to the sending seat", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      const key = randomUUID();
      const a = await send(id, 0, 1, "a", key);
      const b = await send(id, 1, 0, "b", key);
      assert.notEqual(a.messageId, b.messageId);
    });
  });

  describe("validation", () => {
    /** Guards input checks: self-addressed, empty, over-long (counted in characters, from the game's config), unknown seats, a bad key and an unknown game are each refused with a stable code, and nothing is created. */
    it("refuses bad commands", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, ruleset: { message_max_length: 5 } });
      await rejectsWith(send(id, 0, 0), 400, "message_to_self");
      await rejectsWith(send(id, 0, 1, "   "), 400, "message_empty");
      await rejectsWith(send(id, 0, 1, "123456"), 400, "message_too_long");
      await rejectsWith(send(id, 0, 3), 404, "seat_not_found");
      await rejectsWith(send(id, 7, 1), 404, "seat_not_found");
      await rejectsWith(send(id, 0.5, 1), 404, "seat_not_found");
      await rejectsWith(send(id, 0, 1, "hi", "not-a-uuid"), 400, "bad_request");
      await rejectsWith(send(randomUUID(), 0, 1), 404, "game_not_found");
      await send(id, 0, 1, "😀😀😀😀😀");
      const count = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM messages");
      assert.equal(count.rows[0]?.n, "1");
      assert.deepEqual(await states(id, 0), ["outbound", "at_hold"]);
    });

    /** Guards that a seat the game does not have (a two-seat game's third seat) is refused as unknown. */
    it("refuses a seat the game was created without", async () => {
      const id = await createGame(db.pool, wall, { seed: 1, seats: 2 });
      await rejectsWith(send(id, 0, 2), 404, "seat_not_found");
    });
  });

  describe("message privacy", () => {
    /** Guards the delivery rule at every point: before sending, in flight, one tick before delivery, at delivery and after the return, the body is absent from the recipient's and a bystander's data, always present for the sender, and present for the recipient exactly from delivery. */
    it("never shows an undelivered body to anyone but the sender", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      const secret = "the-password-is-swordfish";
      const ticks = [0, HOP_MS, A_TO_B_MS - 1, A_TO_B_MS, A_TO_B_MS + HOP_MS, 2 * A_TO_B_MS];

      assert.deepEqual(await visibleMessages(deps(), id, 1), []);
      await send(id, 0, 1, secret);
      let elapsed = 0;
      for (const tick of ticks) {
        wall.advance(tick - elapsed);
        elapsed = tick;
        const seen = await everythingSeen(id, [0, 1, 2]);
        assert.ok(seen[0]?.includes(secret), `sender at ${String(tick)}`);
        assert.equal(seen[2]?.includes(secret), false, `bystander at ${String(tick)}`);
        assert.equal(seen[1]?.includes(secret), tick >= A_TO_B_MS, `recipient at ${String(tick)}`);
      }
    });

    /** Guards the sender's view: they see their own message as undelivered (deliveredAt null) while it is in flight, and the recipient never sees a message addressed to someone else. */
    it("shows the sender their own pending message", async () => {
      const id = await createGame(db.pool, wall, { seed: 1 });
      const sent = await send(id, 0, 1, "pending");
      assert.deepEqual(await visibleMessages(deps(), id, 0), [
        { id: sent.messageId, fromSeat: 0, toSeat: 1, body: "pending", sentAt: 0, deliveredAt: null },
      ]);
      wall.advance(10 * A_TO_B_MS);
      assert.deepEqual(await visibleMessages(deps(), id, 2), []);
    });

    /** Guards that reading a seat's view, messages included, for a game or a seat that does not exist is a 404, not an empty inbox. The QA view-as call is the one read where the caller names the seat. */
    it("refuses to read an unknown game or seat", async () => {
      await rejectsWith(qaViewAs(deps(), randomUUID(), 0), 404, "game_not_found");
      const id = await createGame(db.pool, wall, { seed: 1, sandbox: true });
      await rejectsWith(qaViewAs(deps(), id, 5), 404, "seat_not_found");
      await rejectsWith(qaViewAs(deps(), id, 0.5), 404, "seat_not_found");
    });
  });

  describe("determinism", () => {
    /** Guards replayability: two games with the same seed and the same commands at the same game times produce identical event logs and delivery times. */
    it("produces the same history for the same inputs", async () => {
      async function play(): Promise<unknown[]> {
        const id = await createGame(db.pool, wall, { seed: 9 });
        await send(id, 0, 1, "a");
        wall.advance(HOP_MS);
        await send(id, 2, 0, "b");
        wall.advance(20 * HOP_MS);
        await settle(deps(), id);
        const log = await db.pool.query<{ due_at: string; kind: string; payload: unknown; outcome: unknown }>(
          "SELECT due_at, kind, payload, outcome FROM event_log WHERE game_id = $1 ORDER BY due_at, sequence",
          [id],
        );
        const delivered = await db.pool.query<{ body: string; delivered_at: string }>(
          "SELECT body, delivered_at FROM messages WHERE game_id = $1 ORDER BY body",
          [id],
        );
        return [log.rows, delivered.rows];
      }
      const first = await play();
      const second = await play();
      assert.deepEqual(second, first);
      assert.equal((first[0] as unknown[]).length, 12 + 10);
    });
  });
});
