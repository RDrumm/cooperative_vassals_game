/**
 * Sends the pushes a settle queued. The settle only writes a `push_outbox` row (inside its own transaction, so it
 * commits or rolls back with the delivery). After the commit the settle calls `notify()`, which returns at once;
 * the sending then runs on its own connection with no game lock held, so a slow or failing push service can never
 * delay, fail or roll back a settle. Rows are claimed one at a time and a row is deleted when it is claimed, so a
 * delivery is pushed at most once and a database error or crash while sending loses only that one row; the rows
 * behind it stay queued for the next `notify()` or start. Push is best effort: a failed send is logged (never with
 * the token) and not retried.
 */
import type pg from "pg";
import { messageReceivedPush } from "./notification.ts";
import type { PushSender } from "./sender.ts";

export interface PushLog {
  warn: (fields: Record<string, unknown>, message: string) => void;
}

export class PushDispatcher {
  private readonly pool: pg.Pool;
  private readonly sender: PushSender;
  private readonly log: PushLog;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(pool: pg.Pool, sender: PushSender, log: PushLog) {
    this.pool = pool;
    this.sender = sender;
    this.log = log;
  }

  /** Called after a settle commits. Never throws and never waits for the push service. */
  notify(): void {
    if (this.stopped) {
      return;
    }
    if (this.running !== null) {
      this.again = true;
      return;
    }
    this.running = this.drainLoop().finally(() => {
      this.running = null;
    });
  }

  /** Resolves when nothing is being sent. Used by shutdown and tests. */
  async idle(): Promise<void> {
    while (this.running !== null) {
      await this.running;
    }
  }

  /** Stops accepting work and waits for the one row being sent (at most one 5 s send timeout). Rows still queued are sent at the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.idle();
  }

  private async drainLoop(): Promise<void> {
    do {
      this.again = false;
      try {
        while (!this.stopped && (await this.flushOne())) {
          // Keep going until the outbox is empty.
        }
      } catch (error) {
        this.log.warn({ err: error instanceof Error ? error.message : "unknown" }, "push dispatch failed");
      }
    } while (this.shouldRunAgain());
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
