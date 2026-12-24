/** Plain SQL migrations: numbered .sql files, each applied once in its own transaction. */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** Arbitrary constant so concurrent runners (two instances starting together) take turns. */
const MIGRATION_LOCK_KEY = 7_424_001;

/** Lists migration file names in order, rejecting stray files and duplicate numbers. */
export async function listMigrationFiles(dir: string): Promise<string[]> {
  const names = (await readdir(dir)).filter((name) => name !== "README.md").sort();
  const seen = new Set<string>();
  for (const name of names) {
    const match = FILE_PATTERN.exec(name);
    if (match === null) {
      throw new Error(`Migration file "${name}" must be named NNNN_description.sql (lower case, digits, underscores)`);
    }
    const number = match[1] ?? "";
    if (seen.has(number)) {
      throw new Error(`Two migration files share the number ${number}`);
    }
    seen.add(number);
  }
  return names;
}

/** Applies every migration in `dir` that has not been recorded yet. Returns the names applied this run. */
export async function runMigrations(pool: pg.Pool, dir: string): Promise<string[]> {
  const files = await listMigrationFiles(dir);
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    // A migration, or the wait for another runner's, may rightly take longer than a request's limits (#387).
    await client.query("SET statement_timeout = 0; SET lock_timeout = 0; SET idle_in_transaction_session_timeout = 0");
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await client.query("COMMIT");

    for (const name of files) {
      const sql = await readFile(join(dir, name), "utf8");
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
        const done = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name]);
        if (done.rowCount === 0) {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
          applied.push(name);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed and was rolled back`, { cause: error });
      }
    }
  } finally {
    // Closed, not pooled: it has no time limits.
    client.release(true);
  }
  return applied;
}
