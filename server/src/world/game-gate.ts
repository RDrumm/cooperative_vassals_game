/**
 * Every transaction on one game goes through here (#387): at most `connectionsPerGame` of them hold a connection at
 * once, the rest wait in line without one, and a time limit reached becomes a `GameBusyError` that names the game.
 */
import type pg from "pg";
import { connectionErrorOf, limitsOf } from "../db.ts";
import { GameBusyError, timeLimitOf } from "../errors.ts";

interface Line {
  active: number;
  waiting: (() => void)[];
}

export class GameGate {
  private readonly lines = new Map<string, Line>();
  private readonly places: number;
  private readonly waitMs: number;

  constructor(places: number, waitMs: number) {
    this.places = places;
    this.waitMs = waitMs;
  }

  /** Takes one of the game's places, waiting in line for up to `waitMs`. Returns the function that gives it back. */
  async enter(gameId: string): Promise<() => void> {
    const key = gameId.toLowerCase();
    const line = this.lines.get(key) ?? { active: 0, waiting: [] };
    this.lines.set(key, line);
    if (line.active < this.places) {
      line.active += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const turn = (): void => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          line.waiting.splice(line.waiting.indexOf(turn), 1);
          reject(new GameBusyError("game_queue", gameId));
        }, this.waitMs);
        line.waiting.push(turn);
      });
    }
    return () => {
      // The place passes straight to the next in line, so a newcomer cannot slip in ahead.
      const next = line.waiting.shift();
      if (next !== undefined) {
        next();
        return;
      }
      line.active -= 1;
      if (line.active === 0) {
        this.lines.delete(key);
      }
    };
  }
}

const gates = new WeakMap<pg.Pool, GameGate>();

/** One gate per pool, so the requests and the settle timer of a server share it. */
function gateOf(pool: pg.Pool): GameGate {
  let gate = gates.get(pool);
  if (gate === undefined) {
    const limits = limitsOf(pool);
    gate = new GameGate(limits.connectionsPerGame, limits.lockWaitMs);
    gates.set(pool, gate);
  }
  return gate;
}

/**
 * Runs `body` in one transaction of the game, started with `begin`. It commits when `body` returns and rolls back when
 * it throws. The connection goes back to the pool usable, or not at all.
 */
export async function gameTransaction<T>(
  pool: pg.Pool,
  gameId: string,
  begin: string,
  body: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const leave = await gateOf(pool).enter(gameId);
  try {
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      const limit = timeLimitOf(error);
      throw limit === null ? error : new GameBusyError(limit, gameId, error);
    }
    let discard = false;
    try {
      await client.query(begin);
      const value = await body(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The connection is broken: keep the original error and do not return this client to the pool.
        discard = true;
      }
      // The database cutting an idle transaction is reported on the connection, not on the statement that then fails.
      const limit = timeLimitOf(error) ?? timeLimitOf(connectionErrorOf(client));
      throw limit === null ? error : new GameBusyError(limit, gameId, error);
    } finally {
      client.release(discard);
    }
  } finally {
    leave();
  }
}
