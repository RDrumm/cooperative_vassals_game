/** Creating games and reading their rows. Every read of the ruleset comes from the game's own stored snapshot. */
import type pg from "pg";
import { startInactivityTimer } from "./inactivity.ts";
import { createInvite } from "./invites.ts";
import { isUint32 } from "./rng.ts";
import { SEAT_HOLDS, holdForSeat } from "./map.ts";
import { parseRuleset, resolveRuleset } from "./ruleset.ts";
import type { Ruleset } from "./ruleset.ts";
import type { ClockState, WallClock } from "./clock.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type EventActor = "system" | "qa";

export type GameStatus = "running" | "finished";

export interface GameRow {
  id: string;
  status: GameStatus;
  seed: number;
  rngState: number;
  revision: number;
  sandbox: boolean;
  createdAt: Date;
  /** QA override of the client's view refresh interval, in milliseconds; null when unset. */
  refreshIntervalMs: number | null;
  config: Ruleset;
  clock: ClockState;
}

export interface SeatRow {
  index: number;
  accountId: string | null;
  holdSpace: string;
}

export interface CreateGameOptions {
  /** Unsigned 32-bit integer. */
  seed: number;
  /** Number of seats, 1 to 3 on the fixed map. Defaults to 3. */
  seats?: number;
  sandbox?: boolean;
  /** Account for each seat, in seat order; shorter than the seat count leaves the rest empty. */
  accountIds?: readonly string[];
  /** Runs inside the creation transaction once the game and seats exist; throwing rolls the game back. */
  afterCreate?: (client: pg.PoolClient, gameId: string) => Promise<void>;
  /** Overrides applied on top of the default ruleset; the result is validated. */
  ruleset?: Partial<Ruleset>;
}

interface GameDbRow extends ClockDbRow {
  id: string;
  status: GameStatus;
  seed: string;
  rng_state: string;
  revision: string;
  sandbox: boolean;
  created_at: Date;
  refresh_interval_ms: number | null;
  config: unknown;
}

/** The columns named by `CLOCK_COLUMNS`. */
export interface ClockDbRow {
  clock_base_game_ms: string;
  clock_base_wall_ms: string;
  clock_speed: number;
  clock_paused: boolean;
}

/** Enough to build a game's clock without reading its ruleset. */
export const CLOCK_COLUMNS = `clock_base_game_ms,
  round(extract(epoch FROM clock_base_wall_at) * 1000)::bigint AS clock_base_wall_ms,
  clock_speed, clock_paused`;

export const GAME_COLUMNS = `id, status, seed, rng_state, revision, sandbox, created_at, refresh_interval_ms, config,
  ${CLOCK_COLUMNS}`;

export function toClockState(row: ClockDbRow): ClockState {
  return {
    baseGameMs: Number(row.clock_base_game_ms),
    baseWallMs: Number(row.clock_base_wall_ms),
    speed: row.clock_speed,
    paused: row.clock_paused,
  };
}

/** Converts a row to a GameRow. The stored config is validated again, so a bad hand edit fails loudly. */
export function toGameRow(row: GameDbRow): GameRow {
  return {
    id: row.id,
    status: row.status,
    seed: Number(row.seed),
    rngState: Number(row.rng_state),
    revision: Number(row.revision),
    sandbox: row.sandbox,
    createdAt: row.created_at,
    refreshIntervalMs: row.refresh_interval_ms,
    config: parseRuleset(row.config),
    clock: toClockState(row),
  };
}

/** Creates a game with its seats. The ruleset is resolved and validated here, then stored; nothing reads defaults later. */
export async function createGame(pool: pg.Pool, wall: WallClock, options: CreateGameOptions): Promise<string> {
  if (!isUint32(options.seed)) {
    throw new RangeError("seed must be an unsigned 32-bit integer");
  }
  const seatCount = options.seats ?? SEAT_HOLDS.length;
  if (!Number.isInteger(seatCount) || seatCount < 1 || seatCount > SEAT_HOLDS.length) {
    throw new RangeError(`seats must be a whole number from 1 to ${String(SEAT_HOLDS.length)}`);
  }
  const config = resolveRuleset(options.ruleset);

  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const created = await client.query<{ id: string }>(
      `INSERT INTO games (seed, rng_state, sandbox, config, clock_base_wall_at)
       VALUES ($1, $1, $2, $3, to_timestamp($4::double precision / 1000))
       RETURNING id`,
      [options.seed, options.sandbox ?? false, JSON.stringify(config), wall.nowMs()],
    );
    const id = (created.rows[0] as { id: string }).id;
    for (let index = 0; index < seatCount; index += 1) {
      await client.query("INSERT INTO seats (game_id, index, account_id, hold_space) VALUES ($1, $2, $3, $4)", [
        id,
        index,
        options.accountIds?.[index] ?? null,
        holdForSeat(index),
      ]);
      if (options.accountIds?.[index] !== undefined) {
        await startInactivityTimer(client, config, id, index, 0);
      }
      for (let slot = 0; slot < config.bearers_per_seat; slot += 1) {
        await client.query("INSERT INTO bearers (game_id, seat, slot) VALUES ($1, $2, $3)", [id, index, slot]);
      }
    }
    // The host is seat 0 (designer, 2026-12-13); with no player there, the game has no host.
    if (options.accountIds?.[0] !== undefined) {
      await createInvite(client, id, 0);
    }
    await options.afterCreate?.(client, id);
    await client.query("COMMIT");
    return id;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is broken: keep the original error and do not return this client to the pool.
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

/** Reads a game row, or null if it does not exist. Pass the transaction's client inside a settle. */
export async function loadGame(db: pg.Pool | pg.PoolClient, id: string): Promise<GameRow | null> {
  const result = await db.query<GameDbRow>(`SELECT ${GAME_COLUMNS} FROM games WHERE id = $1`, [id]);
  const row = result.rows[0];
  return row === undefined ? null : toGameRow(row);
}

export async function loadSeats(db: pg.Pool | pg.PoolClient, id: string): Promise<SeatRow[]> {
  const result = await db.query<{ index: number; account_id: string | null; hold_space: string }>(
    "SELECT index, account_id, hold_space FROM seats WHERE game_id = $1 ORDER BY index",
    [id],
  );
  return result.rows.map((row) => ({ index: row.index, accountId: row.account_id, holdSpace: row.hold_space }));
}

/** Queues an event. Used by rules (through the event context) and by tests and QA tools to seed the queue. */
export async function scheduleEvent(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  kind: string,
  dueAt: number,
  payload: Json = {},
  actor: EventActor = "system",
): Promise<void> {
  if (!Number.isSafeInteger(dueAt) || dueAt < 0) {
    throw new RangeError("dueAt must be a non-negative whole number of game milliseconds");
  }
  await db.query("INSERT INTO events (game_id, due_at, kind, payload, actor) VALUES ($1, $2, $3, $4, $5)", [
    gameId,
    dueAt,
    kind,
    JSON.stringify(payload),
    actor,
  ]);
}
