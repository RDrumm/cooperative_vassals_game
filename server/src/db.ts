/** Postgres connection pool. All SQL access goes through a pool created here. */
import pg from "pg";

/** Creates the pool. An idle-client error is logged instead of crashing the process. */
export function createPool(databaseUrl: string, onError: (error: Error) => void): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    max: 10,
  });
  pool.on("error", onError);
  return pool;
}
