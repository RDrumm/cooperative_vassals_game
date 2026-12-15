/** Covers the one-seat-per-account rule in the database: an account cannot hold two seats of one game, may hold a seat in each of two games, and unassigned seats are unconstrained. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

describe("seats.account_id uniqueness", () => {
  let db: TestDatabase;
  let accountId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const created = await createAccount(db.pool, "Alice", 100);
    accountId = (created as { accountId: string }).accountId;
  });
  afterEach(async () => {
    await db.close();
  });

  function assign(gameId: string, seat: number): Promise<unknown> {
    return db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
      gameId,
      seat,
      accountId,
    ]);
  }

  /** Guards the designer's rule: the database rejects a second seat for the same account in one game. */
  it("rejects one account on two seats of the same game", async () => {
    const game = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
    await assign(game, 0);
    await assert.rejects(assign(game, 1), { code: "23505" });
  });

  /** Guards that the rule is per game: the same account may hold a seat in two different games. */
  it("allows the same account in two different games", async () => {
    const wall = new FakeWallClock();
    const first = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    const second = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await assign(first, 0);
    await assign(second, 0);
    const held = await db.pool.query("SELECT 1 FROM seats WHERE account_id = $1", [accountId]);
    assert.equal(held.rowCount, 2);
  });

  /** Guards that seats with no account are unaffected: any number may be unassigned in one game. */
  it("does not constrain unassigned seats", async () => {
    const game = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
    const open = await db.pool.query("SELECT 1 FROM seats WHERE game_id = $1 AND account_id IS NULL", [game]);
    assert.equal(open.rowCount, 3);
    await assign(game, 0);
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1", [game]);
  });
});
