/**
 * Regression tests written before upkeep (#509): what a seat was not sent about other seats and about a raider it cannot
 * see, and who could not heal, stays that way.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSendWagon, qaSetIntel, qaSetSupply, qaSpawnUnit } from "../src/world/qa.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const towns = [["a2", "b2"], ["b1"], []];
const MAP: StoredMap = {
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, towns: towns[domain.seat] ?? [] })),
};

const RULES: Partial<Ruleset> = {
  ...FLAT_GROUND,
  wagon_seconds_per_hop: 600,
  soldier_health: 5,
  raid_interval_hours: 96,
  soldier_hit_percent: 0,
  raider_hit_percent: 0,
};

describe("what upkeep must not change", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}): Promise<string> =>
    createGame(db.pool, wall, {
      upkeep: true, map: MAP, seed: 1, sandbox: true, randomRaiders: false, rulesKey: Buffer.alloc(32, 7), ruleset: { ...RULES, ...ruleset },
    });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Guards healing at upkeep: none for a wounded Soldier in a fight, one health for a resting one. */
  it("heals no wounded Soldier that is fighting", async () => {
    const id = await game();
    const fighting = await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a2" });
    const resting = await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "A_hold" });
    await db.pool.query("UPDATE units SET damage = 2 WHERE game_id = $1 AND id = ANY($2)", [id, [fighting, resting]]);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await qaSetIntel(world, id, 0, "a2", 100);
    await pass(id, DAY);
    const own = (await view(id, 0)).units.own;
    assert.equal(own.find((unit) => unit.id === fighting)?.health, 3);
    assert.equal(own.find((unit) => unit.id === resting)?.health, 4);
  });

  /** Guards what stays a seat's own across an upkeep: its supply, its losses and when its Wagon arrives. */
  it("sends no seat another's supply, losses or Wagon arrival", async () => {
    const id = await game();
    await qaSetSupply(world, id, 0, "metal", 77);
    await db.pool.query(
      "INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at) VALUES ($1, 0, gen_random_uuid(), 'soldier', 'a1', 0)",
      [id],
    );
    await pass(id, DAY);
    const { wagonId } = await qaSendWagon(world, id, { seat: 0, from: "b2", to: "a2", cargo: [{ good: "food", amount: 3 }] });
    const other = await view(id, 1);
    assert.equal(other.supply.find((one) => one.good === "metal")?.amount, 0);
    assert.deepEqual(other.losses, []);
    assert.deepEqual(other.wagons.own, []);
    const seen = other.wagons.others.find((one) => one.id === wagonId);
    assert.deepEqual(Object.keys(seen ?? {}).sort(), ["cargo", "id", "seat", "travel"]);
  });

  /** Guards the unseen raider: a seat short of food whose Wagon is heading into one is sent the same, the upkeep warning and what is due with it, as a seat whose way is clear. */
  it("sends nothing different for a raider the seat cannot see on its Wagon's way", async () => {
    const seen: unknown[] = [];
    for (const raider of [false, true]) {
      // The Wagon is in sight, as only then is it counted (#586).
      const id = await game({ vision_radius_hops: 9 });
      await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "A_hold" });
      await qaSetSupply(world, id, 0, "food", 0);
      await pass(id, DAY - HOUR);
      if (raider) {
        await qaSpawnUnit(world, id, { kind: "enemy", space: "a1" });
      }
      await qaSendWagon(world, id, { seat: 0, from: "b2", to: "A_hold", cargo: [{ good: "food", amount: 3 }] });
      // Without the revision, the random ids and the town names, which differ between any two games.
      const full = await view(id, 0);
      assert.notDeepEqual(full.upkeep.short, []);
      assert.notDeepEqual(full.upkeep.arriving, []);
      seen.push({
        ...full,
        revision: null,
        map: {
          ...full.map,
          places: { ...full.map.places, towns: full.map.places.towns.map((town) => ({ ...town, name: null })) },
        },
        wagons: full.wagons.own.map((wagon) => ({ ...wagon, id: null })),
        units: full.units.own.map((unit) => ({ ...unit, id: null })).sort((a, b) => a.space.localeCompare(b.space)),
        enemies: full.units.enemies,
      });
    }
    assert.deepEqual(seen[1], seen[0]);
  });
});
