/**
 * Behaviour of the rules RNG that must survive #340, which moved it off the map seed: a fixed starting point gives the
 * same draws, the position carries over between settles, a failed settle keeps nothing, and no view shows the RNG.
 * Each game is created with both a map seed and a fixed rules key, so these cases also run against the code before
 * #340, where the seed alone fixed the draws and the key option did not exist.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, defineHandlers } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** Ten rolls, one a second. */
const ROLLS = 10;

/** Every property name anywhere inside a value. */
function propertyNames(value: unknown): string[] {
  if (value === null || typeof value !== "object") {
    return [];
  }
  return Object.entries(value).flatMap(([name, inner]) => [name, ...propertyNames(inner)]);
}

describe("rules RNG behaviour kept through #340", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let broken: boolean;
  let drawn: number[];

  function deps(): WorldDeps {
    const handlers = defineHandlers({
      roll: (context) => {
        const value = context.rng.nextInt(1_000_000);
        drawn.push(value);
        return { value };
      },
      boom: () => {
        if (broken) {
          throw new Error("boom");
        }
        return null;
      },
    });
    return { pool: db.pool, wall, handlers };
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    broken = false;
    drawn = [];
  });
  afterEach(async () => {
    await db.close();
  });

  async function newGame(seed: number): Promise<string> {
    // Not a literal in the call: the option is unknown to the code before #340.
    const options = { map: FIXTURE_MAP, seed, rulesKey: Buffer.alloc(32, seed) };
    const id = await createGame(db.pool, wall, options);
    for (let index = 1; index <= ROLLS; index += 1) {
      await scheduleEvent(db.pool, id, "roll", index * 1_000);
    }
    return id;
  }

  async function rolls(gameId: string): Promise<number[]> {
    const result = await db.pool.query<{ outcome: { value: number } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'roll' ORDER BY due_at, sequence",
      [gameId],
    );
    return result.rows.map((row) => row.outcome.value);
  }

  /** Guards determinism: the same fixed start gives the same draws, and another start gives others. */
  it("draws the same numbers from the same start", async () => {
    const one = await newGame(77);
    const two = await newGame(77);
    const other = await newGame(78);
    wall.advance(ROLLS * 1_000);
    for (const id of [one, two, other]) {
      await settle(deps(), id);
    }
    assert.equal((await rolls(one)).length, ROLLS);
    assert.deepEqual(await rolls(one), await rolls(two));
    assert.notDeepEqual(await rolls(one), await rolls(other));
  });

  /** Guards persistence of the position: settling a game one event at a time draws what one settle draws, never a number twice. */
  it("carries the position over between settles", async () => {
    const whole = await newGame(5);
    const pieces = await newGame(5);
    for (let index = 0; index < ROLLS; index += 1) {
      wall.advance(1_000);
      await settle(deps(), pieces);
    }
    await settle(deps(), whole);
    assert.deepEqual(await rolls(pieces), await rolls(whole));
    assert.equal(new Set(await rolls(pieces)).size, ROLLS);
  });

  /** Guards rollback: a settle that fails after drawing keeps neither its draws nor its position, so the retry draws them again. */
  it("keeps nothing from a failed settle", async () => {
    const failing = await newGame(9);
    const clean = await newGame(9);
    await scheduleEvent(db.pool, failing, "boom", 3_500);
    broken = true;
    wall.advance(ROLLS * 1_000);
    await assert.rejects(settle(deps(), failing), /boom/);
    assert.deepEqual(await rolls(failing), []);
    const attempted = [...drawn];
    assert.equal(attempted.length, 3);

    broken = false;
    await settle(deps(), failing);
    await settle(deps(), clean);
    assert.deepEqual(await rolls(failing), await rolls(clean));
    assert.deepEqual((await rolls(failing)).slice(0, 3), attempted);
  });

  /** Guards the filter: no seat's view has a field about the random numbers or the map seed. */
  it("shows no seat anything about the random numbers", async () => {
    const id = await newGame(3);
    wall.advance(ROLLS * 1_000);
    for (const seat of [0, 1, 2]) {
      const view = await loadView(deps(), id, seat, NO_PLAYER);
      assert.ok(view !== null);
      assert.deepEqual(propertyNames(view).filter((name) => /rng|random|rulesKey|^seed$/i.test(name)), []);
    }
  });
});
