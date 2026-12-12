/**
 * Game time stands still while the server is down (design MH-24, decided 2026-12-12). The running server writes
 * "alive until" a little ahead of now; a start that finds that time in the past moves every running, unpaused game's
 * clock forward by the difference, before anything settles. So bearers, units, intel and the inactivity kick all carry
 * on where they stopped.
 *
 * The margin means game time never runs backwards past something a player already saw: at worst a game gains up to
 * `ALIVE_MARGIN_MS` of wall time across a restart. Only a stopped process counts as down: a sleeping host or a lost
 * database under a live process does not.
 */
import type pg from "pg";
import { GameClock } from "./clock.ts";
import type { WallClock } from "./clock.ts";
import { lockGame, logAction } from "./settle.ts";

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const ALIVE_MARGIN_MS = 2 * HEARTBEAT_INTERVAL_MS;

async function writeAliveUntil(db: pg.Pool | pg.PoolClient, aliveUntil: number): Promise<void> {
  await db.query(
    "INSERT INTO server_heartbeat (alive_until) VALUES ($1) ON CONFLICT (id) DO UPDATE SET alive_until = $1",
    [aliveUntil],
  );
}

/** Says the server is running now. */
export async function beat(pool: pg.Pool, wall: WallClock): Promise<void> {
  await writeAliveUntil(pool, wall.nowMs() + ALIVE_MARGIN_MS);
}

/**
 * Records that the server stopped before it served anything (a port already taken), so the time until a start that
 * works is downtime too.
 */
export async function markStopped(pool: pg.Pool, wall: WallClock): Promise<void> {
  await writeAliveUntil(pool, wall.nowMs());
}

interface ClockRow {
  status: string;
  clock_base_game_ms: string;
  clock_base_wall_ms: string;
  clock_speed: number;
  clock_paused: boolean;
}

/**
 * Moves one game's clock past the downtime. Returns whether it moved. It reads the clock alone, not the whole game: a
 * game whose stored ruleset this server cannot read must not stop the server from starting.
 */
async function skipDowntime(
  client: pg.PoolClient,
  gameId: string,
  aliveUntil: number,
  wall: WallClock,
): Promise<boolean> {
  await lockGame(client, gameId);
  const loaded = await client.query<ClockRow>(
    `SELECT status, clock_base_game_ms, round(extract(epoch FROM clock_base_wall_at) * 1000)::bigint AS clock_base_wall_ms,
       clock_speed, clock_paused
     FROM games WHERE id = $1`,
    [gameId],
  );
  const row = loaded.rows[0];
  if (row === undefined) {
    return false;
  }
  const clock = {
    baseGameMs: Number(row.clock_base_game_ms),
    baseWallMs: Number(row.clock_base_wall_ms),
    speed: row.clock_speed,
    paused: row.clock_paused,
  };
  // From the clock's own base when that is later: a game made or re-based since then only skips what came after.
  const downtimeMs = wall.nowMs() - Math.max(clock.baseWallMs, aliveUntil);
  if (row.status !== "running" || clock.paused || downtimeMs <= 0) {
    return false;
  }
  const state = { ...clock, baseWallMs: clock.baseWallMs + downtimeMs };
  // The revision moves so a client that polls with `since` picks up the new game time.
  await client.query(
    `UPDATE games SET revision = revision + 1, clock_base_wall_at = to_timestamp($2::double precision / 1000)
     WHERE id = $1`,
    [gameId, state.baseWallMs],
  );
  const gameNow = new GameClock(state, wall).now();
  await logAction(client, gameId, { kind: "server_downtime", payload: { downtimeMs } }, gameNow, { gameNow }, "system");
  return true;
}

/**
 * Call once at start, after the migrations and before the first settle or request. Returns how many games had their
 * clock moved. Also marks the server alive, with the margin, in the same transaction: the same downtime is never
 * skipped twice, and game time cannot go back even if the process dies before its first beat.
 */
export async function recoverDowntime(pool: pg.Pool, wall: WallClock): Promise<number> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const last = await client.query<{ alive_until: string }>("SELECT alive_until FROM server_heartbeat FOR UPDATE");
    let moved = 0;
    const aliveUntil = last.rows[0]?.alive_until;
    if (aliveUntil !== undefined) {
      const games = await client.query<{ id: string }>(
        "SELECT id FROM games WHERE status = 'running' AND NOT clock_paused ORDER BY id",
      );
      for (const { id } of games.rows) {
        if (await skipDowntime(client, id, Number(aliveUntil), wall)) {
          moved += 1;
        }
      }
    }
    await writeAliveUntil(client, wall.nowMs() + ALIVE_MARGIN_MS);
    await client.query("COMMIT");
    return moved;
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

/** Beats at once and then on an interval. A failed beat is reported and the next one tries again. */
export class Heartbeat {
  private readonly pool: pg.Pool;
  private readonly wall: WallClock;
  private readonly onError: (error: unknown) => void;
  private readonly intervalMs: number;
  private handle: NodeJS.Timeout | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(
    pool: pg.Pool,
    wall: WallClock,
    onError: (error: unknown) => void,
    intervalMs: number = HEARTBEAT_INTERVAL_MS,
  ) {
    this.pool = pool;
    this.wall = wall;
    this.onError = onError;
    this.intervalMs = intervalMs;
  }

  private tick(): Promise<void> {
    this.running = beat(this.pool, this.wall).catch(this.onError);
    return this.running;
  }

  async start(): Promise<void> {
    this.handle = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    await this.tick();
  }

  /** Stops beating and waits for a beat in progress, so the pool can close. */
  async stop(): Promise<void> {
    if (this.handle !== null) {
      clearInterval(this.handle);
      this.handle = null;
    }
    await this.running;
  }
}
