/** Graceful shutdown: stop timers, finish in-flight requests, then close the database pool, in that order. */

export interface ShutdownSteps {
  stopTimers: () => Promise<void> | void;
  closeServer: () => Promise<void>;
  closePool: () => Promise<void>;
}

/** Returns an idempotent shutdown function; a second call waits for the first run. */
export function createShutdown(steps: ShutdownSteps): () => Promise<void> {
  let running: Promise<void> | null = null;
  return () => {
    running ??= (async (): Promise<void> => {
      await steps.stopTimers();
      await steps.closeServer();
      await steps.closePool();
    })();
    return running;
  };
}
