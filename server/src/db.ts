/** Postgres connection pool. All SQL access goes through a pool created here. */
import pg from "pg";

/** The limits that keep one stuck game from holding up the others (#387; docs/architecture.md A2). */
export interface PoolLimits {
  /** Longest wait for a lock, and for a free place in a game's queue (`game-gate.ts`). */
  lockWaitMs: number;
  /** Longest single database statement, its lock wait included. */
  statementMs: number;
  /** Longest pause between two statements of an open transaction. */
  idleInTransactionMs: number;
  /** Connections one game's transactions may use at once; below the pool size. */
  connectionsPerGame: number;
}

export const POOL_SIZE = 10;

export const DEFAULT_LIMITS: Readonly<PoolLimits> = {
  lockWaitMs: 5_000,
  statementMs: 10_000,
  idleInTransactionMs: 10_000,
  connectionsPerGame: 3,
};

const limitsOfPools = new WeakMap<pg.Pool, Readonly<PoolLimits>>();

/** The limits the pool was created with; the defaults for a pool made elsewhere. */
export function limitsOf(pool: pg.Pool): Readonly<PoolLimits> {
  return limitsOfPools.get(pool) ?? DEFAULT_LIMITS;
}

/** Why a connection in use was cut, keyed by client. */
const cutConnections = new WeakMap<object, Error>();

/** The error that cut this connection while it was in use, or null. The statement that fails after it does not say. */
export function connectionErrorOf(client: pg.PoolClient): Error | null {
  return cutConnections.get(client) ?? null;
}

/**
 * Creates the pool. Every connection starts with the time limits. An idle-client error is logged instead of crashing
 * the process, and so is one on a client in use: its next statement fails.
 */
export function createPool(
  databaseUrl: string,
  onError: (error: Error) => void,
  limits: Readonly<PoolLimits> = DEFAULT_LIMITS,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    max: POOL_SIZE,
    lock_timeout: limits.lockWaitMs,
    statement_timeout: limits.statementMs,
    idle_in_transaction_session_timeout: limits.idleInTransactionMs,
  });
  pool.on("error", onError);
  // The pool only listens while a client is idle; without this, a connection the database cuts in use stops the process.
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      if (!cutConnections.has(client)) {
        cutConnections.set(client, error);
      }
    });
  });
  limitsOfPools.set(pool, limits);
  return pool;
}
