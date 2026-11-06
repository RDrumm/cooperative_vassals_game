/**
 * The QA API (architecture 10.2): `/qa/*`, registered only when QA is enabled with a token of at least 16
 * characters. Callers authenticate with `X-QA-Token`; a missing and a wrong token get the identical response.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./config.ts";
import { MIN_QA_TOKEN_LENGTH } from "./config.ts";
import { AppError } from "./errors.ts";
import { clientIpOf } from "./logging.ts";
import { MAX_SPEED } from "./world/clock.ts";
import {
  MAX_ADVANCE_MS,
  QA_SEATS,
  createSandboxGame,
  listSandboxGames,
  parseGameId,
  qaAdvance,
  qaDeliverNow,
  qaPause,
  qaResume,
  qaSetSpeed,
  qaViewAs,
} from "./world/qa.ts";
import type { WorldDeps } from "./world/settle.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the QA routes should exist for this configuration. */
export function qaRoutesEnabled(config: Config): boolean {
  return config.qaEnabled && config.qaToken !== null && config.qaToken.length >= MIN_QA_TOKEN_LENGTH;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares fixed-length digests in constant time, so neither the content nor the length of the token leaks. */
export function tokensMatch(expected: string, supplied: string | undefined): boolean {
  const same = timingSafeEqual(digest(expected), digest(supplied ?? ""));
  return same && supplied !== undefined;
}

function badRequest(message: string): AppError {
  return new AppError(400, "bad_request", message);
}

function bodyObject(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

function wholeNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw badRequest(`${name} must be a whole number from ${String(min)} to ${String(max)}.`);
  }
  return value;
}

function paramNumber(raw: string, name: string, max: number): number {
  if (!/^\d{1,5}$/.test(raw)) {
    throw badRequest(`${name} must be a whole number.`);
  }
  return wholeNumber(Number(raw), name, 0, max);
}

/** Registers the QA routes in their own scope, so the token check covers every one of them. Does nothing when QA is off. */
export function registerQaRoutes(app: FastifyInstance, config: Config, world: WorldDeps): void {
  const expected = config.qaToken;
  if (!qaRoutesEnabled(config) || expected === null) {
    return;
  }
  void app.register((scope, _options, done) => {
    if (config.rateLimitEnabled) {
      // Before the token check, so wrong guesses are counted too.
      const limit = scope.createRateLimit({
        max: config.qaRateLimit,
        timeWindow: "1 minute",
        keyGenerator: (request) => `qa:${clientIpOf(request, config.clientIpHeader)}`,
      });
      scope.addHook("onRequest", async (request) => {
        const verdict = await limit(request);
        if (!verdict.isAllowed && verdict.isExceeded) {
          throw new AppError(429, "rate_limited", "Too many requests. Try again shortly.");
        }
      });
    }
    scope.addHook("onRequest", async (request, reply) => {
      void reply.header("cache-control", "no-store");
      const header = request.headers["x-qa-token"];
      if (!tokensMatch(expected, typeof header === "string" ? header : undefined)) {
        throw new AppError(401, "unauthorized", "Authentication is required.");
      }
    });

    scope.post("/qa/games", async (request, reply) => {
      const body = bodyObject(request);
      const accountIds: unknown = body["accountIds"];
      if (
        !Array.isArray(accountIds) ||
        accountIds.length !== QA_SEATS ||
        !accountIds.every((id): id is string => typeof id === "string" && UUID.test(id))
      ) {
        throw badRequest(`accountIds must be a list of ${String(QA_SEATS)} account ids.`);
      }
      const normalized = accountIds.map((id) => id.toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        throw badRequest("An account may hold only one seat in a game.");
      }
      const seed = body["seed"] === undefined ? undefined : wholeNumber(body["seed"], "seed", 0, 2 ** 32 - 1);
      const game = await createSandboxGame(world, normalized, seed);
      void reply.code(201);
      return game;
    });

    scope.get("/qa/games", async () => ({ games: await listSandboxGames(world.pool) }));

    scope.post<{ Params: { id: string } }>("/qa/games/:id/pause", (request) =>
      qaPause(world, parseGameId(request.params.id)),
    );
    scope.post<{ Params: { id: string } }>("/qa/games/:id/resume", (request) =>
      qaResume(world, parseGameId(request.params.id)),
    );
    scope.post<{ Params: { id: string } }>("/qa/games/:id/speed", (request) => {
      const speed = bodyObject(request)["speed"];
      if (typeof speed !== "number" || !Number.isFinite(speed) || speed <= 0 || speed > MAX_SPEED) {
        throw badRequest(`speed must be greater than 0 and at most ${String(MAX_SPEED)}.`);
      }
      return qaSetSpeed(world, parseGameId(request.params.id), speed);
    });
    scope.post<{ Params: { id: string } }>("/qa/games/:id/advance", (request) => {
      const durationMs = wholeNumber(bodyObject(request)["durationMs"], "durationMs", 1, MAX_ADVANCE_MS);
      return qaAdvance(world, parseGameId(request.params.id), durationMs);
    });
    scope.post<{ Params: { id: string } }>("/qa/games/:id/deliver", (request) => {
      const body = bodyObject(request);
      const seat = wholeNumber(body["seat"], "seat", 0, 32_766);
      const slot = wholeNumber(body["slot"], "slot", 0, 32_766);
      return qaDeliverNow(world, parseGameId(request.params.id), seat, slot);
    });
    scope.get<{ Params: { id: string; seat: string } }>("/qa/games/:id/view/:seat", (request) =>
      qaViewAs(world, parseGameId(request.params.id), paramNumber(request.params.seat, "seat", 32_766)),
    );
    done();
  });
}
