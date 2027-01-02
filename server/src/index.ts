/** Entry point: validates config, migrates, listens, and shuts down cleanly on SIGTERM. */
import { buildApp } from "./app.ts";
import { ConfigError, parseConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { MIGRATIONS_DIR, runMigrations } from "./migrate.ts";
import { PushDispatcher } from "./push/dispatcher.ts";
import { FirebasePushSender, NullPushSender } from "./push/sender.ts";
import { startListening } from "./listen.ts";
import { createShutdown } from "./shutdown.ts";
import { worldHandlers } from "./world/handlers.ts";
import { Heartbeat, markStopped, recoverDowntime } from "./world/heartbeat.ts";
import { nameUnnamedTowns } from "./world/town-name-store.ts";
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
  await nameUnnamedTowns(pool);
  // Before anything can settle: the time the server was down is not game time.
  const resumedGames = await recoverDowntime(pool, systemWallClock);
  const sender =
    config.fcmServiceAccountFile === null ? new NullPushSender() : await FirebasePushSender.fromFile(config.fcmServiceAccountFile);
  const push = new PushDispatcher(pool, sender, {
    warn: (fields, message): void => {
      app.log.warn(fields, message);
    },
  });
  const app = await buildApp({ config, pool, push });
  if (config.fcmServiceAccountFile === null) {
    app.log.warn("FCM_SERVICE_ACCOUNT_FILE is not set: push notifications are not sent");
  }
  if (config.inviteCodeKey === null) {
    app.log.warn("INVITE_CODE_KEY is not set: hosts get no invite code and seats cannot be claimed");
  }

  const settleTimer = new SettleTimer({
    pool,
    wall: systemWallClock,
    handlers: worldHandlers,
    onSettled: (): void => {
      push.notify();
    },
  }, {
    onError: (error, gameId): void => {
      app.log.warn({ err: error, gameId }, "settle timer failed");
    },
  });
  const heartbeat = new Heartbeat(pool, systemWallClock, (error) => {
    app.log.warn({ err: error }, "server heartbeat failed");
  });
  if (resumedGames > 0) {
    app.log.info({ games: resumedGames }, "game clocks moved past the server downtime");
  }
  timers.push(settleTimer, push, heartbeat);
  // Sends anything a crash left in the outbox.
  push.notify();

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

  try {
    await startListening(app, config);
  } catch (error) {
    // Nothing was served. A failure to record that must not hide why the start failed.
    await markStopped(pool, systemWallClock).catch(() => undefined);
    throw error;
  }
  await heartbeat.start();
  settleTimer.start();
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}
