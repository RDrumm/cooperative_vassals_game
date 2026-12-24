/** The single error shape, `{ error: { code, message } }`, used for every failure including framework errors. */
import type { FastifyInstance } from "fastify";

export interface ErrorBody {
  error: { code: string; message: string };
}

/** An error a handler throws on purpose; its code and message are safe to show to clients. */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** Which limit of #387 was reached. */
export type TimeLimit = "game_queue" | "connection" | "lock" | "statement" | "idle_in_transaction";

/** The one error for a time limit reached: nothing was changed and the request may be repeated. */
export class GameBusyError extends AppError {
  readonly limit: TimeLimit;
  /** For the log only; never sent to the client. */
  readonly gameId: string | null;

  constructor(limit: TimeLimit, gameId: string | null, cause?: unknown) {
    super(503, "game_busy", "The game is busy. Try again.");
    this.name = "GameBusyError";
    this.limit = limit;
    this.gameId = gameId;
    this.cause = cause;
  }
}

/** The Postgres error codes of the time limits `createPool` sets. */
const LIMIT_CODES: Readonly<Record<string, TimeLimit>> = {
  "55P03": "lock",
  "57014": "statement",
  "25P03": "idle_in_transaction",
};

/**
 * What `pg-pool` says, with no code, when every connection stayed in use for the whole connection timeout. A database
 * that does not answer a new connection says something else and stays a server error.
 */
const POOL_FULL = "timeout exceeded when trying to connect";

/** The limit a database or pool error reports, or null when it is some other failure. */
export function timeLimitOf(error: unknown): TimeLimit | null {
  if (error instanceof Error && error.message === POOL_FULL) {
    return "connection";
  }
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return LIMIT_CODES[error.code] ?? null;
  }
  return null;
}

/** One response for an unknown game and for a game the caller holds no seat in, so existence is not revealed. */
export function gameNotFound(): AppError {
  return new AppError(404, "game_not_found", "That game does not exist.");
}

const CLIENT_ERRORS: Readonly<Record<number, { code: string; message: string }>> = {
  400: { code: "bad_request", message: "The request is invalid." },
  401: { code: "unauthorized", message: "Authentication is required." },
  403: { code: "forbidden", message: "You may not do that." },
  404: { code: "not_found", message: "Not found." },
  405: { code: "method_not_allowed", message: "That method is not allowed here." },
  408: { code: "request_timeout", message: "The request took too long." },
  413: { code: "payload_too_large", message: "The request body is too large." },
  415: { code: "unsupported_media_type", message: "That content type is not supported." },
  429: { code: "rate_limited", message: "Too many requests. Try again shortly." },
};

const INTERNAL = { code: "internal_error", message: "Something went wrong on the server." };

export function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } };
}

function statusOf(error: unknown): number {
  if (typeof error === "object" && error !== null && "statusCode" in error) {
    const status = error.statusCode;
    if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) {
      return status;
    }
  }
  return 500;
}

/** The game a route names in its path, if it names one. */
function gameIdOf(params: unknown): string | null {
  return typeof params === "object" && params !== null && "id" in params && typeof params.id === "string"
    ? params.id
    : null;
}

/**
 * Routes every thrown error and every unknown route through the one error shape. Call it after the rate limit
 * plugin is registered so unknown routes are rate limited too.
 */
export function installErrorHandling(app: FastifyInstance, rateLimited: boolean): void {
  app.setErrorHandler((error, request, reply) => {
    const status = statusOf(error);
    // A limit reached outside a game's transaction (a plain query) arrives as the database's own error.
    const limit = timeLimitOf(error);
    const busy = error instanceof GameBusyError ? error : limit === null ? null : new GameBusyError(limit, null, error);
    if (busy !== null) {
      const gameId = busy.gameId ?? gameIdOf(request.params);
      request.log.warn({ gameId, limit: busy.limit, err: busy.cause }, "time limit reached");
      return reply.code(busy.statusCode).send(errorBody(busy.code, busy.message));
    }
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send(errorBody(error.code, error.message));
    }
    if (status < 500) {
      const mapped = CLIENT_ERRORS[status] ?? CLIENT_ERRORS[400] ?? INTERNAL;
      request.log.info({ err: error }, "request rejected");
      return reply.code(status).send(errorBody(mapped.code, mapped.message));
    }
    request.log.error({ err: error }, "unhandled error");
    return reply.code(500).send(errorBody(INTERNAL.code, INTERNAL.message));
  });

  const notFoundOptions = rateLimited ? { preHandler: app.rateLimit() } : {};
  app.setNotFoundHandler(notFoundOptions, (_request, reply) => {
    const notFound = CLIENT_ERRORS[404] ?? INTERNAL;
    return reply.code(404).send(errorBody(notFound.code, notFound.message));
  });
}
