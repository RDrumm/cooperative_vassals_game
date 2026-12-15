/**
 * Regression tests for what was already refused before the QA kick tools (#303) widened the freeze reasons: the
 * `seats.frozen_reason` column takes only the named reasons. They use no code added by #303, so they pass on the code
 * before it too.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

describe("freeze reasons refused before #303", () => {
  let db: TestDatabase;
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    gameId = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1, sandbox: true });
  });
  afterEach(async () => {
    await db.close();
  });

  const setReason = (reason: string | null): Promise<unknown> =>
    db.pool.query("UPDATE seats SET frozen_reason = $2 WHERE game_id = $1 AND index = 0", [gameId, reason]);

  /** Guards the column's check: anything but the named reasons, look-alikes included, is refused and the old ones and null are kept. */
  it("refuses an unnamed freeze reason", async () => {
    for (const reason of ["", "other", "QA", "Vote", "inactivity ", "admin"]) {
      await assert.rejects(setReason(reason), { code: "23514", constraint: "seats_frozen_reason_check" }, reason);
    }
    for (const reason of ["inactivity", "vote", null]) {
      await setReason(reason);
    }
  });
});
