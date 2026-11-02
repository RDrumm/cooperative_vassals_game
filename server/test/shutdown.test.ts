/** Covers graceful shutdown ordering: timers stop, then requests finish, then the pool closes. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createShutdown } from "../src/shutdown.ts";

describe("createShutdown", () => {
  /** Guards the SIGTERM order: each step must finish before the next starts, even when steps are slow. */
  it("runs stopTimers, closeServer, closePool in order, waiting for each", async () => {
    const events: string[] = [];
    const slow = (name: string) => async (): Promise<void> => {
      events.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push(`${name}:end`);
    };
    const shutdown = createShutdown({
      stopTimers: slow("timers"),
      closeServer: slow("server"),
      closePool: slow("pool"),
    });
    await shutdown();
    assert.deepEqual(events, [
      "timers:start",
      "timers:end",
      "server:start",
      "server:end",
      "pool:start",
      "pool:end",
    ]);
  });

  /** Guards idempotence: a second signal does not run the steps again and waits for the first run. */
  it("runs once when called twice", async () => {
    let pool = 0;
    const shutdown = createShutdown({
      stopTimers: () => undefined,
      closeServer: () => Promise.resolve(),
      closePool: () => {
        pool += 1;
        return Promise.resolve();
      },
    });
    await Promise.all([shutdown(), shutdown()]);
    await shutdown();
    assert.equal(pool, 1);
  });

  /** Guards that a failure while closing the server stops the sequence so the pool is not closed under live requests. */
  it("does not close the pool if closing the server fails", async () => {
    let poolClosed = false;
    const shutdown = createShutdown({
      stopTimers: () => undefined,
      closeServer: () => Promise.reject(new Error("close failed")),
      closePool: () => {
        poolClosed = true;
        return Promise.resolve();
      },
    });
    await assert.rejects(shutdown(), /close failed/);
    assert.equal(poolClosed, false);
  });
});
