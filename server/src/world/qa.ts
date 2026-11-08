/**
 * QA actions on sandbox games (architecture 10.2). Each one goes through the normal simulation: a settle, a clock
 * change or a queued event, all recorded in `event_log` with actor `qa`. Nothing here edits tables directly, and
 * every action first refuses a game that is not a running sandbox game.
 */
import { randomInt } from "node:crypto";
import type pg from "pg";
import { AppError } from "../errors.ts";
import { QA_DELIVER_NOW } from "./bearers.ts";
import { createGame, loadGame, loadSeats, scheduleEvent } from "./game.ts";
import type { GameStatus } from "./game.ts";
import { SEAT_HOLDS } from "./map.ts";
import { logQaAction, runCommand, runQaAction, settle } from "./settle.ts";
import type { EventHandlers, SettleResult, WorldDeps } from "./settle.ts";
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

/** The handler for the creation event, which only records that a QA call made the game; merged into the server's table. */
export const qaHandlers: EventHandlers = {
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

function gameNotFound(): AppError {
  return new AppError(404, "game_not_found", "That game does not exist.");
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

export async function qaAdvance(deps: WorldDeps, gameId: string, durationMs: number): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.advanceBy(durationMs);
    },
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
    await logQaAction(client, gameId, { kind: "qa_set_refresh", payload: { refreshIntervalMs } }, now, { gameNow: now });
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
  const view = await loadView(deps, gameId, seat);
  if (view === null) {
    throw gameNotFound();
  }
  return view;
}
