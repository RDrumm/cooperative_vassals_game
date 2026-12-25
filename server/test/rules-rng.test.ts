/**
 * Covers the rules RNG (#340): the generator itself, each game's own key and draw count, the migration that gave
 * existing games a key, and that the key reaches no view, QA answer, event log, server log or database error.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, listMigrationFiles, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, loadGame, scheduleEvent } from "../src/world/game.ts";
import { RulesRng, createRulesKey } from "../src/world/rules-rng.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, defineHandlers, LogCapture, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** A key with no repeated bytes, so that any way of writing it out can be searched for. */
const KEY = Buffer.from(Array.from({ length: 32 }, (_, index) => 160 + index));
const TOKEN = "qa-token-0123456789-abcdef";

/** The ways the key could turn up in text: hex, both base64 alphabets and a serialized Buffer's list of bytes. */
function spellings(key: Buffer): string[] {
  return [key.toString("hex"), key.toString("base64").slice(0, 40), key.toString("base64url").slice(0, 40), [...key].join(",")];
}

function assertNoKey(text: string, key: Buffer, where: string): void {
  for (const spelling of spellings(key)) {
    assert.ok(!text.toLowerCase().includes(spelling.toLowerCase()), `${where} carries the rules key`);
  }
}

/** The documented draw: the first 32 bits of HMAC-SHA256(key, n) over 2^32. */
function expectedDraw(key: Buffer, n: number): number {
  const block = Buffer.alloc(8);
  block.writeBigUInt64BE(BigInt(n));
  return createHmac("sha256", key).update(block).digest().readUInt32BE(0) / 2 ** 32;
}

describe("RulesRng", () => {
  /** Guards the definition of a draw, which stored games depend on: HMAC-SHA256 of the key and the draw's number. */
  it("draws HMAC-SHA256 of the key and the draw number", () => {
    const rng = new RulesRng(KEY, 0);
    const draws = [rng.nextFloat(), rng.nextFloat(), rng.nextFloat()];
    assert.deepEqual(draws, [expectedDraw(KEY, 0), expectedDraw(KEY, 1), expectedDraw(KEY, 2)]);
    assert.equal(rng.counter, 3);
    assert.ok(draws.every((value) => value >= 0 && value < 1));
  });

  /** Guards resuming: a generator restored from the counter draws what the first one draws next. */
  it("continues from a counter", () => {
    const original = new RulesRng(KEY, 0);
    original.nextInt(10);
    original.nextInt(10);
    const resumed = new RulesRng(KEY, original.counter);
    assert.equal(resumed.nextFloat(), original.nextFloat());
  });

  /** Guards the integer draw's range, that one draw is used per number, and its refusal of a bad bound. */
  it("draws integers below the bound", () => {
    const rng = new RulesRng(KEY, 0);
    const values = Array.from({ length: 200 }, () => rng.nextInt(10));
    assert.ok(values.every((value) => Number.isInteger(value) && value >= 0 && value < 10));
    assert.equal(new Set(values).size, 10);
    assert.equal(rng.counter, 200);
    assert.throws(() => rng.nextInt(0), RangeError);
    assert.throws(() => rng.nextInt(1.5), RangeError);
    assert.throws(() => rng.nextInt(2 ** 32 + 1), RangeError);
  });

  /** Guards the refusals: a key of another length, a counter that is not a whole number from 0, and running out. */
  it("refuses a bad key or counter", () => {
    for (const key of [Buffer.alloc(0), Buffer.alloc(31), Buffer.alloc(33)]) {
      assert.throws(() => new RulesRng(key, 0), RangeError);
    }
    for (const counter of [-1, 0.5, Number.NaN, 2 ** 53]) {
      assert.throws(() => new RulesRng(KEY, counter), RangeError);
    }
    assert.throws(() => new RulesRng(KEY, Number.MAX_SAFE_INTEGER).nextFloat(), RangeError);
  });

  /** Guards that printing or serializing the generator, as a logger would, shows no key. */
  it("does not show its key when printed or serialized", () => {
    const rng = new RulesRng(KEY, 0);
    assertNoKey(JSON.stringify(rng), KEY, "JSON");
    assertNoKey(inspect(rng, { depth: 10, showHidden: true }), KEY, "inspect");
  });

  /** Guards that new keys are 32 bytes and not repeated. */
  it("makes a new key each time", () => {
    const keys = Array.from({ length: 20 }, () => createRulesKey().toString("hex"));
    assert.equal(new Set(keys).size, 20);
    assert.ok(keys.every((key) => key.length === 64));
  });
});

describe("a game's rules RNG", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
  });
  afterEach(async () => {
    await db.close();
  });

  function deps(): WorldDeps {
    const handlers = defineHandlers({
      roll: (context) => ({ value: context.rng.nextInt(10) }),
      boom: (context) => {
        context.rng.nextInt(10);
        throw new Error("boom");
      },
    });
    return { pool: db.pool, wall, handlers };
  }

  async function storedKey(gameId: string): Promise<Buffer> {
    const result = await db.pool.query<{ rng_key: Buffer }>("SELECT rng_key FROM game_rng_keys WHERE game_id = $1", [gameId]);
    return (result.rows[0] as { rng_key: Buffer }).rng_key;
  }

  async function counterOf(gameId: string): Promise<number | undefined> {
    return (await loadGame(db.pool, gameId))?.rngCounter;
  }

  /** Guards creation: each game stores its own 32-byte key, unrelated to the seed, and has drawn nothing. */
  it("gives each game its own key", async () => {
    const one = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const two = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    assert.equal((await storedKey(one)).length, 32);
    assert.notDeepEqual(await storedKey(one), await storedKey(two));
    assert.equal(await counterOf(one), 0);
  });

  /** Guards that a key of the wrong length, from the test option or written by hand, is refused and nothing is stored. */
  it("refuses a bad stored key or counter", async () => {
    await assert.rejects(createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, rulesKey: Buffer.alloc(16) }), RangeError);
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 0);
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await assert.rejects(db.pool.query("UPDATE game_rng_keys SET rng_key = $2 WHERE game_id = $1", [id, Buffer.alloc(16)]), /check constraint/);
    await assert.rejects(db.pool.query("UPDATE games SET rng_counter = -1 WHERE id = $1", [id]), /check constraint/);
    await assert.rejects(db.pool.query("UPDATE games SET rng_counter = 9007199254740992 WHERE id = $1", [id]), /check constraint/);
  });

  /** Guards that the stored count is the number of draws made, added up over settles. */
  it("counts the draws across settles", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    for (let index = 1; index <= 5; index += 1) {
      await scheduleEvent(db.pool, id, "roll", index * 1_000);
    }
    wall.advance(2_000);
    await settle(deps(), id);
    assert.equal(await counterOf(id), 2);
    wall.advance(3_000);
    await settle(deps(), id);
    assert.equal(await counterOf(id), 5);
  });

  /** Guards rollback: a handler that draws and then fails leaves the count where it was. */
  it("does not count the draws of a failed settle", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, id, "roll", 0);
    await scheduleEvent(db.pool, id, "boom", 1);
    wall.advance(10);
    await assert.rejects(settle(deps(), id), /boom/);
    assert.equal(await counterOf(id), 0);
  });

  /** Guards that a command that draws but changes nothing a view shows still stores the count, without moving the revision. */
  it("counts a command's draws when it reports no change", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, rulesKey: KEY });
    const draw = (): Promise<number | null> =>
      runCommand(deps(), id, (context) => Promise.resolve({ value: context.rng.nextInt(1_000_000), changed: false }));
    assert.equal(await draw(), Math.floor(expectedDraw(KEY, 0) * 1_000_000));
    assert.equal(await draw(), Math.floor(expectedDraw(KEY, 1) * 1_000_000));
    assert.equal(await counterOf(id), 2);
    assert.equal((await loadGame(db.pool, id))?.revision, 0);
  });

  /** Guards that a game whose key is missing fails loudly instead of drawing from something else. */
  it("fails on a game with no key", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await db.pool.query("DELETE FROM game_rng_keys WHERE game_id = $1", [id]);
    await assert.rejects(settle(deps(), id), /has no rules RNG key/);
  });

  /** Guards the leak through database errors: an error about a games row quotes the row, which holds no key. */
  it("keeps the key out of an error about the games row", async () => {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, rulesKey: KEY });
    await assert.rejects(db.pool.query("UPDATE games SET clock_speed = -1 WHERE id = $1", [id]), (error: Error) => {
      assert.match(inspect(error), /Failing row contains/, "control: the error does quote the row");
      assertNoKey(inspect(error, { depth: 10 }), KEY, "the database error");
      return true;
    });
  });

  /** Guards every way out: seat views, the QA routes' answers, the event log and the server log never carry the key. */
  it("sends and logs the key nowhere", async () => {
    const logs = new LogCapture();
    const app = await buildApp({ config: testConfig({ qaEnabled: true, qaToken: TOKEN }), pool: db.pool, logStream: logs, wall });
    try {
      const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, rulesKey: KEY });
      await scheduleEvent(db.pool, id, "note", 0);
      for (const seat of [0, 1, 2]) {
        const view = await loadView({ ...deps(), handlers: { note: () => null } }, id, seat, NO_PLAYER);
        assertNoKey(JSON.stringify(view), KEY, `seat ${String(seat)}'s view`);
      }
      for (const url of ["/qa/games", `/qa/games/${id}/reveal`, `/qa/games/${id}/view/0`]) {
        const response = await app.inject({ method: "GET", url, headers: { "x-qa-token": TOKEN } });
        assert.equal(response.statusCode, 200, url);
        assertNoKey(response.body, KEY, url);
      }
      const log = await db.pool.query("SELECT payload, outcome FROM event_log WHERE game_id = $1", [id]);
      assertNoKey(JSON.stringify(log.rows), KEY, "the event log");
      assertNoKey(logs.text, KEY, "the server log");
    } finally {
      await app.close();
    }
  });

  /** Guards that no route can fix the key: a key sent to the game-creating route is not the one stored. */
  it("ignores a key sent to the QA create route", async () => {
    const app = await buildApp({ config: testConfig({ qaEnabled: true, qaToken: TOKEN }), pool: db.pool, logStream: new LogCapture(), wall });
    try {
      const account = await createAccount(db.pool, "Ann", 100);
      assert.ok(account !== null);
      const response = await app.inject({
        method: "POST",
        url: "/qa/games",
        headers: { "x-qa-token": TOKEN },
        payload: { accountIds: [account.accountId], seed: 1, rulesKey: KEY.toString("base64") },
      });
      assert.equal(response.statusCode, 201);
      const stored = await storedKey(response.json<{ id: string }>().id);
      assert.notDeepEqual(stored, KEY);
      assertNoKey(response.body, stored, "the create answer");
    } finally {
      await app.close();
    }
  });
});

describe("the migration to a key per game", () => {
  let db: TestDatabase;
  let twin: TestDatabase;
  let dir: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    twin = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), "mig-"));
  });
  afterEach(async () => {
    await db.close();
    await twin.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** Migrates one database from before the key, holding three games with fixed ids and seeds, and returns their rows. */
  async function upgrade(target: TestDatabase): Promise<{ rng_key: Buffer; rng_counter: string }[]> {
    const files = await listMigrationFiles(MIGRATIONS_DIR);
    for (const name of files.slice(0, files.indexOf("0021_rules_rng_key.sql"))) {
      await copyFile(join(MIGRATIONS_DIR, name), join(dir, name));
    }
    await runMigrations(target.pool, dir);
    await target.pool.query(
      `INSERT INTO games (id, seed, rng_state, config, status)
       VALUES ('00000000-0000-4000-8000-000000000001', 7, 7, '{}', 'running'),
              ('00000000-0000-4000-8000-000000000002', 7, 7, '{}', 'running'),
              ('00000000-0000-4000-8000-000000000003', 8, 9, '{}', 'finished')`,
    );

    await runMigrations(target.pool, MIGRATIONS_DIR);

    const rows = await target.pool.query<{ rng_key: Buffer; rng_counter: string }>(
      "SELECT k.rng_key, g.rng_counter FROM games g JOIN game_rng_keys k ON k.game_id = g.id ORDER BY g.id",
    );
    return rows.rows;
  }

  /** Guards the upgrade: every existing game gets a 32-byte key of its own, has drawn nothing, and loses the seed-made state. */
  it("gives every existing game its own key", async () => {
    const rows = await upgrade(db);
    assert.equal(rows.length, 3);
    assert.ok(rows.every((row) => row.rng_key.length === 32 && row.rng_counter === "0"));
    assert.equal(new Set(rows.map((row) => row.rng_key.toString("hex"))).size, 3);
    const columns = await db.pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'games' AND column_name = 'rng_state'",
      [db.schema],
    );
    assert.equal(columns.rowCount, 0);
  });

  /** Guards that a key follows from nothing a player could know: the same games upgraded twice get different keys. */
  it("does not make a key from the game's id or seed", async () => {
    const one = await upgrade(db);
    const two = await upgrade(twin);
    assert.equal(one.length, 3);
    for (const [index, row] of one.entries()) {
      assert.notDeepEqual(row.rng_key, two[index]?.rng_key);
    }
  });
});
