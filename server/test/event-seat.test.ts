/**
 * Covers the database rule on event payloads (migration 0011): a `seat` key, in the queue or in the event log, must be
 * a whole number from 0 to 32767, so a query may cast it to an integer; payloads written before the rule still pass.
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, listMigrationFiles, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const RULE = "0011_event_seat_check.sql";
const TABLES = ["events", "event_log"] as const;
type Table = (typeof TABLES)[number];

/** Payloads of the shapes the server writes, with and without a seat, at both ends of the range. */
const ACCEPTED = [
  '{"seat": 0, "slot": 1}',
  '{"seat": 2, "space": "hub"}',
  '{"seat": 32767}',
  '{"unitId": "00000000-0000-4000-8000-000000000001"}',
  '{"accountIds": [], "seats": 3}',
  "{}",
  '["seat"]',
  '"seat"',
];

/** Payloads whose seat a cast could not read, or that name no possible seat. */
const REFUSED = [
  "1.5",
  "1.0",
  "1e10",
  "32768",
  "-1",
  '"1"',
  '"hub"',
  "null",
  "true",
  "[1]",
  '{"index": 1}',
].map((seat) => `{"seat": ${seat}}`);

describe("the seat in an event payload", () => {
  let db: TestDatabase;
  let sequence = 0;

  beforeEach(async () => {
    db = await createTestDatabase();
  });
  afterEach(async () => {
    await db.close();
  });

  function insert(table: Table, gameId: string, payload: string): Promise<unknown> {
    if (table === "events") {
      return db.pool.query("INSERT INTO events (game_id, due_at, kind, payload) VALUES ($1, 0, 'any_kind', $2)", [
        gameId,
        payload,
      ]);
    }
    sequence += 1;
    return db.pool.query(
      `INSERT INTO event_log (game_id, sequence, due_at, kind, payload, outcome)
       VALUES ($1, $2, 0, 'any_kind', $3, '{}')`,
      [gameId, sequence, payload],
    );
  }

  /** Guards the rule itself: for the queue and the log, whatever the event's kind, every bad seat is refused by the named constraint and every good payload is stored. */
  it("accepts only a whole number from 0 to 32767", async () => {
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const gameId = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
    for (const table of TABLES) {
      for (const payload of REFUSED) {
        await assert.rejects(insert(table, gameId, payload), { constraint: `${table}_payload_seat` }, payload);
      }
      for (const payload of ACCEPTED) {
        await insert(table, gameId, payload);
      }
      assert.equal((await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount, ACCEPTED.length);
    }
  });

  /** Guards against an update slipping past the rule: a stored event cannot be given a bad seat. */
  it("refuses a bad seat on update", async () => {
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const gameId = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
    await insert("events", gameId, '{"seat": 1}');
    await assert.rejects(db.pool.query(`UPDATE events SET payload = '{"seat": 1.5}'`), {
      constraint: "events_payload_seat",
    });
  });

  /** Guards the upgrade: a database that already holds queued and logged events takes the migration and keeps them. */
  it("applies over existing events", async () => {
    const earlier = mkdtempSync(join(tmpdir(), "cv-migrations-"));
    try {
      for (const name of await listMigrationFiles(MIGRATIONS_DIR)) {
        if (name < RULE) {
          copyFileSync(join(MIGRATIONS_DIR, name), join(earlier, name));
        }
      }
      // `createGame` stores the game's map, rules key and starting stock and reads the towns, so those tables are there too.
      copyFileSync(join(MIGRATIONS_DIR, "0020_game_maps.sql"), join(earlier, "0020_game_maps.sql"));
      copyFileSync(join(MIGRATIONS_DIR, "0021_rules_rng_key.sql"), join(earlier, "0021_rules_rng_key.sql"));
      copyFileSync(join(MIGRATIONS_DIR, "0030_stores.sql"), join(earlier, "0030_stores.sql"));
      copyFileSync(join(MIGRATIONS_DIR, "0033_towns.sql"), join(earlier, "0033_towns.sql"));
      copyFileSync(join(MIGRATIONS_DIR, "0045_town_names.sql"), join(earlier, "0045_town_names.sql"));
      await runMigrations(db.pool, earlier);
      const gameId = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
      for (const table of TABLES) {
        for (const payload of ACCEPTED) {
          await insert(table, gameId, payload);
        }
      }
      assert.ok((await runMigrations(db.pool, MIGRATIONS_DIR)).includes(RULE));
      for (const table of TABLES) {
        assert.equal((await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount, ACCEPTED.length);
      }
    } finally {
      rmSync(earlier, { recursive: true, force: true });
    }
  });
});
