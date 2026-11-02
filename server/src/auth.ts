/** Bearer-token authentication and per-account rate limits for every authenticated route. */
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import type pg from "pg";
import { findAccountByToken, TOKEN_PATTERN } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import type { Config } from "./config.ts";
import { AppError } from "./errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the authentication hook; undefined on routes outside the authenticated scope. */
    account: Account | undefined;
  }
}

const BEARER = /^Bearer ([^\s]+)$/;

/** Missing, malformed and unknown tokens all produce this one response, so a caller learns nothing from the difference. */
function unauthorized(): AppError {
  return new AppError(401, "unauthorized", "Authentication is required.");
}

function tokenFrom(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  const match = header === undefined ? null : BEARER.exec(header);
  const token = match?.[1];
  return token !== undefined && TOKEN_PATTERN.test(token) ? token : null;
}

export interface AuthDependencies {
  config: Config;
  pool: pg.Pool;
}

/** Whether the method only reads; reads and writes have separate per-account budgets. */
function isRead(request: FastifyRequest): boolean {
  return request.method === "GET" || request.method === "HEAD";
}

/**
 * A plugin whose routes require a valid bearer token and share per-account read and write limits. Routes
 * registered inside `routes` can rely on `request.account`.
 */
export function authenticated(
  deps: AuthDependencies,
  routes: (scope: FastifyInstance) => void | Promise<void>,
): FastifyPluginAsync {
  return async (scope) => {
    const { config, pool } = deps;
    scope.decorateRequest("account", undefined);
    scope.addHook("preHandler", async (request, reply) => {
      const token = tokenFrom(request);
      const account = token === null ? null : await findAccountByToken(pool, token);
      if (account === null) {
        void reply.header("www-authenticate", "Bearer");
        throw unauthorized();
      }
      request.account = account;
    });

    if (config.rateLimitEnabled) {
      // createRateLimit, not rateLimit(): the latter skips requests the global per-IP hook already counted.
      const accountKey = (request: FastifyRequest): string => request.account?.id ?? request.ip;
      const reads = scope.createRateLimit({
        max: config.accountReadRateLimit,
        timeWindow: "1 minute",
        keyGenerator: (request) => `read:${accountKey(request)}`,
      });
      const writes = scope.createRateLimit({
        max: config.accountWriteRateLimit,
        timeWindow: "1 minute",
        keyGenerator: (request) => `write:${accountKey(request)}`,
      });
      scope.addHook("preHandler", async (request) => {
        const verdict = await (isRead(request) ? reads : writes)(request);
        // Counted requests come back with isAllowed false; only isExceeded means the budget is spent.
        if (!verdict.isAllowed && verdict.isExceeded) {
          throw new AppError(429, "rate_limited", "Too many requests. Try again shortly.");
        }
      });
    }

    await routes(scope);
  };
}
