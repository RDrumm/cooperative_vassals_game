/** The app factory. It builds and returns the Fastify instance but never listens, so tests use `app.inject()`. */
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import type { Writable } from "node:stream";
import type { Config } from "./config.ts";
import { registerAccountRoutes } from "./account-routes.ts";
import { authenticated } from "./auth.ts";
import { AppError, installErrorHandling } from "./errors.ts";
import { buildLoggerOptions, clientIpOf } from "./logging.ts";
import { registerGameRoutes } from "./game-routes.ts";
import { registerClaimRoutes } from "./claim-routes.ts";
import { registerQaRoutes } from "./qa-routes.ts";
import { registerDeviceRoutes } from "./push/device-routes.ts";
import type { PushDispatcher } from "./push/dispatcher.ts";
import { worldHandlers } from "./world/handlers.ts";
import { systemWallClock } from "./world/clock.ts";
import type { WorldDeps } from "./world/settle.ts";
import type { WallClock } from "./world/clock.ts";

export interface Dependencies {
  config: Config;
  pool: pg.Pool;
  /** Where log lines go; defaults to stdout. Tests pass a stream to inspect the output. */
  logStream?: Writable;
  /** The wall clock the world runs on; defaults to the system clock. Tests pass a fake one. */
  wall?: WallClock;
  /** Sends the pushes settles queue. Omitted in tests that do not care; settles then only fill the outbox. */
  push?: PushDispatcher;
}

export interface HealthBody {
  status: "ok" | "degraded";
  version: string;
  database: { reachable: boolean; migrationsApplied: number | null };
}

const UNDEFINED_TABLE = "42P01";

export async function buildApp(deps: Dependencies): Promise<FastifyInstance> {
  const { config, pool } = deps;
  const app = Fastify({
    logger: buildLoggerOptions({ clientIpHeader: config.clientIpHeader, stream: deps.logStream }),
  });

  if (config.rateLimitEnabled) {
    await app.register(rateLimit, {
      global: true,
      max: config.rateLimitMax,
      timeWindow: "1 minute",
      keyGenerator: (request) => clientIpOf(request, config.clientIpHeader),
      errorResponseBuilder: () => new AppError(429, "rate_limited", "Too many requests. Try again shortly."),
    });
  }
  installErrorHandling(app, config.rateLimitEnabled);

  app.get("/health", { config: { rateLimit: false } }, async (request, reply): Promise<HealthBody> => {
    let reachable = false;
    let migrationsApplied: number | null = null;
    try {
      await pool.query("SELECT 1");
      reachable = true;
      try {
        const result = await pool.query<{ count: string }>("SELECT count(*) AS count FROM schema_migrations");
        migrationsApplied = Number(result.rows[0]?.count ?? 0);
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === UNDEFINED_TABLE) {
          migrationsApplied = 0;
        } else {
          throw error;
        }
      }
    } catch (error) {
      request.log.error({ err: error }, "health check failed");
      migrationsApplied = null;
    }
    const ok = reachable && migrationsApplied !== null;
    if (!ok) {
      void reply.code(503);
    }
    return {
      status: ok ? "ok" : "degraded",
      version: config.buildVersion,
      database: { reachable: ok, migrationsApplied },
    };
  });

  registerAccountRoutes(app, config, pool);
  // Routes that need a signed-in account go inside this scope; later tasks add theirs here.
  const world: WorldDeps = {
    pool,
    wall: deps.wall ?? systemWallClock,
    handlers: worldHandlers,
    inviteKey: config.inviteCodeKey,
    ...(deps.push === undefined ? {} : { onSettled: (): void => { deps.push?.notify(); } }),
  };
  registerQaRoutes(app, config, world);
  await app.register(
    authenticated({ config, pool }, (scope) => {
      registerGameRoutes(scope, world);
      registerDeviceRoutes(scope, pool);
      registerClaimRoutes(scope, world, config);
    }),
  );

  return app;
}
