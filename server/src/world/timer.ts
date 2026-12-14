/**
 * The settle timer (architecture A2): wakes for the next due event of running games so things happen while nobody is
 * online. Correctness never depends on it; every read and write path settles first. Wall time and the scheduler are
 * injected so tests use a fake clock and never sleep.
 */
import { GameClock } from "./clock.ts";
import { CLOCK_COLUMNS, toClockState } from "./game.ts";
import type { ClockDbRow } from "./game.ts";
import { settle } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";

/** The part of setTimeout/clearTimeout the timer uses. */
export interface Scheduler {
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export const systemScheduler: Scheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

export interface TimerOptions {
  /** Longest sleep, so events added by other writers (or a hand edit) are noticed. Default 30 s. */
  maxSleepMs?: number;
  /** First retry delay after a failed run; doubles per consecutive failure up to `maxBackoffMs`. Default 1 s. */
  initialBackoffMs?: number;
  /** Default 60 s. */
  maxBackoffMs?: number;
  scheduler?: Scheduler;
  onError?: (error: unknown, gameId: string | null) => void;
}

export class SettleTimer {
  private readonly deps: WorldDeps;
  private readonly scheduler: Scheduler;
  private readonly maxSleepMs: number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly onError: (error: unknown, gameId: string | null) => void;
  private handle: unknown = null;
  private inFlight: Promise<void> | null = null;
  private rerun = false;
  private stopped = true;
  /** Consecutive failed runs of the query that lists games (not of a single game). */
  private queryFailures = 0;
  /** Per-game back-off, so one game that keeps failing never delays the others. */
  private readonly retries = new Map<string, { failures: number; retryAtMs: number }>();

  constructor(deps: WorldDeps, options: TimerOptions = {}) {
    this.deps = deps;
    this.scheduler = options.scheduler ?? systemScheduler;
    this.maxSleepMs = options.maxSleepMs ?? 30_000;
    this.initialBackoffMs = options.initialBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.onError =
      options.onError ??
      ((error): void => {
        console.error("settle timer:", error);
      });
  }

  /** Begins timing. Safe to call once; the first run happens immediately. */
  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.trigger();
  }

  /** Stops scheduling and waits for a run in flight to finish. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clear();
    if (this.inFlight !== null) {
      await this.inFlight;
    }
  }

  /** Resolves when no run is in flight (for tests). */
  async whenIdle(): Promise<void> {
    while (this.inFlight !== null) {
      await this.inFlight;
    }
  }

  /** Delay the next wake-up would use right now, or null when no wake-up is scheduled (for tests). */
  get scheduledFor(): number | null {
    return this.handle === null ? null : this.armedDelay;
  }

  private armedDelay = 0;

  private clear(): void {
    if (this.handle !== null) {
      this.scheduler.clearTimeout(this.handle);
      this.handle = null;
    }
  }

  private arm(delayMs: number): void {
    this.clear();
    if (this.stopped) {
      return;
    }
    this.armedDelay = delayMs;
    this.handle = this.scheduler.setTimeout(() => {
      this.handle = null;
      this.trigger();
    }, delayMs);
  }

  /** Starts a run unless one is in flight, in which case one more run follows it (never two at once). */
  private trigger(): void {
    if (this.stopped) {
      return;
    }
    if (this.inFlight !== null) {
      this.rerun = true;
      return;
    }
    this.inFlight = this.runOnce().finally(() => {
      this.inFlight = null;
      if (this.rerun && !this.stopped) {
        this.rerun = false;
        this.trigger();
      }
    });
  }

  private backoffMs(failures: number): number {
    return Math.min(this.maxBackoffMs, this.initialBackoffMs * 2 ** (failures - 1));
  }

  private async runOnce(): Promise<void> {
    let nextDelay = this.maxSleepMs;
    let queryFailed = false;
    try {
      // Clock columns only: a ruleset this server cannot read must throw inside that game's `settle` below, not here.
      const games = await this.deps.pool.query<ClockDbRow & { id: string; next_due: string | null }>(
        `SELECT id, ${CLOCK_COLUMNS}, (SELECT min(due_at) FROM events WHERE game_id = games.id) AS next_due
         FROM games WHERE status = 'running' AND NOT clock_paused`,
      );
      const wallNow = this.deps.wall.nowMs();
      const listed = new Set<string>();
      for (const row of games.rows) {
        listed.add(row.id);
        if (row.next_due === null) {
          this.retries.delete(row.id);
          continue;
        }
        const retry = this.retries.get(row.id);
        if (retry !== undefined && retry.retryAtMs > wallNow) {
          nextDelay = Math.min(nextDelay, retry.retryAtMs - wallNow);
          continue;
        }
        const clockState = toClockState(row);
        const wakeAt = new GameClock(clockState, this.deps.wall).wallTimeAt(Number(row.next_due));
        if (wakeAt === null) {
          continue;
        }
        if (wakeAt > wallNow) {
          nextDelay = Math.min(nextDelay, wakeAt - wallNow);
          continue;
        }
        try {
          await settle(this.deps, row.id);
          this.retries.delete(row.id);
          // The settle may have queued follow-up events in the future; wake for the earliest of them.
          const remaining = await this.deps.pool.query<{ next_due: string | null }>(
            "SELECT min(due_at) AS next_due FROM events WHERE game_id = $1",
            [row.id],
          );
          const following = remaining.rows[0]?.next_due ?? null;
          if (following !== null) {
            const followAt = new GameClock(clockState, this.deps.wall).wallTimeAt(Number(following));
            if (followAt !== null) {
              nextDelay = Math.min(nextDelay, Math.max(0, followAt - this.deps.wall.nowMs()));
            }
          }
        } catch (error) {
          const failures = (retry?.failures ?? 0) + 1;
          const delay = this.backoffMs(failures);
          this.retries.set(row.id, { failures, retryAtMs: this.deps.wall.nowMs() + delay });
          nextDelay = Math.min(nextDelay, delay);
          this.onError(error, row.id);
        }
      }
      for (const id of this.retries.keys()) {
        if (!listed.has(id)) {
          this.retries.delete(id);
        }
      }
    } catch (error) {
      queryFailed = true;
      this.onError(error, null);
    }
    if (queryFailed) {
      this.queryFailures += 1;
      nextDelay = this.backoffMs(this.queryFailures);
    } else {
      this.queryFailures = 0;
    }
    this.arm(Math.max(0, nextDelay));
  }
}
