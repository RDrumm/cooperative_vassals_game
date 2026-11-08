/** Entry point: validates config, migrates, listens, and shuts down cleanly on SIGTERM. */
import { buildApp } from "./app.ts";
import { ConfigError, parseConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { MIGRATIONS_DIR, runMigrations } from "./migrate.ts";
import { createShutdown } from "./shutdown.ts";
import { bearerHandlers } from "./world/bearers.ts";
import { qaHandlers } from "./world/qa.ts";
import { systemWallClock } from "./world/clock.ts";
import { SettleTimer } from "./world/timer.ts";

/** Things that run on a timer; each must stop before the pool closes. */
const timers: { stop: () => Promise<void> | void }[] = [];

try {
  const config = parseConfig(process.env);
  const pool = createPool(config.databaseUrl, (error) => {
    console.error("database pool error:", error.message);
  });
  await runMigrations(pool, MIGRATIONS_DIR);
  const app = await buildApp({ config, pool });

  const settleTimer = new SettleTimer({ pool, wall: systemWallClock, handlers: { ...bearerHandlers, ...qaHandlers } });
  timers.push(settleTimer);

  const shutdown = createShutdown({
    stopTimers: async () => {
      for (const timer of timers) {
        await timer.stop();
      }
    },
    closeServer: () => app.close(),
    closePool: () => pool.end(),
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, "shutting down");
      shutdown().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error("shutdown failed:", error);
          process.exit(1);
        },
      );
    });
  }

  await app.listen({ port: config.port, host: config.host });
  if (config.listensOnNetwork) {
    app.log.warn({ host: config.host }, "listening on the network: other machines can connect (plain HTTP)");
  }
  settleTimer.start();
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}
