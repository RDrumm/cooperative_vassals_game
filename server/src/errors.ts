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

/**
 * Routes every thrown error and every unknown route through the one error shape. Call it after the rate limit
 * plugin is registered so unknown routes are rate limited too.
 */
export function installErrorHandling(app: FastifyInstance, rateLimited: boolean): void {
  app.setErrorHandler((error, request, reply) => {
    const status = statusOf(error);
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
