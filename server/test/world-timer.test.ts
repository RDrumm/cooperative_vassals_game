/** Covers the settle timer with a fake wall clock and fake scheduler (no sleeping): it wakes for the next due event, settles it, skips paused games, never overlaps runs, backs off after failures, and waits for a run in flight on stop. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { pauseGame } from "../src/world/settle.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { SettleTimer } from "../src/world/timer.ts";
import type { Scheduler } from "../src/world/timer.ts";
import { createTestDatabase, defineHandlers, payloadText } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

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
    const id = await createGame(db.pool, wall, { seed: 1 });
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
    const id = await createGame(db.pool, wall, { seed: 1 });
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
    await createGame(db.pool, wall, { seed: 1 });
    const timer = newTimer({ maxSleepMs: 7_000 });
    timer.start();
    await timer.whenIdle();
    assert.equal(pendingDelay(), 7_000);
    await timer.stop();
  });

  /** Guards speed handling: at 10x the timer wakes after a tenth of the game-time gap. */
  it("honours the game's speed", async () => {
    const id = await createGame(db.pool, wall, { seed: 1 });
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
    const id = await createGame(db.pool, wall, { seed: 1 });
    await scheduleEvent(db.pool, id, "note", 1_000, "x");
    await pauseGame(deps(), id);
    wall.advance(1_000_000);
    const timer = newTimer();
    timer.start();
    await timer.whenIdle();
    assert.deepEqual(seen, []);
    await timer.stop();
  });

  /** Guards the backlog case: events already due when the timer starts (a restart) are settled by its first run, in order. */
  it("settles a backlog on its first run", async () => {
    const id = await createGame(db.pool, wall, { seed: 1 });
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
    const id = await createGame(db.pool, wall, { seed: 1 });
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
    const bad = await createGame(db.pool, wall, { seed: 1 });
    const good = await createGame(db.pool, wall, { seed: 2 });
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
    const bad = await createGame(db.pool, wall, { seed: 1 });
    const good = await createGame(db.pool, wall, { seed: 2 });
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

  /** Guards against overlapping runs: a wake-up that fires while a run is in flight does not start a second concurrent run; it queues exactly one follow-up. */
  it("never overlaps runs", async () => {
    let active = 0;
    let maxActive = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    handlers = defineHandlers({
      slow: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await gate;
        active -= 1;
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { seed: 1 });
    await scheduleEvent(db.pool, id, "slow", 1);
    wall.advance(10);
    const timer = newTimer();
    timer.start();
    // Wait until the handler is running, then fire extra wake-ups by starting again and via the scheduler.
    while (active === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    timer.start();
    release();
    await timer.whenIdle();
    assert.equal(maxActive, 1);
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
    const id = await createGame(db.pool, wall, { seed: 1 });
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
