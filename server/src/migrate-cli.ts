/** `npm run migrate`: applies pending migrations and exits. */
import { parseConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { MIGRATIONS_DIR, runMigrations } from "./migrate.ts";
import { nameUnnamedTowns } from "./world/town-name-store.ts";

const config = parseConfig(process.env);
const pool = createPool(config.databaseUrl, (error) => {
  console.error("database pool error:", error.message);
});
try {
  const applied = await runMigrations(pool, MIGRATIONS_DIR);
  await nameUnnamedTowns(pool);
  console.log(applied.length === 0 ? "No migrations to apply." : `Applied: ${applied.join(", ")}`);
} finally {
  await pool.end();
}
