/** Covers #340: what the rules draw has nothing to do with the map seed, which players can work out from the terrain. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { Rng } from "../src/world/rng.ts";
import { settle } from "../src/world/settle.ts";
import { createTestDatabase, defineHandlers } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const SEED = 4242;
const ROLLS = 8;

describe("rules RNG independence from the map seed", () => {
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

  /** Creates a game from `SEED`, the way a game is made with no test option, and returns what its rules draw first. */
  async function firstDraws(): Promise<number[]> {
    const drawn: number[] = [];
    const handlers = defineHandlers({
      roll: (context) => {
        drawn.push(context.rng.nextInt(1_000_000));
        return null;
      },
    });
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: SEED });
    for (let index = 0; index < ROLLS; index += 1) {
      await scheduleEvent(db.pool, id, "roll", 0);
    }
    await settle({ pool: db.pool, wall, handlers }, id);
    assert.equal(drawn.length, ROLLS);
    return drawn;
  }

  /** Guards that the map seed does not decide the draws: two games made from the same seed draw differently. */
  it("draws differently in two games with the same map seed", async () => {
    assert.notDeepEqual(await firstDraws(), await firstDraws());
  });

  /** Guards the old hole itself: the draws are not the ones the public generator gives from the map seed. */
  it("does not draw what the map seed gives", async () => {
    const fromSeed = new Rng(SEED);
    const predicted = Array.from({ length: ROLLS }, () => fromSeed.nextInt(1_000_000));
    assert.notDeepEqual(await firstDraws(), predicted);
  });
});
