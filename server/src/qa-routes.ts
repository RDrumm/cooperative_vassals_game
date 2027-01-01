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
  MAX_REFRESH_SEC,
  MIN_REFRESH_SEC,
  QA_DEFAULT_SEATS,
  createSandboxGame,
  listSandboxGames,
  ENEMY_KIND,
  parseGameId,
  qaAdvance,
  qaDeliverNow,
  qaCamps,
  qaFrozenSeats,
  qaMakeCamp,
  qaKickSeat,
  qaOrder,
  qaPause,
  qaRaid,
  qaRuinCamp,
  qaRemoveUnit,
  qaResume,
  qaSetIntel,
  qaSetLastOpened,
  qaSetRefresh,
  qaSetSpeed,
  qaSendWagon,
  qaSetSupply,
  qaSpawnUnit,
  qaStockTown,
  qaViewAs,
} from "./world/qa.ts";
import type { QaSpawn } from "./world/qa.ts";
import { GOODS, isGood } from "./world/goods.ts";
import type { GoodAmount } from "./world/goods.ts";
import { PLAYER_COUNTS_TEXT, isPlayerCount } from "./world/ruleset.ts";
import { loadRevealView } from "./world/qa-reveal.ts";
import type { WorldDeps } from "./world/settle.ts";
import { UNIT_KINDS } from "./world/units.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const QA_RATE_WINDOW_MS = 60_000;

/** A small in-memory fixed-window counter per key. It does not depend on the rate limit plugin being registered. */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** Counts one request; false when the key has used up its budget for the current window. */
  hit(key: string, now = Date.now()): boolean {
    if (this.windows.size > 10_000) {
      for (const [name, window] of this.windows) {
        if (window.resetAt <= now) {
          this.windows.delete(name);
        }
      }
    }
    const current = this.windows.get(key);
    if (current === undefined || current.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    current.count += 1;
    return current.count <= this.max;
  }
}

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

function text(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw badRequest(`${name} must be a string.`);
  }
  return value;
}

/**
 * A spawn body: `kind` and `space`, plus `seat` for a unit. A raider (`enemy`) has no seat, so one is refused.
 */
function spawnOf(body: Record<string, unknown>): QaSpawn {
  const space = text(body["space"], "space");
  if (body["kind"] === ENEMY_KIND) {
    if (body["seat"] !== undefined) {
      throw badRequest("A raider belongs to no seat.");
    }
    return { kind: ENEMY_KIND, space };
  }
  const kind = UNIT_KINDS.find((candidate) => candidate === body["kind"]);
  if (kind === undefined) {
    throw badRequest(`kind must be one of ${[...UNIT_KINDS, ENEMY_KIND].join(", ")}.`);
  }
  return { kind, space, seat: wholeNumber(body["seat"], "seat", 0, 32_766) };
}

/** A Wagon's cargo: at least one good, each once, each from 1 to 1000000. */
function goodsOf(value: unknown, name: string): GoodAmount[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw badRequest(`${name} must be a list of at least one good and its amount.`);
  }
  const cargo: GoodAmount[] = [];
  for (const entry of value as unknown[]) {
    const { good, amount } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (!isGood(good)) {
      throw badRequest(`good must be one of ${GOODS.join(", ")}.`);
    }
    if (cargo.some((earlier) => earlier.good === good)) {
      throw badRequest(`${name} names ${good} twice.`);
    }
    cargo.push({ good, amount: wholeNumber(amount, "amount", 1, 1_000_000) });
  }
  return cargo;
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
    // Always on, even when the general limiter is off (RATE_LIMIT_ENABLED=false). It runs before the token check,
    // so wrong guesses count. Keyed by client IP; see clientIpOf for what that trusts.
    const limiter = new FixedWindowLimiter(config.qaRateLimit, QA_RATE_WINDOW_MS);
    scope.addHook("onRequest", (request, reply, hookDone) => {
      if (!limiter.hit(clientIpOf(request, config.clientIpHeader))) {
        void reply.header("cache-control", "no-store");
        hookDone(new AppError(429, "rate_limited", "Too many requests. Try again shortly."));
        return;
      }
      hookDone();
    });
    scope.addHook("onRequest", async (request, reply) => {
      void reply.header("cache-control", "no-store");
      const header = request.headers["x-qa-token"];
      if (!tokensMatch(expected, typeof header === "string" ? header : undefined)) {
        throw new AppError(401, "unauthorized", "Authentication is required.");
      }
    });

    scope.post("/qa/games", async (request, reply) => {
      const body = bodyObject(request);
      const seats = body["seats"] === undefined ? QA_DEFAULT_SEATS : body["seats"];
      if (!isPlayerCount(seats)) {
        throw badRequest(`seats must be ${PLAYER_COUNTS_TEXT}.`);
      }
      const accountIds: unknown = body["accountIds"];
      if (
        !Array.isArray(accountIds) ||
        accountIds.length < 1 ||
        accountIds.length > seats ||
        !accountIds.every((id): id is string => typeof id === "string" && UUID.test(id))
      ) {
        throw badRequest(`accountIds must be a list of 1 to ${String(seats)} account ids (at most one per seat).`);
      }
      const normalized = accountIds.map((id) => id.toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        throw badRequest("An account may hold only one seat in a game.");
      }
      const seed = body["seed"] === undefined ? undefined : wholeNumber(body["seed"], "seed", 0, 2 ** 32 - 1);
      const raiders = body["raiders"];
      if (raiders !== undefined && typeof raiders !== "boolean") {
        throw badRequest("raiders must be true or false.");
      }
      const game = await createSandboxGame(world, normalized, seats, seed, undefined, raiders);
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
    scope.post<{ Params: { id: string } }>("/qa/games/:id/refresh", (request) => {
      const seconds = bodyObject(request)["seconds"];
      if (
        seconds !== null &&
        (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < MIN_REFRESH_SEC || seconds > MAX_REFRESH_SEC)
      ) {
        throw badRequest(
          `seconds must be a number from ${String(MIN_REFRESH_SEC)} to ${String(MAX_REFRESH_SEC)}, or null for the default.`,
        );
      }
      return qaSetRefresh(world, parseGameId(request.params.id), seconds);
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
    scope.post<{ Params: { id: string } }>("/qa/games/:id/units", async (request, reply) => {
      const spawn = spawnOf(bodyObject(request));
      const spawned = await qaSpawnUnit(world, parseGameId(request.params.id), spawn);
      void reply.code(201);
      return spawned;
    });
    scope.post<{ Params: { id: string; unit: string } }>("/qa/games/:id/units/:unit/remove", (request) =>
      qaRemoveUnit(world, parseGameId(request.params.id), request.params.unit),
    );
    scope.post<{ Params: { id: string; unit: string } }>("/qa/games/:id/units/:unit/raid", (request) =>
      qaRaid(world, parseGameId(request.params.id), request.params.unit),
    );
    scope.post<{ Params: { id: string; unit: string } }>("/qa/games/:id/units/:unit/order", (request) => {
      const destination = text(bodyObject(request)["destination"], "destination");
      return qaOrder(world, parseGameId(request.params.id), request.params.unit, destination);
    });
    scope.get<{ Params: { id: string } }>("/qa/games/:id/camps", (request) =>
      qaCamps(world, parseGameId(request.params.id)),
    );
    scope.post<{ Params: { id: string } }>("/qa/games/:id/camps", async (request, reply) => {
      const body = bodyObject(request);
      const units = (name: string): number => (body[name] === undefined ? 0 : wholeNumber(body[name], name, 0, 1000));
      const camp = { space: text(body["space"], "space"), trolls: units("trolls"), warriors: units("warriors") };
      // The game's own limits are checked where the game is loaded; this only bounds what is queued.
      const made = await qaMakeCamp(world, parseGameId(request.params.id), camp);
      void reply.code(201);
      return made;
    });
    scope.post<{ Params: { id: string; camp: string } }>("/qa/games/:id/camps/:camp/ruin", (request) =>
      qaRuinCamp(world, parseGameId(request.params.id), request.params.camp),
    );
    scope.post<{ Params: { id: string } }>("/qa/games/:id/intel", (request) => {
      const body = bodyObject(request);
      const seat = wholeNumber(body["seat"], "seat", 0, 32_766);
      const space = text(body["space"], "space");
      const percent = wholeNumber(body["percent"], "percent", 0, 100);
      return qaSetIntel(world, parseGameId(request.params.id), seat, space, percent);
    });
    scope.post<{ Params: { id: string; seat: string } }>("/qa/games/:id/seats/:seat/supply", (request) => {
      const body = bodyObject(request);
      const good = body["good"];
      if (!isGood(good)) {
        throw badRequest(`good must be one of ${GOODS.join(", ")}.`);
      }
      // The game's cap is checked where the game is loaded; this only bounds what is queued.
      const amount = wholeNumber(body["amount"], "amount", 0, 1_000_000);
      const seat = paramNumber(request.params.seat, "seat", 32_766);
      return qaSetSupply(world, parseGameId(request.params.id), seat, good, amount);
    });
    scope.post<{ Params: { id: string; seat: string } }>("/qa/games/:id/seats/:seat/wagon", (request) => {
      const body = bodyObject(request);
      const from = text(body["from"], "from");
      const to = text(body["to"], "to");
      const cargo = goodsOf(body["cargo"], "cargo");
      const seat = paramNumber(request.params.seat, "seat", 32_766);
      return qaSendWagon(world, parseGameId(request.params.id), { seat, from, to, cargo });
    });
    scope.post<{ Params: { id: string; seat: string } }>("/qa/games/:id/seats/:seat/town", (request) => {
      const body = bodyObject(request);
      const space = text(body["space"], "space");
      const goods = goodsOf(body["goods"], "goods");
      const seat = paramNumber(request.params.seat, "seat", 32_766);
      return qaStockTown(world, parseGameId(request.params.id), seat, space, goods);
    });
    scope.post<{ Params: { id: string; seat: string } }>("/qa/games/:id/seats/:seat/kick", (request) =>
      qaKickSeat(world, parseGameId(request.params.id), paramNumber(request.params.seat, "seat", 32_766)),
    );
    scope.post<{ Params: { id: string; seat: string } }>("/qa/games/:id/seats/:seat/last-opened", (request) => {
      const idleMs = wholeNumber(bodyObject(request)["idleMs"], "idleMs", 0, Number.MAX_SAFE_INTEGER);
      const seat = paramNumber(request.params.seat, "seat", 32_766);
      return qaSetLastOpened(world, parseGameId(request.params.id), seat, idleMs);
    });
    scope.get<{ Params: { id: string } }>("/qa/games/:id/frozen-seats", (request) =>
      qaFrozenSeats(world, parseGameId(request.params.id)),
    );
    scope.get<{ Params: { id: string } }>("/qa/games/:id/reveal", (request) =>
      loadRevealView(world, parseGameId(request.params.id)),
    );
    done();
  });
}
