/**
 * Sends the pushes a settle queued. The settle only writes a `push_outbox` row (inside its own transaction, so it
 * commits or rolls back with the delivery). After the commit the settle calls `notify()`, which returns at once;
 * the sending then runs on its own connection with no game lock held, so a slow or failing push service can never
 * delay, fail or roll back a settle. Rows are claimed one at a time and a row is deleted when it is claimed, so a
 * delivery is pushed at most once and a database error or crash while sending loses only that one row; the rows
 * behind it stay queued. After a database error the dispatcher retries on a timer (1 s, doubling, capped at 60 s,
 * forever until a pass finishes with no database error), so the queue drains without waiting for the next `notify()`
 * or a restart (#137). Push is best effort: a failed send to the push service is logged (never with the token) and
 * not retried.
 */
import type pg from "pg";
import { messageReceivedPush } from "./notification.ts";
import type { PushSender } from "./sender.ts";

export interface PushLog {
  warn: (fields: Record<string, unknown>, message: string) => void;
}

/** A pending retry; `cancel()` makes sure it never runs. */
export interface ScheduledRetry {
  cancel(): void;
}

/** Runs a callback once after a delay. Tests pass a manual one so they never wait on real time. */
export interface RetryScheduler {
  schedule(run: () => void, delayMs: number): ScheduledRetry;
}

/** Real timers. The timer is unref'd so a waiting retry never keeps the process alive. */
export const systemRetryScheduler: RetryScheduler = {
  schedule(run: () => void, delayMs: number): ScheduledRetry {
    const timer = setTimeout(run, delayMs);
    timer.unref();
    return {
      cancel: (): void => {
        clearTimeout(timer);
      },
    };
  },
};

export interface PushDispatcherOptions {
  /** Delay before the first retry after a database error. Each further failure doubles it. Default 1 s. */
  retryFirstMs?: number;
  /** The longest delay between retries; retries go on at this delay until a pass succeeds. Default 60 s. */
  retryCapMs?: number;
  scheduler?: RetryScheduler;
}

export const RETRY_FIRST_MS = 1_000;
export const RETRY_CAP_MS = 60_000;
/** The longest delay `setTimeout` honours; a larger one fires at once. */
export const MAX_TIMER_MS = 2_147_483_647;

/** Throws when a retry delay is not a whole number of milliseconds a timer can wait. */
function checkDelay(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw new RangeError(`${name} must be an integer from 1 to ${MAX_TIMER_MS.toString()} ms`);
  }
  return value;
}

export class PushDispatcher {
  private readonly pool: pg.Pool;
  private readonly sender: PushSender;
  private readonly log: PushLog;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private readonly retryFirstMs: number;
  private readonly retryCapMs: number;
  private readonly scheduler: RetryScheduler;
  /** Database failures since the last pass that finished cleanly; sets the next retry delay. */
  private failures = 0;
  private retry: ScheduledRetry | null = null;

  constructor(pool: pg.Pool, sender: PushSender, log: PushLog, options: PushDispatcherOptions = {}) {
    this.pool = pool;
    this.sender = sender;
    this.log = log;
    this.retryFirstMs = checkDelay("retryFirstMs", options.retryFirstMs ?? RETRY_FIRST_MS);
    this.retryCapMs = checkDelay("retryCapMs", options.retryCapMs ?? RETRY_CAP_MS);
    if (this.retryFirstMs > this.retryCapMs) {
      throw new RangeError("retryFirstMs must not be larger than retryCapMs");
    }
    this.scheduler = options.scheduler ?? systemRetryScheduler;
  }

  /** Called after a settle commits. Never throws and never waits for the push service. A waiting retry is cancelled: the drain runs now instead. */
  notify(): void {
    this.cancelRetry();
    this.start();
  }

  private start(): void {
    if (this.stopped) {
      return;
    }
    if (this.running !== null) {
      this.again = true;
      return;
    }
    // A drain starting now supersedes any waiting retry.
    this.cancelRetry();
    this.running = this.drainLoop().finally(() => {
      this.running = null;
      // A notify that landed after the loop's last check (it may also have cancelled the retry just scheduled) is not lost.
      if (this.shouldRunAgain()) {
        this.start();
      }
    });
  }

  private cancelRetry(): void {
    this.retry?.cancel();
    this.retry = null;
  }

  /** Resolves when nothing is being sent. A waiting retry timer does not count, so this never waits for one. Used by shutdown and tests. */
  async idle(): Promise<void> {
    while (this.running !== null) {
      await this.running;
    }
  }

  /** Stops accepting work, cancels a waiting retry and waits for the one row being sent (at most one 5 s send timeout). Rows still queued are sent at the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelRetry();
    await this.idle();
  }

  private async drainLoop(): Promise<void> {
    let failed: boolean;
    do {
      this.again = false;
      failed = false;
      let err = "";
      try {
        while (!this.stopped && (await this.flushOne())) {
          // Keep going until the outbox is empty.
        }
      } catch (error) {
        failed = true;
        this.failures += 1;
        err = error instanceof Error ? error.message : "unknown";
      }
      if (!failed) {
        if (!this.stopped) {
          this.failures = 0;
        }
      } else if (this.shouldRunAgain() || this.stopped) {
        // The pass re-runs at once (a notify came in) or the dispatcher is stopping: no retry delay to report.
        this.log.warn({ err, attempt: this.failures }, "push dispatch failed");
      } else {
        this.log.warn({ err, attempt: this.failures, retryInMs: this.retryDelayMs() }, "push dispatch failed");
      }
    } while (this.shouldRunAgain());
    if (failed && !this.stopped) {
      this.scheduleRetry();
    }
  }

  /** The delay after the current run of failures: first, doubling, capped. */
  private retryDelayMs(): number {
    const doublings = Math.min(this.failures - 1, 30);
    return Math.min(this.retryCapMs, this.retryFirstMs * 2 ** doublings);
  }

  private scheduleRetry(): void {
    this.cancelRetry();
    this.retry = this.scheduler.schedule(() => {
      this.retry = null;
      this.start();
    }, this.retryDelayMs());
  }

  /** True when `notify()` was called during the last pass. A method, so the check is not narrowed away. */
  private shouldRunAgain(): boolean {
    return this.again && !this.stopped;
  }

  /** Claims the oldest queued delivery (deleting it) and sends it. Returns false when there was none. */
  private async flushOne(): Promise<boolean> {
    const claimed = await this.pool.query<{ game_id: string; recipient_seat: number }>(
      `DELETE FROM push_outbox WHERE message_id IN (
         SELECT message_id FROM push_outbox ORDER BY created_at, message_id LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING game_id, recipient_seat`,
    );
    const row = claimed.rows[0];
    if (row === undefined) {
      return false;
    }
    await this.sendOne(row.game_id, row.recipient_seat);
    return true;
  }

  private async sendOne(gameId: string, seat: number): Promise<void> {
    // Only the recipient seat's own account's devices: the sender's devices are never looked at.
    const tokens = await this.pool.query<{ token: string }>(
      `SELECT t.token FROM seats s JOIN device_tokens t ON t.account_id = s.account_id
       WHERE s.game_id = $1 AND s.index = $2 ORDER BY t.created_at, t.token`,
      [gameId, seat],
    );
    const notification = messageReceivedPush(gameId);
    await Promise.all(
      tokens.rows.map(async ({ token }) => {
        try {
          await this.sender.send(token, notification);
        } catch (error) {
          this.log.warn({ err: error instanceof Error ? error.message : "unknown" }, "push send failed");
        }
      }),
    );
  }
}
