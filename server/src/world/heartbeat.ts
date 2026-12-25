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
import { CLOCK_COLUMNS, toClockState } from "./game.ts";
import { NO_TIME_LIMITS_SQL, limitsOf } from "../db.ts";
import type { ClockDbRow } from "./game.ts";
import { lockGame, logAction } from "./settle.ts";

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const ALIVE_MARGIN_MS = 2 * HEARTBEAT_INTERVAL_MS;
/** How long past the database's statement limit a beat waits for a reply, so that the database normally cancels first. */
export const BEAT_REPLY_MARGIN_MS = 5_000;

/** `replyLimitMs` gives up on a reply in this process, which destroys the connection. */
async function writeAliveUntil(db: pg.Pool | pg.PoolClient, aliveUntil: number, replyLimitMs?: number): Promise<void> {
  // `query_timeout` is read per query by pg but missing from its type.
  const query: pg.QueryConfig & { query_timeout?: number | undefined } = {
    text: "INSERT INTO server_heartbeat (alive_until) VALUES ($1) ON CONFLICT (id) DO UPDATE SET alive_until = $1",
    values: [aliveUntil],
    query_timeout: replyLimitMs,
  };
  await db.query(query);
}

/** Says the server is running now. */
export async function beat(pool: pg.Pool, wall: WallClock): Promise<void> {
  await writeAliveUntil(pool, wall.nowMs() + ALIVE_MARGIN_MS, limitsOf(pool).statementMs + BEAT_REPLY_MARGIN_MS);
}

/**
 * Records that the server stopped before it served anything (a port already taken), so the time until a start that
 * works is downtime too.
 */
export async function markStopped(pool: pg.Pool, wall: WallClock): Promise<void> {
  await writeAliveUntil(pool, wall.nowMs());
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
  const loaded = await client.query<ClockDbRow & { status: string }>(
    `SELECT status, ${CLOCK_COLUMNS} FROM games WHERE id = $1`,
    [gameId],
  );
  const row = loaded.rows[0];
  if (row === undefined) {
    return false;
  }
  const clock = toClockState(row);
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
 * clock moved. It runs without the time limits (#387): a game locked from outside makes the start wait, as giving up
 * would take every game down. Also marks the server alive, with the margin, in the same transaction: the same downtime is never
 * skipped twice, and game time cannot go back even if the process dies before its first beat.
 */
export async function recoverDowntime(pool: pg.Pool, wall: WallClock): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query(NO_TIME_LIMITS_SQL);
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
    // Keep the original error if the connection is broken too.
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    // Closed, not pooled: it has no time limits.
    client.release(true);
  }
}

/**
 * Beats at once and then on an interval. A failed beat is reported and the next one tries again. Only one beat runs at
 * a time, so an older one can never finish after a newer one and replace its value (#425): a tick is skipped while one
 * is in progress, and a beat that hangs holds back later ones until it fails. One whose reply never arrives fails
 * `BEAT_REPLY_MARGIN_MS` after the database's statement limit.
 */
export class Heartbeat {
  private readonly pool: pg.Pool;
  private readonly wall: WallClock;
  private readonly onError: (error: unknown) => void;
  private readonly intervalMs: number;
  private handle: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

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

  /** Starts a beat unless one is in progress. Returns the beat in progress. */
  private tick(): Promise<void> {
    this.running ??= beat(this.pool, this.wall)
      .catch(this.onError)
      .finally(() => {
        this.running = null;
      });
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
