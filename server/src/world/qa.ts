/**
 * QA actions on sandbox games (architecture 10.2). Each one goes through the normal simulation: a settle, a clock
 * change or a queued event, all recorded in `event_log` with actor `qa`. Nothing here edits tables directly, and
 * every action first refuses a game that is not a running sandbox game.
 */
import { randomInt, randomUUID } from "node:crypto";
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { QA_DELIVER_NOW } from "./bearers.ts";
import { createEnemy, removeEnemy } from "./enemies.ts";
import { createGame, loadGame, loadSeats, scheduleEvent } from "./game.ts";
import type { GameStatus, Json } from "./game.ts";
import { recordAllOpened } from "./inactivity.ts";
import { NO_PLAYER } from "./seat-access.ts";
import { FULL_INTEL, setIntel } from "./intel.ts";
import { SEAT_HOLDS } from "./map.ts";
import type { SpaceId } from "./map.ts";
import { orderAtOnce } from "./orders.ts";
import { logAction, runCommand, runQaAction, settle } from "./settle.ts";
import type { EventContext, EventHandlers, SettleResult, WorldDeps } from "./settle.ts";
import { createUnit, isSpace, removeUnit, requireSeat } from "./units.ts";
import type { Moment, UnitKind } from "./units.ts";
import { loadView } from "./view.ts";
import type { SeatView } from "./view.ts";

export const QA_SEATS = SEAT_HOLDS.length;
/** The longest single `advance`, so one call cannot hold a game's lock for long. */
export const MAX_ADVANCE_MS = 30 * 24 * 60 * 60 * 1000;
/** Most games `list` returns. */
export const LIST_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The QA refresh interval range, in seconds. */
export const MIN_REFRESH_SEC = 0.5;
export const MAX_REFRESH_SEC = 60;

export const QA_EVENT_CREATE_GAME = "qa_create_game";

export const QA_EVENT_SPAWN_UNIT = "qa_spawn_unit";
export const QA_EVENT_REMOVE_UNIT = "qa_remove_unit";
export const QA_EVENT_ORDER = "qa_order";
export const QA_EVENT_SET_INTEL = "qa_set_intel";

/**
 * The kind a QA spawn takes besides the unit kinds: a stationary enemy marker (Q5 in #196).
 *
 * Remove when: Milestone 6 adds real enemies.
 */
export const ENEMY_KIND = "enemy";
export type SpawnKind = UnitKind | typeof ENEMY_KIND;

/** What to spawn: a unit belongs to a seat, an enemy marker to none (decided 2026-11-29, #200). */
export type QaSpawn =
  | { kind: UnitKind; seat: number; space: string }
  | { kind: typeof ENEMY_KIND; space: string };

type SpawnPayload = QaSpawn & { unitId: string };

function momentOf({ gameId, config, now, schedule }: EventContext): Moment {
  return { gameId, config, now, schedule };
}

const unitNotFound = (): AppError => new AppError(404, "unit_not_found", "That unit is not in this game.");

async function onSpawnUnit(context: EventContext): Promise<Json> {
  const payload = context.event.payload as unknown as SpawnPayload;
  const { unitId } = payload;
  if (payload.kind === ENEMY_KIND) {
    await createEnemy(context.client, context.gameId, payload.space as SpaceId, unitId);
  } else {
    const { seat, kind, space } = payload;
    await createUnit(context.client, momentOf(context), { id: unitId, seat, kind, space: space as SpaceId });
  }
  return { unitId, kind: payload.kind, space: payload.space };
}

/** Removes a unit or an enemy marker, whichever has the id. */
async function onRemoveUnit(context: EventContext): Promise<Json> {
  const { unitId } = context.event.payload as { unitId: string };
  if (await removeUnit(context.client, momentOf(context), unitId)) {
    return { unitId, removed: "unit" };
  }
  if (await removeEnemy(context.client, context.gameId, unitId)) {
    return { unitId, removed: ENEMY_KIND };
  }
  throw unitNotFound();
}

async function onOrder(context: EventContext): Promise<Json> {
  const order = context.event.payload as { orderId: string; unitId: string; destination: string };
  const { client, config, gameId, now, schedule } = context;
  const { seat, result } = await orderAtOnce(client, config, gameId, order, now, schedule);
  return { seat, orderId: order.orderId, result };
}

async function onSetIntel(context: EventContext): Promise<Json> {
  const { seat, space, percent } = context.event.payload as { seat: number; space: string; percent: number };
  await requireSeat(context.client, context.gameId, seat);
  if (!isSpace(space)) {
    throw new AppError(400, "unknown_space", "That space is not on the map.");
  }
  const level = (percent * FULL_INTEL) / 100;
  const { rising } = await setIntel({ client: context.client, ...momentOf(context) }, seat, space, level);
  return { seat, space, level, rising };
}

/**
 * The handlers for the QA events, merged into the server's table. Only the QA API queues these events, after checking
 * that the game is a sandbox game. A handler that refuses rolls the whole call back, so nothing is changed or logged.
 */
export const qaHandlers: EventHandlers = {
  [QA_EVENT_SPAWN_UNIT]: onSpawnUnit,
  [QA_EVENT_REMOVE_UNIT]: onRemoveUnit,
  [QA_EVENT_ORDER]: onOrder,
  [QA_EVENT_SET_INTEL]: onSetIntel,
  [QA_EVENT_CREATE_GAME]: (context) => {
    const accountIds = (context.event.payload as { accountIds: string[] }).accountIds;
    return { seats: (context.event.payload as { seats?: number }).seats ?? QA_SEATS, accountIds };
  },
};

export interface QaGameSummary {
  id: string;
  status: GameStatus;
  sandbox: true;
  createdAt: string;
  revision: number;
  seats: { index: number; accountId: string | null }[];
}

export interface QaClockResult {
  gameId: string;
  gameNow: number;
  processedEvents: number;
  revision: number;
}

/** A malformed id gets the same answer as an unknown one. */
export function parseGameId(raw: string): string {
  if (!UUID.test(raw)) {
    throw gameNotFound();
  }
  return raw.toLowerCase();
}

/**
 * Refuses anything but a running sandbox game: 404 for an unknown game, 403 for a real one, 409 for a finished one.
 * This check runs outside the game lock, which is harmless: `sandbox` cannot change once set (migration 0005), and
 * if the game finishes in between, `runWithValue` only mutates and logs while `game.status === "running"`, so the
 * action then does nothing.
 */
export async function requireSandbox(pool: pg.Pool, gameId: string): Promise<void> {
  const game = await loadGame(pool, gameId);
  if (game === null) {
    throw gameNotFound();
  }
  if (!game.sandbox) {
    throw new AppError(403, "not_sandbox", "QA commands work only on sandbox games.");
  }
  if (game.status !== "running") {
    throw new AppError(409, "game_finished", "The game is over.");
  }
}

function clockResult(gameId: string, result: SettleResult): QaClockResult {
  return { gameId, gameNow: result.gameNow, processedEvents: result.processed, revision: result.revision };
}

async function loadSummary(pool: pg.Pool, gameId: string): Promise<QaGameSummary | null> {
  const game = await loadGame(pool, gameId);
  if (game === null) {
    return null;
  }
  const seats = await loadSeats(pool, gameId);
  return {
    id: game.id,
    status: game.status,
    sandbox: true,
    createdAt: game.createdAt.toISOString(),
    revision: game.revision,
    seats: seats.map((seat) => ({ index: seat.index, accountId: seat.accountId })),
  };
}

/** Creates a sandbox game with `seats` seats (1 to `QA_SEATS`), account i filling seat i and the rest left unfilled, and logs the creation with actor `qa`. */
export async function createSandboxGame(
  deps: WorldDeps,
  accountIds: readonly string[],
  seats: number,
  seed: number | undefined,
): Promise<QaGameSummary> {
  const known = await deps.pool.query<{ id: string }>("SELECT id FROM accounts WHERE id = ANY($1::uuid[])", [
    [...accountIds],
  ]);
  if (known.rows.length !== accountIds.length) {
    throw new AppError(400, "unknown_account", "Every account id must belong to an existing account.");
  }
  const gameId = await createGame(deps.pool, deps.wall, {
    seed: seed ?? randomInt(0, 2 ** 32),
    seats,
    sandbox: true,
    accountIds,
    afterCreate: async (client, id) => {
      await scheduleEvent(client, id, QA_EVENT_CREATE_GAME, 0, { accountIds: [...accountIds], seats }, "qa");
    },
  });
  await settle(deps, gameId);
  const summary = await loadSummary(deps.pool, gameId);
  if (summary === null) {
    throw new Error("A sandbox game vanished right after it was created");
  }
  return summary;
}

/** Sandbox games only, newest first. Real games are not listed. */
export async function listSandboxGames(pool: pg.Pool): Promise<QaGameSummary[]> {
  const ids = await pool.query<{ id: string }>(
    "SELECT id FROM games WHERE sandbox ORDER BY created_at DESC, id LIMIT $1",
    [LIST_LIMIT],
  );
  const games: QaGameSummary[] = [];
  for (const row of ids.rows) {
    const summary = await loadSummary(pool, row.id);
    if (summary !== null) {
      games.push(summary);
    }
  }
  return games;
}

export async function qaPause(deps: WorldDeps, gameId: string): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.pause();
    },
    record: { kind: "qa_pause", payload: {} },
  });
  return clockResult(gameId, result);
}

export async function qaResume(deps: WorldDeps, gameId: string): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.resume();
    },
    record: { kind: "qa_resume", payload: {} },
  });
  return clockResult(gameId, result);
}

export async function qaSetSpeed(deps: WorldDeps, gameId: string, speed: number): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.setSpeed(speed);
    },
    record: { kind: "qa_set_speed", payload: { speed } },
  });
  return clockResult(gameId, result);
}

/**
 * Jumps game time. It counts as every seated account opening the game at the new time (decided 2026-12-12), so an
 * advance never kicks anyone for inactivity.
 */
export async function qaAdvance(deps: WorldDeps, gameId: string, durationMs: number): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.advanceBy(durationMs);
    },
    // Runs after the jump and before what became due is settled, so a due inactivity check sees the seat as open.
    enqueue: ({ client, now }) => recordAllOpened(client, gameId, now),
    record: { kind: "qa_advance", payload: { durationMs } },
  });
  return clockResult(gameId, result);
}

/** Queues a delivery event due now and settles it, so the arrival happens in this call. */
export async function qaDeliverNow(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  slot: number,
): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    enqueue: async ({ client, game, now }) => {
      await scheduleEvent(client, game.id, QA_DELIVER_NOW, now, { seat, slot }, "qa");
    },
  });
  return clockResult(gameId, result);
}

/**
 * Queues a QA event due now in a sandbox game and settles it, so it happens in this call. Refuses with 409 when the
 * game finished after the sandbox check, since nothing was queued then.
 */
async function runQaEvent(deps: WorldDeps, gameId: string, kind: string, payload: Json): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  let queued = false as boolean;
  const result = await runQaAction(deps, gameId, {
    enqueue: async ({ client, game, now }) => {
      await scheduleEvent(client, game.id, kind, now, payload, "qa");
      queued = true;
    },
  });
  if (!result.found) {
    throw gameNotFound();
  }
  if (!queued) {
    throw new AppError(409, "game_finished", "The game is over.");
  }
  return clockResult(gameId, result);
}

/** Creates a unit or an enemy marker in a space. The id is chosen here, so the event log holds everything. */
export async function qaSpawnUnit(
  deps: WorldDeps,
  gameId: string,
  spawn: QaSpawn,
): Promise<QaClockResult & { unitId: string }> {
  const unitId = randomUUID();
  const result = await runQaEvent(deps, gameId, QA_EVENT_SPAWN_UNIT, { ...spawn, unitId });
  return { ...result, unitId };
}

export async function qaRemoveUnit(
  deps: WorldDeps,
  gameId: string,
  unitId: string,
): Promise<QaClockResult & { unitId: string }> {
  if (!UUID.test(unitId)) {
    await requireSandbox(deps.pool, gameId);
    throw unitNotFound();
  }
  const id = unitId.toLowerCase();
  const result = await runQaEvent(deps, gameId, QA_EVENT_REMOVE_UNIT, { unitId: id });
  return { ...result, unitId: id };
}

/** Gives a unit an order with no bearer; it applies in this call. */
export async function qaOrder(
  deps: WorldDeps,
  gameId: string,
  unitId: string,
  destination: string,
): Promise<QaClockResult & { unitId: string; orderId: string }> {
  if (!UUID.test(unitId)) {
    await requireSandbox(deps.pool, gameId);
    throw unitNotFound();
  }
  const id = unitId.toLowerCase();
  const orderId = randomUUID();
  const result = await runQaEvent(deps, gameId, QA_EVENT_ORDER, { orderId, unitId: id, destination });
  return { ...result, unitId: id, orderId };
}

/** Sets a seat's intel on a space to a whole percentage, 100 being full. */
export function qaSetIntel(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  space: string,
  percent: number,
): Promise<QaClockResult> {
  return runQaEvent(deps, gameId, QA_EVENT_SET_INTEL, { seat, space, percent });
}

/**
 * Sets (or, with null, clears) the refresh interval clients should use for a sandbox game. It is a command, so it
 * runs under the game lock, bumps the revision (a client polling with `since` then sees the change) and is logged.
 */
export async function qaSetRefresh(
  deps: WorldDeps,
  gameId: string,
  seconds: number | null,
): Promise<{ gameId: string; refreshIntervalMs: number | null; revision: number }> {
  await requireSandbox(deps.pool, gameId);
  const refreshIntervalMs = seconds === null ? null : Math.round(seconds * 1000);
  const outcome = await runCommand(deps, gameId, async ({ client, game, now }) => {
    if (game.status !== "running") {
      // The game finished after the sandbox check; nothing was written, so do not report it as saved.
      throw new AppError(409, "game_finished", "The game is over.");
    }
    await client.query("UPDATE games SET refresh_interval_ms = $2 WHERE id = $1", [gameId, refreshIntervalMs]);
    const record = { kind: "qa_set_refresh", payload: { refreshIntervalMs } };
    await logAction(client, gameId, record, now, { gameNow: now }, "qa");
    return { value: { revision: game.revision + 1 }, changed: true };
  });
  if (outcome === null) {
    throw gameNotFound();
  }
  return { gameId, refreshIntervalMs, revision: outcome.revision };
}

/** The view one seat of a sandbox game would get (the same `loadView` a player's request uses). */
export async function qaViewAs(deps: WorldDeps, gameId: string, seat: number): Promise<SeatView> {
  await requireSandbox(deps.pool, gameId);
  const seats = await loadSeats(deps.pool, gameId);
  if (!seats.some((candidate) => candidate.index === seat)) {
    throw new AppError(404, "seat_not_found", "That seat is not in this game.");
  }
  const view = await loadView(deps, gameId, seat, NO_PLAYER);
  if (view === null) {
    throw gameNotFound();
  }
  return view;
}
