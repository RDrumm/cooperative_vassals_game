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

/**
 * For work at startup that must wait as long as it takes (migrations, the downtime catch-up). It lasts for the
 * connection's life, so close the connection afterwards instead of returning it to the pool.
 */
export const NO_TIME_LIMITS_SQL =
  "SET statement_timeout = 0; SET lock_timeout = 0; SET idle_in_transaction_session_timeout = 0";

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
 * Creates the pool. Every connection starts with the time limits. A connection's error is handed to `onError` instead
 * of crashing the process, idle or in use; one in use also keeps it for `connectionErrorOf`, as its next statement
 * fails without saying why.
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
  const inUse = new WeakSet<object>();
  pool.on("acquire", (client) => {
    inUse.add(client);
  });
  pool.on("release", (_error, client) => {
    inUse.delete(client);
  });
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      // An idle one is the pool's own to report. One cut connection raises more than one error: the first says why.
      if (inUse.has(client) && !cutConnections.has(client)) {
        cutConnections.set(client, error);
        onError(error);
      }
    });
  });
  limitsOfPools.set(pool, limits);
  return pool;
}
