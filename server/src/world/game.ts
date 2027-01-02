/** Creating games and reading their rows. Every read of the ruleset comes from the game's own stored snapshot. */
import type pg from "pg";
import { addBuilder } from "./builders.ts";
import { placeStartingFarm } from "./buildings.ts";
import { startHoldGold, stockHold } from "./goods.ts";
import { createTown } from "./town-store.ts";
import { saveTownNames } from "./town-name-store.ts";
import { startTowns } from "./towns.ts";
import { startRaiders } from "./enemies.ts";
import { startInactivityTimer } from "./inactivity.ts";
import { createInvite } from "./invites.ts";
import { isUint32 } from "./rng.ts";
import { RULES_KEY_BYTES, createRulesKey } from "./rules-rng.ts";
import { AppError } from "../errors.ts";
import { WorldMap, saveMap } from "./game-map.ts";
import type { StoredMap } from "./game-map.ts";
import { refreshIntel } from "./intel.ts";
import { generateMapOffThread } from "./map-thread.ts";
import {
  DEFAULT_PLAYER_COUNT,
  PLAYER_COUNTS_TEXT,
  isPlayerCount,
  parseStoredRuleset,
  resolveRuleset,
} from "./ruleset.ts";
import type { Ruleset } from "./ruleset.ts";
import { startUpkeep } from "./upkeep.ts";
import type { ClockState, WallClock } from "./clock.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type EventActor = "system" | "qa";

export type GameStatus = "running" | "finished";

export interface GameRow {
  id: string;
  status: GameStatus;
  seed: number;
  /** Draws the rules have made so far (`rules-rng.ts`). The key is deliberately not part of this row. */
  rngCounter: number;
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
  /** Number of seats: 4 or 8 (default 4), or with `map` 1 to the seats that map has (default all of them). */
  seats?: number;
  sandbox?: boolean;
  /** Account for each seat, in seat order; shorter than the seat count leaves the rest empty. */
  accountIds?: readonly string[];
  /** Runs inside the creation transaction once the game and seats exist; throwing rolls the game back. */
  afterCreate?: (client: pg.PoolClient, gameId: string) => Promise<void>;
  /**
   * For tests only: a hand-made map used instead of a generated one. No route passes it (designer, 2026-12-14: tests
   * may keep small maps as fixtures that no game can use).
   */
  map?: StoredMap;
  /**
   * For tests only: fixes what the rules draw. No route passes it (designer, 2026-12-25): every other game gets a
   * random key of its own, and `seed` fixes only the map.
   */
  rulesKey?: Buffer;
  /**
   * Whether raiders appear by themselves (#415); false only in a sandbox game, so a test can place its own. Real games
   * have no such switch. On a generated map the default is true. A hand-made map (tests only) has them only when asked,
   * so a test of another rule has nothing random in its queue.
   */
  randomRaiders?: boolean;
  /**
   * For tests only: whether a hand-made map (tests only) queues the upkeep (#509). Every game on a generated map
   * has it; on a hand-made one only a test that asks, so a test of another rule has no standing event in its queue.
   */
  upkeep?: boolean;
  /** For tests only, as `upkeep`: whether a hand-made map queues the gold of the holds' population (#502). */
  holdGold?: boolean;
  /** For tests only, as `upkeep`: whether a hand-made map queues the towns' moments and gold (#504). */
  townClock?: boolean;
  /** For tests only, as `upkeep`: whether a hand-made map gets the starting farms (#506). */
  startingFarm?: boolean;
  /** Overrides applied on top of the default ruleset for the game's size; the result is validated. */
  ruleset?: Partial<Ruleset>;
}

interface GameDbRow extends ClockDbRow {
  id: string;
  status: GameStatus;
  seed: string;
  rng_counter: string;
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

export const GAME_COLUMNS = `id, status, seed, rng_counter, revision, sandbox, created_at, refresh_interval_ms, config,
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
    rngCounter: Number(row.rng_counter),
    revision: Number(row.revision),
    sandbox: row.sandbox,
    createdAt: row.created_at,
    refreshIntervalMs: row.refresh_interval_ms,
    config: parseStoredRuleset(row.config),
    clock: toClockState(row),
  };
}

/** The map a new game gets. Settings the generator cannot build from are refused, before anything is stored. */
async function mapFor(seed: number, seats: number, config: Ruleset): Promise<StoredMap> {
  try {
    return await generateMapOffThread(seed, seats, config);
  } catch (error) {
    // The seed and the seat count are checked first, so what the generator still refuses is the map settings.
    if (error instanceof RangeError) {
      throw new AppError(400, "invalid_map_settings", `No map can be built with these settings: ${error.message}.`);
    }
    throw error;
  }
}

/**
 * Creates a game with its map, seats and starting units. The ruleset and the map are resolved
 * here, then stored; nothing reads defaults later.
 */
export async function createGame(pool: pg.Pool, wall: WallClock, options: CreateGameOptions): Promise<string> {
  if (!isUint32(options.seed)) {
    throw new RangeError("seed must be an unsigned 32-bit integer");
  }
  const rulesKey = options.rulesKey ?? createRulesKey();
  if (rulesKey.length !== RULES_KEY_BYTES) {
    throw new RangeError(`rulesKey must be ${String(RULES_KEY_BYTES)} bytes`);
  }
  if (options.randomRaiders === false && options.sandbox !== true) {
    throw new RangeError("only a sandbox game can be made without random raiders");
  }
  const fixture = options.map;
  const randomRaiders = options.randomRaiders ?? fixture === undefined;
  const seatCount = options.seats ?? fixture?.domains.length ?? DEFAULT_PLAYER_COUNT;
  if (fixture === undefined && !isPlayerCount(seatCount)) {
    throw new RangeError(`seats must be ${PLAYER_COUNTS_TEXT}`);
  }
  if (fixture !== undefined && (!Number.isInteger(seatCount) || seatCount < 1 || seatCount > fixture.domains.length)) {
    throw new RangeError(`seats must be a whole number from 1 to ${String(fixture.domains.length)}`);
  }
  // A hand-made map may have any number of seats; it has no use for the map settings.
  const config = resolveRuleset(options.ruleset, isPlayerCount(seatCount) ? seatCount : DEFAULT_PLAYER_COUNT);
  const stored = fixture ?? (await mapFor(options.seed, seatCount, config));

  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const created = await client.query<{ id: string }>(
      `INSERT INTO games (seed, sandbox, config, clock_base_wall_at)
       VALUES ($1, $2, $3, to_timestamp($4::double precision / 1000))
       RETURNING id`,
      [options.seed, options.sandbox ?? false, JSON.stringify(config), wall.nowMs()],
    );
    const id = (created.rows[0] as { id: string }).id;
    await client.query("INSERT INTO game_rng_keys (game_id, rng_key) VALUES ($1, $2)", [id, rulesKey]);
    await saveMap(client, id, stored);
    await saveTownNames(client, id, stored);
    const map = new WorldMap(stored);
    for (let index = 0; index < seatCount; index += 1) {
      await client.query("INSERT INTO seats (game_id, index, account_id, hold_space) VALUES ($1, $2, $3, $4)", [
        id,
        index,
        options.accountIds?.[index] ?? null,
        map.holdForSeat(index),
      ]);
      // Empty seats too, like the starting units.
      await stockHold(client, config, id, map.holdForSeat(index));
      if (options.accountIds?.[index] !== undefined) {
        await startInactivityTimer(client, config, id, index, 0);
      }
      for (let slot = 0; slot < config.bearers_per_seat; slot += 1) {
        await client.query("INSERT INTO bearers (game_id, seat, slot) VALUES ($1, $2, $3)", [id, index, slot]);
      }
      // One Builder for each town the seat owns (#530).
      for (const town of map.places.towns) {
        if (town.seat === index) {
          await addBuilder(client, id, index);
        }
      }
    }
    // Every seat's starting towns, empty seats too.
    for (const { seat, space } of map.places.towns) {
      if (seat !== null && seat < seatCount) {
        await createTown(client, config, id, seat, space);
      }
    }
    const schedule = (kind: string, dueAt: number, payload: Json): Promise<void> =>
      scheduleEvent(client, id, kind, dueAt, payload);
    // And a farm next to a starting town, empty seats too (#506).
    if (options.startingFarm ?? fixture === undefined) {
      for (let index = 0; index < seatCount; index += 1) {
        await placeStartingFarm(client, config, map, id, index, schedule);
      }
    }
    // Every seat starts with its domain's units, empty seats too (designer, 2026-12-15).
    for (const domain of stored.domains.slice(0, seatCount)) {
      for (const unit of domain.units) {
        await client.query("INSERT INTO units (game_id, seat, kind, space) VALUES ($1, $2, $3, $4)", [
          id,
          domain.seat,
          unit.kind,
          unit.space,
        ]);
      }
    }
    await refreshIntel({ client, gameId: id, config, map, now: 0, schedule });
    if (randomRaiders) {
      await startRaiders(client, config, id);
    }
    if (options.upkeep ?? fixture === undefined) {
      await startUpkeep(client, config, id);
    }
    if (options.holdGold ?? fixture === undefined) {
      await startHoldGold(client, config, id);
    }
    if (options.townClock ?? fixture === undefined) {
      await startTowns(client, config, id);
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
