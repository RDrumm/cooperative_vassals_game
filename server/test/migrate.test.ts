/** Covers the SQL migration runner: apply once, record, roll back a failing file, and reject badly named files. */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { listMigrationFiles, runMigrations } from "../src/migrate.ts";
import { createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

describe("runMigrations", () => {
  let db: TestDatabase;
  let dir: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), "mig-"));
  });
  afterEach(async () => {
    await db.close();
  });

  async function tableExists(name: string): Promise<boolean> {
    const result = await db.pool.query("SELECT to_regclass($1) AS found", [name]);
    return (result.rows[0] as { found: string | null }).found !== null;
  }

  /** Guards that each file is applied once, in order, recorded in schema_migrations, and skipped on a re-run. */
  it("applies each migration once and records it", async () => {
    await writeFile(join(dir, "0001_first.sql"), "CREATE TABLE first (id int);");
    await writeFile(join(dir, "0002_second.sql"), "CREATE TABLE second (id int); INSERT INTO second VALUES (1);");

    assert.deepEqual(await runMigrations(db.pool, dir), ["0001_first.sql", "0002_second.sql"]);
    assert.deepEqual(await runMigrations(db.pool, dir), [], "second run applies nothing (and does not re-run SQL)");

    const recorded = await db.pool.query("SELECT name FROM schema_migrations ORDER BY name");
    assert.deepEqual(
      recorded.rows.map((row: { name: string }) => row.name),
      ["0001_first.sql", "0002_second.sql"],
    );
    const rows = await db.pool.query("SELECT count(*) AS n FROM second");
    assert.equal((rows.rows[0] as { n: string }).n, "1");
  });

  /** Guards that a new file added later is applied on the next run while earlier ones are left alone. */
  it("applies only new files on a later run", async () => {
    await writeFile(join(dir, "0001_first.sql"), "CREATE TABLE first (id int);");
    await runMigrations(db.pool, dir);
    await writeFile(join(dir, "0002_second.sql"), "CREATE TABLE second (id int);");
    assert.deepEqual(await runMigrations(db.pool, dir), ["0002_second.sql"]);
  });

  /** Guards that a file numbered below ones already applied, from a branch merged later, is still applied (#577). */
  it("applies a lower-numbered file added after a higher one ran", async () => {
    await writeFile(join(dir, "0002_second.sql"), "CREATE TABLE second (id int);");
    await runMigrations(db.pool, dir);
    await writeFile(join(dir, "0001_first.sql"), "CREATE TABLE first (id int);");
    assert.deepEqual(await runMigrations(db.pool, dir), ["0001_first.sql"]);
    assert.ok(await tableExists("first"));
  });

  /** Guards that a failing file rolls back all its changes, is not recorded, and stops later files from running. */
  it("rolls back a failing file and stops", async () => {
    await writeFile(join(dir, "0001_ok.sql"), "CREATE TABLE ok (id int);");
    await writeFile(join(dir, "0002_bad.sql"), "CREATE TABLE half (id int); SELECT * FROM missing_table;");
    await writeFile(join(dir, "0003_later.sql"), "CREATE TABLE later (id int);");

    await assert.rejects(runMigrations(db.pool, dir), /0002_bad\.sql failed and was rolled back/);

    assert.ok(await tableExists("ok"), "earlier migration stays applied");
    assert.ok(!(await tableExists("half")), "the failing file's changes are rolled back");
    assert.ok(!(await tableExists("later")), "later files are not run");
    const recorded = await db.pool.query("SELECT name FROM schema_migrations");
    assert.deepEqual(
      recorded.rows.map((row: { name: string }) => row.name),
      ["0001_ok.sql"],
    );
  });

  /** Guards that two runners starting together apply each file exactly once between them. */
  it("applies once when two runners race", async () => {
    await writeFile(join(dir, "0001_first.sql"), "CREATE TABLE first (id int);");
    const results = await Promise.all([runMigrations(db.pool, dir), runMigrations(db.pool, dir)]);
    assert.equal(results.flat().length, 1);
  });
});

describe("listMigrationFiles", () => {
  /** Guards the file naming rules: badly named files and duplicate numbers are errors, and order is numeric. */
  it("validates names and orders files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await writeFile(join(dir, "0002_b.sql"), "");
    await writeFile(join(dir, "0001_a.sql"), "");
    assert.deepEqual(await listMigrationFiles(dir), ["0001_a.sql", "0002_b.sql"]);

    await writeFile(join(dir, "0002_dup.sql"), "");
    await assert.rejects(listMigrationFiles(dir), /share the number 0002/);

    const bad = await mkdtemp(join(tmpdir(), "mig-"));
    await writeFile(join(bad, "create_users.sql"), "");
    await assert.rejects(listMigrationFiles(bad), /must be named NNNN_description\.sql/);
  });

  /** Guards that the real migrations directory in the repo passes the naming rules. */
  it("accepts the repo's migrations directory", async () => {
    const { MIGRATIONS_DIR } = await import("../src/migrate.ts");
    await listMigrationFiles(MIGRATIONS_DIR);
  });
});
