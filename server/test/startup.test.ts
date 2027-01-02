/** Covers the process entry points that no other test loads: `index.ts` (migrate, listen, run the settle timer, shut down cleanly on a signal, refuse a bad configuration), `migrate-cli.ts` (apply pending migrations and exit) and `db.ts` (the pool, and its handler for errors on idle connections). The entry points run as real child processes against a schema of the test database. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createPool } from "../src/db.ts";
import { MIGRATIONS_DIR, listMigrationFiles, runMigrations } from "../src/migrate.ts";
import { systemWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { QA_EVENT_CREATE_GAME } from "../src/world/qa.ts";
import { loadTownNames } from "../src/world/town-name-store.ts";
import { createTestDatabase, testDatabaseUrl } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));

/** How long the started server gets to settle a due event; well inside the test's own timeout. */
const SETTLE_WAIT_MS = 15_000;

/**
 * Preloaded into the server process: a message from the test raises SIGTERM inside it. A real signal cannot be sent to
 * a child on Windows (`kill` ends it at once), and this runs the same handler on every platform. The channel is
 * unreferenced so it never keeps the child alive by itself.
 */
const SIGNAL_ON_MESSAGE = `data:text/javascript,${encodeURIComponent(
  'process.on("message", () => process.emit("SIGTERM", "SIGTERM")); process.channel.unref();',
)}`;

/** A running entry point, with its output collected and a promise for its exit code. */
interface Run {
  child: ChildProcess;
  output: () => string;
  /** Resolves once the output matches; rejects if the process exits first. */
  printed: (pattern: RegExp) => Promise<void>;
  exited: Promise<number | null>;
}

/** The test database with this test's schema as the search path, as a URL the server can be configured with. */
function schemaUrl(schema: string): string {
  const url = new URL(testDatabaseUrl());
  url.searchParams.set("options", `-c search_path=${schema}`);
  return url.toString();
}

/** A port nothing is using right now (PORT=0 is not a valid setting). */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe("startup files", () => {
  let db: TestDatabase;
  const children: ChildProcess[] = [];

  beforeEach(async () => {
    db = await createTestDatabase();
  });
  afterEach(async () => {
    // A child still running here means its test failed; end it before dropping the schema it is using.
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGKILL");
        await gone;
      }
    }
    await db.close();
  });

  /** Starts a server entry point with exactly the given settings (nothing inherited from the developer's own). */
  function run(entry: string, settings: Record<string, string>, nodeArgs: string[] = []): Run {
    // NODE_V8_COVERAGE is inherited on purpose, so `npm run test:coverage` counts what the child runs.
    const inherited = Object.fromEntries(
      ["PATH", "SystemRoot", "NODE_V8_COVERAGE", "PGPASSWORD"].flatMap((name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    );
    const child = spawn(process.execPath, [...nodeArgs, entry], {
      cwd: SERVER_DIR,
      env: { ...inherited, ...settings },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    children.push(child);
    let output = "";
    const listeners: (() => void)[] = [];
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        for (const listener of listeners) listener();
      });
    }
    // "close" rather than "exit", so all output has arrived.
    const exited = new Promise<number | null>((resolve) => child.once("close", resolve));
    const printed = (pattern: RegExp): Promise<void> =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          if (pattern.test(output)) resolve();
        };
        listeners.push(check);
        check();
        void exited.then((code) => {
          reject(new Error(`exited with ${String(code)} before printing ${String(pattern)}:\n${output}`));
        });
      });
    return { child, output: () => output, printed, exited };
  }

  /** Guards the timer's log line in the running server: a game that fails to settle is named in it. */
  it("index.ts logs the game whose timed settle failed", { timeout: 60_000 }, async () => {
    const migrate = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await migrate.exited, 0, migrate.output());
    const gameId = await createGame(db.pool, systemWallClock, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, gameId, "no_such_kind", 0);
    const server = run("src/index.ts", { DATABASE_URL: schemaUrl(db.schema), PORT: String(await freePort()) });
    await server.printed(/settle timer failed[^\n]*\n/);
    const line = server.output().split("\n").find((text) => text.includes("settle timer failed"));
    assert.equal((JSON.parse(line ?? "") as { gameId?: string }).gameId, gameId);
  });

  /** Guards the server's whole life: started on an empty schema it migrates before listening, answers /health on the configured port, runs the settle timer with the world's event handlers (a due event is settled with nobody calling), and on SIGTERM shuts down and exits 0. */
  it("index.ts starts, serves, settles due events and stops cleanly", { timeout: 60_000 }, async () => {
    // The event is queued before the server starts, so the schema has to exist already for it.
    const first = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await first.exited, 0, first.output());
    const gameId = await createGame(db.pool, systemWallClock, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, gameId, QA_EVENT_CREATE_GAME, 0, { accountIds: [], seats: 3 }, "qa");

    const port = await freePort();
    const server = run(
      "src/index.ts",
      { DATABASE_URL: schemaUrl(db.schema), PORT: String(port), BUILD_VERSION: "startup-test" },
      ["--import", SIGNAL_ON_MESSAGE],
    );
    await server.printed(/Server listening at/);
    const response = await fetch(`http://127.0.0.1:${String(port)}/health`);
    assert.equal(response.status, 200);
    const health = (await response.json()) as { version: string; database: { migrationsApplied: number } };
    assert.equal(health.version, "startup-test");
    assert.equal(health.database.migrationsApplied, (await listMigrationFiles(MIGRATIONS_DIR)).length);

    // The timer's first run starts as the server does; wait for its commit.
    const deadline = Date.now() + SETTLE_WAIT_MS;
    for (;;) {
      const logged = await db.pool.query("SELECT 1 FROM event_log WHERE game_id = $1", [gameId]);
      if (logged.rowCount === 1) break;
      assert.equal(server.child.exitCode, null, server.output());
      assert.ok(
        Date.now() < deadline,
        `waited ${String(SETTLE_WAIT_MS)} ms for the settle timer to log the due event of game ${gameId}:\n${server.output()}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    server.child.send("stop");
    assert.equal(await server.exited, 0, server.output());
    assert.match(server.output(), /shutting down/);
    assert.doesNotMatch(server.output(), /shutdown failed|database pool error/);
  });

  /** Guards the downtime wiring: the started server moves a game's clock past the gap before anything settles it, and records that it is running. */
  it("index.ts skips the time the server was down and starts beating", { timeout: 60_000 }, async () => {
    const first = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await first.exited, 0, first.output());
    const gap = 10 * 86_400_000;
    const stoppedAt = Date.now() - gap;
    const stopped = { nowMs: (): number => stoppedAt };
    const gameId = await createGame(db.pool, stopped, { map: FIXTURE_MAP, seed: 1 });
    await db.pool.query("INSERT INTO server_heartbeat (alive_until) VALUES ($1)", [stoppedAt]);

    const server = run(
      "src/index.ts",
      { DATABASE_URL: schemaUrl(db.schema), PORT: String(await freePort()) },
      ["--import", SIGNAL_ON_MESSAGE],
    );
    await server.printed(/Server listening at/);
    const skipped = await db.pool.query<{ downtime: string }>(
      "SELECT payload->>'downtimeMs' AS downtime FROM event_log WHERE game_id = $1 AND kind = 'server_downtime'",
      [gameId],
    );
    const downtime = Number(skipped.rows[0]?.downtime);
    assert.ok(downtime >= gap, server.output());
    // The start writes this once itself; only the running heartbeat moves it on.
    const aliveUntil = async (): Promise<number> =>
      Number((await db.pool.query<{ alive_until: string }>("SELECT alive_until FROM server_heartbeat")).rows[0]?.alive_until);
    const firstSeen = await aliveUntil();
    const deadline = Date.now() + SETTLE_WAIT_MS;
    while ((await aliveUntil()) === firstSeen) {
      assert.ok(Date.now() < deadline, `no beat after the start:\n${server.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    server.child.send("stop");
    assert.equal(await server.exited, 0, server.output());
  });

  /** Guards the failed start: a server that cannot listen served nothing, so it does not count itself as alive. */
  it("index.ts records that it stopped when it cannot listen", { timeout: 60_000 }, async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as AddressInfo;
    try {
      const server = run("src/index.ts", { DATABASE_URL: schemaUrl(db.schema), PORT: String(port) });
      assert.equal(await server.exited, 1, server.output());
      const alive = await db.pool.query<{ alive_until: string }>("SELECT alive_until FROM server_heartbeat");
      assert.ok(Number(alive.rows[0]?.alive_until) <= Date.now(), server.output());
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  /** Guards that the server migrates an empty database itself, with no separate migration step. */
  it("index.ts applies the migrations to an empty database", { timeout: 60_000 }, async () => {
    const server = run(
      "src/index.ts",
      { DATABASE_URL: schemaUrl(db.schema), PORT: String(await freePort()) },
      ["--import", SIGNAL_ON_MESSAGE],
    );
    await server.printed(/Server listening at/);
    const applied = await db.pool.query("SELECT name FROM schema_migrations ORDER BY name");
    assert.deepEqual(
      applied.rows.map((row: { name: string }) => row.name),
      await listMigrationFiles(MIGRATIONS_DIR),
    );
    server.child.send("stop");
    assert.equal(await server.exited, 0, server.output());
  });

  /** Guards that both entry points name the towns of a game made before names (#457) ahead of anything else. */
  it("index.ts and migrate-cli.ts name the towns of older games", { timeout: 60_000 }, async () => {
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const gameId = await createGame(db.pool, systemWallClock, { seed: 1 });
    const names = async (): Promise<number> => (await loadTownNames(db.pool, gameId)).length;
    const towns = await names();
    assert.ok(towns > 0, "control: the game has towns");

    await db.pool.query("DELETE FROM town_names");
    const migrate = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await migrate.exited, 0, migrate.output());
    assert.equal(await names(), towns);

    await db.pool.query("DELETE FROM town_names");
    const server = run("src/index.ts", { DATABASE_URL: schemaUrl(db.schema), PORT: String(await freePort()) }, [
      "--import",
      SIGNAL_ON_MESSAGE,
    ]);
    await server.printed(/Server listening/);
    assert.equal(await names(), towns);
    server.child.send("stop");
    assert.equal(await server.exited, 0, server.output());
  });

  /** Guards the refusal path: a bad configuration prints the readable list of problems (no stack trace) and exits 1. */
  it("index.ts exits 1 and names the problem when the configuration is bad", { timeout: 60_000 }, async () => {
    const server = run("src/index.ts", {});
    assert.equal(await server.exited, 1, server.output());
    assert.match(server.output(), /Invalid configuration:\s+- DATABASE_URL is required/);
    assert.doesNotMatch(server.output(), /^\s+at /m);
  });

  /** Guards `npm run migrate`: the first run applies every migration and says which, a second run says there is nothing to do, and both exit 0. */
  it("migrate-cli.ts applies pending migrations once and exits", { timeout: 60_000 }, async () => {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    const first = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await first.exited, 0, first.output());
    assert.ok(first.output().includes(`Applied: ${files.join(", ")}`), first.output());
    assert.deepEqual(await runMigrations(db.pool, MIGRATIONS_DIR), [], "they are really applied, in this schema");

    const second = run("src/migrate-cli.ts", { DATABASE_URL: schemaUrl(db.schema) });
    assert.equal(await second.exited, 0, second.output());
    assert.match(second.output(), /No migrations to apply\./);
  });

  /** Guards the pool: an error on an idle connection (the database closing it) is handed to the caller's handler instead of crashing the process, and the pool keeps working with a new connection. */
  it("db.ts reports an idle connection's error and keeps working", { timeout: 60_000 }, async () => {
    let report: (error: Error) => void = () => undefined;
    const reported = new Promise<Error>((resolve) => {
      report = resolve;
    });
    const pool = createPool(testDatabaseUrl(), (error) => {
      report(error);
    });
    try {
      const backend = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await db.pool.query("SELECT pg_terminate_backend($1)", [backend.rows[0]?.pid]);
      assert.match((await reported).message, /terminat/i);
      const after = await pool.query<{ one: number }>("SELECT 1 AS one");
      assert.equal(after.rows[0]?.one, 1);
    } finally {
      await pool.end();
    }
  });
});
