/** Covers the persisted world core against a real Postgres: game creation and its config snapshot, settle ordering and chaining, revision bumps, determinism, clock operations under the lock, concurrent settles on one game, and a restart settling its backlog. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, loadGame, loadSeats, scheduleEvent } from "../src/world/game.ts";
import type { Json } from "../src/world/game.ts";
import { qaAdvance, qaPause, qaResume, qaSetSpeed } from "../src/world/qa.ts";
import { DEFAULT_RULESET, RulesetError } from "../src/world/ruleset.ts";
import { lockGame, settle } from "../src/world/settle.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { createTestDatabase, defineHandlers, payloadText } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

interface LogRow {
  kind: string;
  due_at: string;
  outcome: Json;
  actor: string;
}

describe("world core", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let seen: string[];
  let handlers: EventHandlers;

  function deps(): WorldDeps {
    return { pool: db.pool, wall, handlers };
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    seen = [];
    handlers = defineHandlers({
      note: (context) => {
        seen.push(`${payloadText(context.event.payload)}@${String(context.now)}`);
        return { note: context.event.payload };
      },
      // Schedules a follow-up 1 s after itself, `count` more times.
      chain: async (context) => {
        const payload = context.event.payload as { count: number };
        seen.push(`chain${String(payload.count)}@${String(context.now)}`);
        if (payload.count > 0) {
          await context.schedule("chain", context.now + 1_000, { count: payload.count - 1 });
        }
        return null;
      },
      roll: (context) => {
        const value = context.rng.nextInt(1_000_000);
        seen.push(String(value));
        return { value };
      },
    });
  });
  afterEach(async () => {
    await db.close();
  });

  async function log(gameId: string): Promise<LogRow[]> {
    const result = await db.pool.query<LogRow>(
      "SELECT kind, due_at, outcome, actor FROM event_log WHERE game_id = $1 ORDER BY due_at, sequence",
      [gameId],
    );
    return result.rows;
  }

  async function revisionOf(gameId: string): Promise<number | undefined> {
    return (await loadGame(db.pool, gameId))?.revision;
  }

  async function pendingCount(gameId: string): Promise<number> {
    const result = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM events WHERE game_id = $1", [gameId]);
    return Number((result.rows[0] as { n: string }).n);
  }

  describe("createGame", () => {
    /** Guards the creation contract: the seed is stored with no draw made yet, the ruleset snapshot is stored on the game, the clock starts at 0 running, and revision starts at 0. */
    it("stores the seed, ruleset snapshot and clock", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 123, ruleset: { bearers_per_seat: 4 } });
      const game = await loadGame(db.pool, id);
      assert.ok(game !== null);
      assert.equal(game.seed, 123);
      assert.equal(game.rngCounter, 0);
      assert.equal(game.revision, 0);
      assert.equal(game.sandbox, false);
      assert.equal(game.status, "running");
      assert.deepEqual(game.config, { ...DEFAULT_RULESET, bearers_per_seat: 4 });
      assert.deepEqual(game.clock, { baseGameMs: 0, baseWallMs: wall.nowMs(), speed: 1, paused: false });
    });

    /** Guards the fixed seat layout: three seats whose holds are A_hold, B_hold, C_hold, with no account yet. */
    it("creates seats on the fixed holds", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      assert.deepEqual(await loadSeats(db.pool, id), [
        { index: 0, accountId: null, holdSpace: "A_hold" },
        { index: 1, accountId: null, holdSpace: "B_hold" },
        { index: 2, accountId: null, holdSpace: "C_hold" },
      ]);
    });

    /** Guards validation at creation: a bad ruleset, seed or seat count creates nothing at all. */
    it("rejects invalid input and writes nothing", async () => {
      await assert.rejects(createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset: { vision_radius_hops: 0 } }), RulesetError);
      await assert.rejects(createGame(db.pool, wall, { map: FIXTURE_MAP, seed: -1 }), RangeError);
      await assert.rejects(createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 ** 32 }), RangeError);
      await assert.rejects(createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, seats: 4 }), RangeError);
      const count = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM games");
      assert.equal((count.rows[0] as { n: string }).n, "0");
    });

    /** Guards that a game keeps its own snapshot: a later change to the defaults, or a hand edit of another game, does not alter it. */
    it("reads config only from the game row", async () => {
      const a = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      const b = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
      await db.pool.query("UPDATE games SET config = jsonb_set(config, '{message_max_length}', '10') WHERE id = $1", [b]);
      assert.equal((await loadGame(db.pool, a))?.config.message_max_length, DEFAULT_RULESET.message_max_length);
      assert.equal((await loadGame(db.pool, b))?.config.message_max_length, 10);
    });
  });

  describe("settle", () => {
    /** Guards ordering: due events run in (due time, insertion sequence) order regardless of insertion order, and later events are left queued. */
    it("processes due events in due-time then sequence order", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 3_000, "c");
      await scheduleEvent(db.pool, id, "note", 1_000, "b1");
      await scheduleEvent(db.pool, id, "note", 1_000, "b2");
      await scheduleEvent(db.pool, id, "note", 2_000, "a");
      await scheduleEvent(db.pool, id, "note", 9_000, "later");

      wall.advance(3_500);
      const result = await settle(deps(), id);

      assert.deepEqual(seen, ["b1@1000", "b2@1000", "a@2000", "c@3000"]);
      assert.equal(result.processed, 4);
      assert.equal(await pendingCount(id), 1);
      assert.deepEqual(
        (await log(id)).map((row) => row.kind + ":" + JSON.stringify(row.outcome)),
        ['note:{"note":"b1"}', 'note:{"note":"b2"}', 'note:{"note":"a"}', 'note:{"note":"c"}'],
      );
    });

    /** Guards that handlers see the event's own due time, never the wall clock, so a late settle gives the same result as an on-time one. */
    it("passes the event time, not the settle time", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 500, "x");
      wall.advance(1_000_000);
      await settle(deps(), id);
      assert.deepEqual(seen, ["x@500"]);
    });

    /** Guards chaining: an event that schedules more events due inside the same settle gets them processed in that settle, in order. */
    it("processes events scheduled by events", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "chain", 0, { count: 3 });
      wall.advance(2_500);
      await settle(deps(), id);
      assert.deepEqual(seen, ["chain3@0", "chain2@1000", "chain1@2000"]);
      assert.equal(await pendingCount(id), 1, "the chain's next link (due 3000) is still queued");
    });

    /** Guards that an event cannot schedule into its own past. */
    it("rejects scheduling before the current event", async () => {
      handlers = defineHandlers({
        bad: async (context) => {
          await context.schedule("note", context.now - 1);
          return null;
        },
      });
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "bad", 100);
      wall.advance(200);
      await assert.rejects(settle(deps(), id), /cannot be scheduled before/);
    });

    /** Guards revision semantics: it bumps once when a settle changed something and not at all for a settle that did nothing. */
    it("bumps revision only when something changed", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 1_000, "x");
      assert.equal((await settle(deps(), id)).revision, 0, "nothing due yet");
      wall.advance(1_000);
      assert.equal((await settle(deps(), id)).revision, 1);
      assert.equal((await settle(deps(), id)).revision, 1, "nothing left to do");
      assert.equal(await revisionOf(id), 1);
    });

    /** Guards the audit trail: the log records each settled event with its due time, outcome and actor, and a QA-scheduled event is logged as qa. */
    it("appends to the event log with the actor", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 10, "s");
      await scheduleEvent(db.pool, id, "note", 20, "q", "qa");
      wall.advance(100);
      await settle(deps(), id);
      assert.deepEqual(
        (await log(id)).map((row) => [row.due_at, row.actor]),
        [
          ["10", "system"],
          ["20", "qa"],
        ],
      );
    });

    /** Guards atomicity: when a handler fails, nothing from the settle is kept (the event stays queued, the log is empty, revision and draw count are unchanged). */
    it("rolls everything back when a handler throws", async () => {
      handlers = defineHandlers({
        ...handlers,
        boom: () => {
          throw new Error("boom");
        },
      });
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 5 });
      await scheduleEvent(db.pool, id, "roll", 1);
      await scheduleEvent(db.pool, id, "boom", 2);
      wall.advance(10);
      await assert.rejects(settle(deps(), id), /boom/);
      const game = await loadGame(db.pool, id);
      assert.ok(game !== null);
      assert.equal(game.revision, 0);
      assert.equal(game.rngCounter, 0);
      assert.equal(await pendingCount(id), 2);
      assert.equal((await log(id)).length, 0);
    });

    /** Guards that push stays best effort: an error thrown by onSettled is swallowed, so a settle that already committed still succeeds and keeps its work. */
    it("swallows an error thrown by onSettled", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 1, "x");
      wall.advance(10);
      let calls = 0;
      const onSettled = (): void => {
        calls += 1;
        throw new Error("push is down");
      };
      const result = await settle({ ...deps(), onSettled }, id);
      assert.equal(calls, 1);
      assert.equal(result.processed, 1);
      assert.equal(await revisionOf(id), 1);
      assert.equal(await pendingCount(id), 0);
    });

    /** Guards the failure mode for an event kind with no handler: it fails loudly and keeps the event rather than dropping it. */
    it("fails on an unknown event kind without losing the event", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "mystery", 1);
      wall.advance(10);
      await assert.rejects(settle(deps(), id), /No handler for event kind "mystery"/);
      assert.equal(await pendingCount(id), 1);
    });

    /** Guards the missing-game case: settling an id that does not exist reports found=false instead of throwing. */
    it("reports a missing game", async () => {
      const result = await settle(deps(), "00000000-0000-4000-8000-000000000000");
      assert.equal(result.found, false);
    });

    /** Guards that a finished game is never settled. */
    it("skips games that are not running", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 1, "x");
      await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
      wall.advance(100);
      assert.equal((await settle(deps(), id)).processed, 0);
      assert.deepEqual(seen, []);
    });
  });

  describe("determinism", () => {
    /** A game whose map seed and rules key both follow from `seed`, so its draws can be had again. */
    function newGame(seed: number): Promise<string> {
      return createGame(db.pool, wall, { map: FIXTURE_MAP, seed, rulesKey: Buffer.alloc(32, seed) });
    }

    async function runGame(seed: number): Promise<{ log: LogRow[]; rngCounter: number }> {
      const id = await newGame(seed);
      for (let i = 0; i < 20; i += 1) {
        await scheduleEvent(db.pool, id, "roll", i * 100);
      }
      await scheduleEvent(db.pool, id, "chain", 50, { count: 5 });
      wall.advance(1_000_000);
      await settle(deps(), id);
      return { log: await log(id), rngCounter: (await loadGame(db.pool, id))?.rngCounter ?? -1 };
    }

    /** Guards the determinism promise: the same rules key and events give an identical log and draw count; a different key does not. */
    it("gives the same log for the same rules key and events", async () => {
      const one = await runGame(77);
      const two = await runGame(77);
      const other = await runGame(78);
      assert.deepEqual(one, two);
      assert.notDeepEqual(one.log, other.log);
    });

    /** Guards that the draw count persists across settles: settling in two halves draws the same numbers as settling once. */
    it("continues the RNG across settles", async () => {
      const whole = await runGame(5);
      const id = await newGame(5);
      for (let i = 0; i < 20; i += 1) {
        await scheduleEvent(db.pool, id, "roll", i * 100);
      }
      await scheduleEvent(db.pool, id, "chain", 50, { count: 5 });
      wall.advance(1_000);
      await settle(deps(), id);
      assert.ok(((await loadGame(db.pool, id))?.rngCounter ?? 0) > 0, "the first half persisted its draw count");
      wall.advance(1_000_000);
      await settle(deps(), id);
      const rolls = (await log(id)).filter((row) => row.kind === "roll").map((row) => row.outcome);
      assert.deepEqual(
        rolls,
        whole.log.filter((row) => row.kind === "roll").map((row) => row.outcome),
      );
    });
  });

  describe("clock operations", () => {
    /** Guards that a paused game does not settle events that would otherwise be due, and resumes settling afterwards. */
    it("does not settle while paused", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
      await scheduleEvent(db.pool, id, "note", 5_000, "x");
      wall.advance(1_000);
      await qaPause(deps(), id);
      wall.advance(60_000);
      await settle(deps(), id);
      assert.deepEqual(seen, []);
      await qaResume(deps(), id);
      wall.advance(3_999);
      await settle(deps(), id);
      assert.deepEqual(seen, []);
      wall.advance(1);
      await settle(deps(), id);
      assert.deepEqual(seen, ["x@5000"]);
    });

    /** Guards that pausing first settles what was already due (those events belong before the pause) and that pause and resume bump the revision. */
    it("settles due events before pausing", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
      await scheduleEvent(db.pool, id, "note", 500, "early");
      wall.advance(1_000);
      const result = await qaPause(deps(), id);
      assert.deepEqual(seen, ["early@500"]);
      assert.equal(result.revision, 1);
      assert.equal((await qaResume(deps(), id)).revision, 2);
    });

    /** Guards the speed multiplier end to end: at 10x an event due in 10 s of game time is settled after 1 s of wall time. */
    it("settles faster at a higher speed", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
      await scheduleEvent(db.pool, id, "note", 10_000, "x");
      await qaSetSpeed(deps(), id, 10);
      wall.advance(999);
      await settle(deps(), id);
      assert.deepEqual(seen, []);
      wall.advance(1);
      await settle(deps(), id);
      assert.deepEqual(seen, ["x@10000"]);
    });

    /** Guards that an invalid speed fails without changing the stored clock or revision. */
    it("rejects an invalid speed without changes", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
      await assert.rejects(qaSetSpeed(deps(), id, 0), RangeError);
      const game = await loadGame(db.pool, id);
      assert.ok(game !== null);
      assert.equal(game.clock.speed, 1);
      assert.equal(game.revision, 0);
    });

    /** Guards the jump: qaAdvance settles a month of events in order, including ones scheduled during the jump, in a single call with no wall time passing. */
    it("jumps a month and settles everything in order", async () => {
      const month = 30 * 24 * 3_600_000;
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
      await scheduleEvent(db.pool, id, "chain", 0, { count: 29 });
      await scheduleEvent(db.pool, id, "note", 12 * 3_600_000, "mid");
      await qaAdvance(deps(), id, month);
      assert.equal(seen.filter((entry) => entry.startsWith("chain")).length, 30);
      assert.equal(seen[seen.length - 1], "mid@43200000");
    assert.ok(seen.includes("chain0@29000"));
      assert.ok(seen.includes("mid@43200000"));
      assert.ok(seen.indexOf("chain1@28000") < seen.indexOf("mid@43200000"));
    });
  });

  describe("locking", () => {
    /** Guards one-writer-per-game: while another transaction holds the game's advisory lock, a settle waits, and it completes once the lock is released. */
    it("waits for the game lock", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await scheduleEvent(db.pool, id, "note", 1, "x");
      wall.advance(10);

      const holder = await db.pool.connect();
      await holder.query("BEGIN");
      await lockGame(holder, id);

      let finished = false;
      const pending = settle(deps(), id).then(() => {
        finished = true;
      });
      // Wait until Postgres reports a backend blocked on an advisory lock, then check the settle has not completed.
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const waiting = await db.pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted",
        );
        if (Number((waiting.rows[0] as { n: string }).n) > 0) {
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(finished, false);
      assert.deepEqual(seen, []);

      await holder.query("COMMIT");
      holder.release();
      await pending;
      assert.equal(finished, true);
      assert.deepEqual(seen, ["x@1"]);
    });

    /** Guards exactly-once processing: two concurrent settles of one game never run handlers at the same time and process each event once. */
    it("serializes concurrent settles on one game", async () => {
      let active = 0;
      let overlapped = false;
      handlers = defineHandlers({
        slow: async () => {
          active += 1;
          overlapped ||= active > 1;
          await new Promise((resolve) => setImmediate(resolve));
          active -= 1;
          return null;
        },
      });
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      for (let i = 0; i < 10; i += 1) {
        await scheduleEvent(db.pool, id, "slow", i);
      }
      wall.advance(100);
      const results = await Promise.all([settle(deps(), id), settle(deps(), id)]);
      assert.equal(overlapped, false);
      assert.equal(results[0].processed + results[1].processed, 10);
      assert.equal((await log(id)).length, 10);
      assert.equal(await revisionOf(id), 1);
    });

    /** Guards that different games do not block each other: a held lock on one game does not stop another from settling. */
    it("does not block other games", async () => {
      const a = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      const b = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
      await scheduleEvent(db.pool, b, "note", 1, "b");
      wall.advance(10);
      const holder = await db.pool.connect();
      await holder.query("BEGIN");
      await lockGame(holder, a);
      try {
        await settle(deps(), b);
        assert.deepEqual(seen, ["b@1"]);
      } finally {
        await holder.query("COMMIT");
        holder.release();
      }
    });
  });

  describe("restart", () => {
    /** Guards the lazy catch-up promise: a game left alone (server down) for a long time settles its whole backlog in order on the next settle, even from a brand-new set of dependencies. */
    it("settles a backlog in order after downtime", async () => {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 9 });
      for (const [index, due] of [5_000, 1_000, 3_000, 2_000, 4_000].entries()) {
        await scheduleEvent(db.pool, id, "note", due, String(index));
      }
      // The "server" goes away; days pass; a new process (fresh deps and handlers) starts up.
      wall.advance(3 * 24 * 3_600_000);
      seen = [];
      const restarted: WorldDeps = { pool: db.pool, wall, handlers: { ...handlers } };
      const result = await settle(restarted, id);
      assert.equal(result.processed, 5);
      assert.deepEqual(seen, ["1@1000", "3@2000", "2@3000", "4@4000", "0@5000"]);
    });
  });
});
