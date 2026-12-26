/**
 * Regression tests written before the combat log (#417): what a seat's view hides about a fight stays hidden, and a
 * fight's history is in nobody's view. They pass before and after the log exists. The route the log added is checked
 * in `fight-log.test.ts`, error code included; here only that a caller with no seat gets a 404 from it.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;

describe("what the combat log must not change", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
  });
  afterEach(async () => {
    await db.close();
  });

  const game = (): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      rulesKey: Buffer.alloc(32, 7),
      ruleset: { ...FLAT_GROUND, soldier_health: 1, soldier_hit_percent: 0, raider_hit_percent: 100 },
    });

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Guards the view across a whole shared fight: its keys stay the same, a seat's losses are only its own, and afterwards the surviving raider is hidden from both without full intel. */
  it("sends no history of a fight in any view", async () => {
    const id = await game();
    const soldiers = [
      await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a2" }),
      await spawnUnit(world, { gameId: id, seat: 1, kind: "soldier", space: "a2" }),
    ];
    const keys = Object.keys(await view(id, 0)).sort();
    const raiderId = (await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" })).unitId;
    await qaSetIntel(world, id, 0, "a2", 100);
    await qaSetIntel(world, id, 0, "a2", 0);
    for (let round = 0; round < 2; round += 1) {
      wall.advance(HOUR);
      await settle(world, id);
    }
    for (const seat of [0, 1]) {
      const seen = await view(id, seat);
      assert.deepEqual(Object.keys(seen).sort(), keys);
      assert.deepEqual(seen.losses.map((loss) => loss.unitId), [soldiers[seat]]);
      assert.deepEqual(seen.units.enemies, []);
      assert.equal(JSON.stringify(seen).includes(raiderId), false);
      assert.equal(JSON.stringify(seen).includes(soldiers[1 - seat] as string), false);
    }
  });

  /** Guards existence: an account with no seat in the game gets a 404 for its fights, as for an unknown game. */
  it("answers 404 for the fights of a game without a seat", async () => {
    const id = await game();
    const app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    try {
      const token = (await app.inject({ method: "POST", url: "/accounts", payload: { name: "Eve" } }))
        .json<{ token: string }>().token;
      const ask = async (gameId: string): Promise<[number, unknown]> => {
        const response = await app.inject({
          method: "GET",
          url: `/games/${gameId}/fights`,
          headers: { authorization: `Bearer ${token}` },
        });
        return [response.statusCode, response.json<{ error?: { code?: string } }>().error?.code];
      };
      assert.equal((await ask(id))[0], 404);
      assert.equal((await ask("00000000-0000-4000-8000-000000000000"))[0], 404);
    } finally {
      await app.close();
    }
  });

  /** Guards the reader of the view used by QA: it takes no account and still only builds the asked seat's view. */
  it("keeps the other seat's loss out of a QA view", async () => {
    const id = await game();
    await spawnUnit(world, { gameId: id, seat: 1, kind: "soldier", space: "a2" });
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await qaSetIntel(world, id, 1, "a2", 100);
    wall.advance(HOUR);
    await settle(world, id);
    const seen = await loadView(world, id, 0, NO_PLAYER);
    assert.deepEqual(seen?.losses, []);
  });
});
