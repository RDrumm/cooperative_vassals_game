/**
 * Regression tests written before towns got their stores (#504), passing on the code from before and after: what a town
 * holds is told to nobody but its owner. Another seat's view names the town only among the public places, and QA reveal
 * shows nothing of what it holds. Who is sent a view at all is in `supply-regression.test.ts`, and which places a Wagon
 * may use in `wagons.test.ts`.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSendWagon } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const townsOf = [
  { towns: ["a2"], outerTowns: [] },
  { towns: ["b1"], outerTowns: [] },
  { towns: [], outerTowns: [] },
];
const MAP: StoredMap = {
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, ...townsOf[domain.seat] })),
};

describe("what a town holds is its owner's alone", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let id: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    id = await createGame(db.pool, wall, {
      map: MAP, seed: 1, sandbox: true, randomRaiders: false, ruleset: FLAT_GROUND,
    });
    // Delivered to seat 0's town a2: raw goods and gold in amounts that nothing else in a view has.
    await qaSendWagon(world, id, {
      seat: 0, from: "A_hold", to: "a2", cargo: [{ good: "ore", amount: 8311 }, { good: "gold", amount: 7193 }],
    });
    wall.advance(24 * 60 * 60_000);
    await settle(world, id);
  });
  afterEach(async () => {
    await db.close();
  });

  /** Guards that another seat is told nothing of the goods, and nothing of the town beyond where it is. */
  it("sends another seat none of it", async () => {
    const other = await loadView(world, id, 1, NO_PLAYER);
    assert.ok(other !== null);
    const { map, ...rest } = other;
    assert.ok(map.places.towns.some((town) => town.space === "a2"));
    const sent = JSON.stringify(rest);
    for (const secret of ["\"a2\"", "8311", "7193"]) {
      assert.ok(!sent.includes(secret), `the view of seat 1 holds ${secret}`);
    }
  });

  /** Guards that the QA reveal view, which is of no seat, carries no town's goods. */
  it("shows none of it in the reveal view", async () => {
    const sent = JSON.stringify(await loadRevealView(world, id));
    for (const secret of ["8311", "7193", "\"ore\""]) {
      assert.ok(!sent.includes(secret), `the reveal view holds ${secret}`);
    }
  });
});
