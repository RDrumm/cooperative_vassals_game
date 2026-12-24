/** Covers the settle timer with a fake wall clock and fake scheduler (no sleeping): it wakes for the next due event, settles it, skips paused games, never overlaps runs, backs off after failures, and waits for a run in flight on stop. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { qaPause } from "../src/world/qa.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { SettleTimer, systemScheduler } from "../src/world/timer.ts";
import type { Scheduler } from "../src/world/timer.ts";
import { createTestDatabase, defineHandlers, payloadText } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** A scheduler that records the pending timeout instead of waiting for it. */
class FakeScheduler implements Scheduler {
  pending: { callback: () => void; delayMs: number } | null = null;

  setTimeout(callback: () => void, delayMs: number): unknown {
    const entry = { callback, delayMs };
    this.pending = entry;
    return entry;
  }

  clearTimeout(handle: unknown): void {
    if (this.pending === handle) {
      this.pending = null;
    }
  }

  /** Fires the pending timeout, as if its delay had elapsed. */
  fire(): void {
    const entry = this.pending;
    assert.ok(entry !== null, "a timeout was pending");
    this.pending = null;
    entry.callback();
  }
}

describe("SettleTimer", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let scheduler: FakeScheduler;
  let seen: string[];
  let handlers: EventHandlers;
  let errors: unknown[];

  function deps(): WorldDeps {
    return { pool: db.pool, wall, handlers };
  }

  /** The delay of the pending wake-up (a function, so assertion narrowing does not apply). */
  function pendingDelay(): number | undefined {
    return scheduler.pending?.delayMs;
  }

  function newTimer(extra: { maxSleepMs?: number } = {}): SettleTimer {
    return new SettleTimer(deps(), {
      scheduler,
      initialBackoffMs: 1_000,
      maxBackoffMs: 4_000,
      onError: (error: unknown): void => {
        errors.push(error);
      },
      ...extra,
    });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    scheduler = new FakeScheduler();
    seen = [];
    errors = [];
    handlers = defineHandlers({
      note: (context) => {
        seen.push(payloadText(context.event.payload));
        return null;
      },
    });
  });
  afterEach(async () => {
    await db.close();
  });

  /** Guards the wake-up: with only a future event the timer sleeps exactly until it is due, then settles it when the delay passes. */
  it("sleeps until the next event and settles it", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "note", 5_000, "x");
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 5_000);
    assert.deepEqual(seen, []);

    wall.advance(5_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["x"]);
    await timer.stop();
  });

  /** Guards re-arming after a successful settle: when settling an event queues a follow-up a little later, the timer wakes for that follow-up rather than sleeping the full maximum, so a chain of short hops advances while nobody is online. */
  it("wakes for follow-up events queued by a settle", async () => {
    handlers = defineHandlers({
      chain: async (context) => {
        const payload = context.event.payload as { count: number };
        seen.push(`chain${String(payload.count)}`);
        if (payload.count > 0) {
          await context.schedule("chain", context.now + 5_000, { count: payload.count - 1 });
        }
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "chain", 1_000, { count: 2 });
    wall.advance(1_000);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, ["chain2"]);
    assert.equal(pendingDelay(), 5_000, "wakes for the follow-up, not the 30 s maximum");

    wall.advance(5_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["chain2", "chain1"]);
    assert.equal(pendingDelay(), 5_000);

    wall.advance(5_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["chain2", "chain1", "chain0"]);
    assert.equal(pendingDelay(), 30_000, "nothing left queued, so the normal idle sleep");
    await timer.stop();
  });

  /** Guards the idle sleep: with nothing queued the timer still re-checks after the maximum sleep, so events from other writers are noticed. */
  it("re-checks after the maximum sleep when idle", async () => {
    await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const timer = newTimer({ maxSleepMs: 7_000 });
    timer.start();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 7_000);
    await timer.stop();
  });

  /** Guards speed handling: at 10x the timer wakes after a tenth of the game-time gap. */
  it("honours the game's speed", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await db.pool.query("UPDATE games SET clock_speed = 10 WHERE id = $1", [id]);
    await scheduleEvent(db.pool, id, "note", 10_000, "x");
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 1_000);
    await timer.stop();
  });

  /** Guards that a paused game is left alone however far wall time moves. */
  it("ignores paused games", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
    await scheduleEvent(db.pool, id, "note", 1_000, "x");
    await qaPause(deps(), id);
    wall.advance(1_000_000);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, []);
    await timer.stop();
  });

  /** Guards the backlog case: events already due when the timer starts (a restart) are settled by its first run, in order. */
  it("settles a backlog on its first run", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "note", 2_000, "second");
    await scheduleEvent(db.pool, id, "note", 1_000, "first");
    wall.advance(10_000);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, ["first", "second"]);
    await timer.stop();
  });

  /** Guards error handling: a failing game is reported and retried only once its own back-off has elapsed, the delay doubles while it keeps failing up to the cap, and it recovers when the cause is fixed. */
  it("retries a failed game with back-off", async () => {
    let failing = true;
    handlers = defineHandlers({
      flaky: () => {
        if (failing) {
          throw new Error("down");
        }
        seen.push("ok");
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "flaky", 1);
    wall.advance(10);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.equal(errors.length, 1);
    assert.equal(pendingDelay(), 1_000);

    // An early wake-up inside the back-off window does not retry the game.
    wall.advance(500);
    scheduler.fire();
    await timer.whenIdle();
    assert.equal(errors.length, 1);
    assert.equal(pendingDelay(), 500);

    for (const expected of [2_000, 4_000, 4_000]) {
      wall.advance(pendingDelay() ?? 0);
      scheduler.fire();
      await timer.whenIdle();
      assert.equal(pendingDelay(), expected);
    }

    failing = false;
    wall.advance(4_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["ok"]);
    assert.equal(pendingDelay(), 30_000, "back to the normal idle sleep");
    await timer.stop();
  });

  /** Guards isolation: while one game is backing off after repeated failures, another game's newly due event is settled on the next wake-up rather than waiting out the failing game's delay. */
  it("does not let a failing game delay a healthy one", async () => {
    handlers = defineHandlers({
      ...handlers,
      boom: () => {
        throw new Error("boom");
      },
    });
    const bad = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const good = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await scheduleEvent(db.pool, bad, "boom", 1);
    wall.advance(10);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    for (let i = 0; i < 3; i += 1) {
      wall.advance(pendingDelay() ?? 0);
      scheduler.fire();
      await timer.whenIdle();
    }
    assert.equal(pendingDelay(), 4_000, "the bad game is backing off at the cap");

    // The healthy game gets an event that is due 100 ms from now (game time equals elapsed wall time at speed 1).
    const elapsed = wall.nowMs() - Date.UTC(2026, 0, 1);
    await scheduleEvent(db.pool, good, "note", elapsed + 100, "healthy");
    wall.advance(100);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["healthy"]);
    await timer.stop();
  });

  /** Guards that one broken game does not stop the others from being settled in the same run. */
  it("settles other games when one fails", async () => {
    handlers = defineHandlers({
      ...handlers,
      boom: () => {
        throw new Error("boom");
      },
    });
    const bad = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const good = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await scheduleEvent(db.pool, bad, "boom", 1);
    await scheduleEvent(db.pool, good, "note", 1, "fine");
    wall.advance(10);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, ["fine"]);
    assert.equal(errors.length, 1);
    await timer.stop();
  });

  /** Guards isolation from a stored ruleset this server cannot read: the game holding it is reported and retried with back-off, and a game listed after it is still settled. */
  it("settles other games when one has an unreadable ruleset", async () => {
    const bad = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const good = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await scheduleEvent(db.pool, bad, "note", 1, "unreadable");
    await scheduleEvent(db.pool, good, "note", 1, "fine");
    await db.pool.query("UPDATE games SET config = '{}' WHERE id = $1", [bad]);
    // The listing has no ORDER BY and an update moves a row to the end, so rewrite the good game to list it last.
    await db.pool.query("UPDATE games SET config = config WHERE id = $1", [good]);
    wall.advance(10);
    const failedGames: (string | null)[] = [];
    const timer = new SettleTimer(deps(), {
      scheduler,
      initialBackoffMs: 1_000,
      maxBackoffMs: 4_000,
      onError: (_error, gameId): void => {
        failedGames.push(gameId);
      },
    });
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, ["fine"]);
    assert.deepEqual(failedGames, [bad]);
    assert.equal(pendingDelay(), 1_000);

    wall.advance(1_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(failedGames, [bad, bad]);
    assert.equal(pendingDelay(), 2_000);
    await timer.stop();
  });

  /**
   * A pool that counts the timer's "which games are due" queries: one per run, made as soon as the run starts, so a
   * second run beginning while one is in flight shows up at once. (Two overlapping settles of one game would not: the
   * game lock serialises them.)
   */
  function countingDeps(): { counted: WorldDeps; runs: () => number; connections: () => number } {
    let runs = 0;
    let connections = 0;
    const pool = {
      connect: () => {
        connections += 1;
        return db.pool.connect();
      },
      query: (text: string, values?: unknown[]) => {
        if (text.includes("FROM games WHERE status = 'running'")) {
          runs += 1;
        }
        return db.pool.query(text, values);
      },
    } as unknown as WorldDeps["pool"];
    return { counted: { ...deps(), pool }, runs: () => runs, connections: () => connections };
  }

  /** Guards the real scheduler the server runs on: a cancelled timeout never fires, so stopping or re-arming leaves no stale wake-up behind. */
  it("cancels a timeout on the system scheduler", async () => {
    let fired = false;
    const handle = systemScheduler.setTimeout(() => {
      fired = true;
    }, 0);
    systemScheduler.clearTimeout(handle);
    // A later timeout fires after an earlier, shorter one, so by now the cancelled one would have run.
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fired, false);
  });

  /** Guards `start()` on a timer that is already started: it begins no extra run and leaves the scheduled wake-up as it was. */
  it("ignores a second start", async () => {
    const { counted, runs } = countingDeps();
    const timer = new SettleTimer(counted, { scheduler });
    timer.start();
    await timer.whenIdle();
    const wakeUp = scheduler.pending;

    timer.start();
    // A run makes its query as soon as it starts, so an extra one is counted before start() returns.
    assert.equal(runs(), 1);
    assert.equal(scheduler.pending, wakeUp);
    await timer.stop();
  });

  /**
   * Guards against doubled work: ticks that fire while a game is still settling start no second settle of it, and two
   * ticks at once start one run that lists the games, with exactly one more after it.
   */
  it("does not settle a game twice at once when ticks fire during its settle", async () => {
    const flags = { started: false };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    handlers = defineHandlers({
      slow: async () => {
        flags.started = true;
        await gate;
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "slow", 5_000);
    const { counted, runs, connections } = countingDeps();
    const timer = new SettleTimer(counted, { scheduler });
    timer.start();
    await timer.whenIdle();
    // Kept so it can fire again, as a late or duplicated timeout would.
    const tick = scheduler.pending?.callback;
    assert.ok(tick !== undefined);

    wall.advance(5_000);
    scheduler.fire();
    while (!flags.started) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    try {
      assert.equal(runs(), 2);
      tick();
      tick();
      // A run makes its query as soon as it starts: the second tick started none beside it.
      assert.equal(runs(), 3);
      // The second tick is answered by one run after it, while the game is still settling.
      while (runs() < 4) {
        await new Promise((resolve) => setImmediate(resolve));
      }

      release();
      await timer.whenIdle();
      // Those, and the one a finished settle always starts.
      assert.equal(runs(), 5);
      assert.equal(connections(), 1, "the game was settled once");
    } finally {
      // Also on a failure, so no run is left holding a connection while the database is dropped.
      release();
      await timer.stop();
      await timer.whenIdle();
    }
  });

  /** Guards the database-failure path: when the query listing the games fails, the failure is reported (for no game), the retry delay doubles from the first delay up to the cap, a recovered database is settled and returns to the normal sleep, and a later failure starts again from the first delay. */
  it("backs off while the database fails and recovers", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "note", 1, "after recovery");
    wall.advance(10);
    await db.pool.query("ALTER TABLE games RENAME TO games_away");
    const failedGames: (string | null)[] = [];
    const timer = new SettleTimer(deps(), {
      scheduler,
      initialBackoffMs: 1_000,
      maxBackoffMs: 4_000,
      onError: (_error, gameId): void => {
        failedGames.push(gameId);
      },
    });
    timer.start();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 1_000);
    for (const expected of [2_000, 4_000, 4_000]) {
      wall.advance(pendingDelay() ?? 0);
      scheduler.fire();
      await timer.whenIdle();
      assert.equal(pendingDelay(), expected);
    }
    assert.deepEqual(failedGames, [null, null, null, null]);
    assert.deepEqual(seen, []);

    await db.pool.query("ALTER TABLE games_away RENAME TO games");
    wall.advance(4_000);
    scheduler.fire();
    await timer.whenIdle();
    assert.deepEqual(seen, ["after recovery"]);
    assert.equal(pendingDelay(), 30_000);

    await db.pool.query("ALTER TABLE games RENAME TO games_away");
    scheduler.fire();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 1_000, "the count of failures started over");
    assert.equal(failedGames.length, 5);
    await timer.stop();
  });

  /** Guards graceful shutdown: stop() does not return until the run in flight has finished, and no new wake-up is scheduled afterwards. */
  it("waits for a run in flight on stop", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const flags = { started: false, finished: false };
    handlers = defineHandlers({
      slow: async () => {
        flags.started = true;
        await gate;
        flags.finished = true;
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "slow", 1);
    wall.advance(10);
    const timer = newTimer();
    timer.start();
    while (!flags.started) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    let stopped = false;
    const stopping = timer.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
    release();
    await stopping;
    assert.equal(flags.finished, true);
    assert.equal(scheduler.pending, null);
  });
});
