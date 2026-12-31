/**
 * Covers raids on roads (#418, design MH-06 and MH-15; towns, buildings and sites are in `raid-damage.test.ts`): when a
 * raider raids and what it may pick, what damage does to roads and
 * travel, what protects a space (the one raided or the raider's own), where a raider goes when it attacks a patrol, and
 * what a player sees of it. The fixture
 * map is a road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub` and `C_hold` beside `c1` without a road;
 * `hub` is the King's land. So a raider on `A_hold` or `a2` can raid its own space or `a1`, and one on `C_hold` only `c1`;
 * a test that needs one target marks the raider's own space damaged already (`spent`).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { bearerPace, fastestRoute, hopTimeMs, unitPace, withDamage } from "../src/world/movement.ts";
import { qaRemoveUnit, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET, RulesetError, resolveRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setRoadCondition, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, FIXTURE_WORLD, worldOf } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEY = Buffer.alloc(32, 7);
/** Nobody ever hits, so a fight runs for as long as a test lasts. */
const NO_HITS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 0 };

describe("raid settings", () => {
  /** Guards the designer's once a day, and that raids stay on the batch times so they tell nothing of a hidden raider. */
  it("are once a day, in whole batch intervals", () => {
    assert.equal(DEFAULT_RULESET.raid_interval_hours, 24);
    assert.throws(() => resolveRuleset({ raid_interval_hours: 25 }), RulesetError);
    assert.equal(resolveRuleset({ raid_interval_hours: 6 }).raid_interval_hours, 6);
  });
});

describe("road damage (pure)", () => {
  const conditions = (damaged: string[], stored: Parameters<typeof withDamage>[1] = []): string[] =>
    withDamage(FIXTURE_WORLD, stored, new Set(damaged), 10)
      .map((road) => `${road.from} ${road.to} ${String(road.condition)}`)
      .sort();

  /** Guards two damaged spaces side by side: every road touching either is slowed, once, and the road between them stays slowed until both are repaired. */
  it("slows every road into or out of a damaged space, until neither end is damaged", () => {
    assert.deepEqual(conditions(["a1", "a2"]), ["A_hold a1 10", "a1 a2 10", "a2 hub 10"]);
    assert.deepEqual(conditions(["a2"]), ["a1 a2 10", "a2 hub 10"]);
    assert.deepEqual(conditions([]), []);
  });

  /** Guards that damage hides a stored condition instead of replacing it, so a repair gives back what was there. */
  it("keeps stored conditions for after the repair", () => {
    const stored = [{ from: "a1", to: "a2", condition: 70 }, { from: "b2", to: "b1", condition: 30 }];
    assert.deepEqual(conditions(["a2"], stored), ["a1 a2 10", "a2 hub 10", "b2 b1 30"]);
    assert.deepEqual(conditions([], stored), ["a1 a2 70", "b2 b1 30"]);
  });

  /** Guards that damage never speeds a road up: one stored, or on the map, below the damaged value keeps its own. */
  it("leaves a road worse than a damaged one as it is", () => {
    const stored = [{ from: "a1", to: "a2", condition: 3 }];
    assert.deepEqual(conditions(["a2"], stored), ["a1 a2 3", "a2 hub 10"]);
    const map = worldOf({ west: { q: 0, r: 0 }, east: { q: 1, r: 0 } }, {}, [["west", "east", 0]]);
    assert.deepEqual(withDamage(map, [], new Set(["east"]), 10), [{ from: "west", to: "east", condition: 0 }]);
  });

  /**
   * Guards what the damaged road's small speed-up is for (#442): units and bearers keep to it where the ways are
   * otherwise equal, although the way without a road is listed first and would win a tie.
   */
  it("draws units and bearers along a damaged road rather than an equal way without one", () => {
    const map = worldOf(
      { start: { q: 0, r: 0 }, open: { q: 1, r: 0 }, road: { q: 0, r: 1 }, end: { q: 1, r: 1 } },
      {},
      [["start", "road", 100], ["road", "end", 100]],
    );
    const roads = withDamage(map, [], new Set(["road"]), DEFAULT_RULESET.damaged_road_condition);
    for (const pace of [unitPace(DEFAULT_RULESET), bearerPace(DEFAULT_RULESET)]) {
      assert.deepEqual(fastestRoute(pace, map, roads, "start", "end")?.path, ["start", "road", "end"]);
    }
  });

  /**
   * Guards the size of that speed-up: 95% of the time without a road, far from an undamaged road's 50%, and still a
   * difference after rounding to milliseconds at the shortest hop time a ruleset can have.
   */
  it("times a damaged road just under no road, and well over an undamaged one", () => {
    const damaged = { condition: DEFAULT_RULESET.damaged_road_condition };
    const pace = unitPace(DEFAULT_RULESET);
    assert.equal(hopTimeMs(pace, "open", damaged), 570_000);
    assert.equal(hopTimeMs(pace, "open", null), 600_000);
    assert.equal(hopTimeMs(pace, "open", { condition: 100 }), 300_000);
    assert.equal(hopTimeMs({ ...pace, seconds_per_hop: 1 }, "open", damaged), 950);
  });

  /**
   * Guards the setting's range: a damaged road's condition is never 0 and at most half a whole road's. It is then a
   * little faster than none, except where `road_time_percent` is at or near 100 or hop times are so short that rounding
   * hides the difference.
   */
  it("takes a damaged road condition from 1 to 50", () => {
    for (const damaged_road_condition of [0, 51, 1.5]) {
      assert.throws(() => resolveRuleset({ damaged_road_condition }), RulesetError);
    }
    for (const damaged_road_condition of [1, 50]) {
      assert.equal(resolveRuleset({ damaged_road_condition }).damaged_road_condition, damaged_road_condition);
    }
  });

  /** Guards that a damaged road never blocks travel: a way over mountains is still there, only slower. */
  it("leaves a road over mountains usable", () => {
    const map = worldOf(
      { west: { q: 0, r: 0 }, peak: { q: 1, r: 0 }, east: { q: 2, r: 0 } },
      { peak: "mountains" },
      [["west", "peak", 100], ["peak", "east", 100]],
    );
    const pace = unitPace(DEFAULT_RULESET);
    const whole = fastestRoute(pace, map, [], "west", "east");
    const damaged = fastestRoute(pace, map, withDamage(map, [], new Set(["peak"]), 10), "west", "east");
    assert.ok(whole !== null && damaged !== null);
    assert.deepEqual(damaged.path, ["west", "peak", "east"]);
    assert.ok(damaged.first.durationMs > whole.first.durationMs);
  });
});

describe("raids", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, rulesKey: Buffer = KEY): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      rulesKey,
      ruleset: { ...FLAT_GROUND, ...NO_HITS, ...ruleset },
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

  const soldier = (id: string, space: string, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "soldier", space });

  /** A Scout brings its space and those beside it to full intel after an hour (two on rough ground). */
  const scout = (id: string, space: string, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "scout", space });

  /** No raider appears on a hold (#419), but one can come to it, so a test puts it there after spawning it elsewhere. */
  const raider = async (id: string, space: string): Promise<string> => {
    const start = space.endsWith("_hold") ? "b2" : space;
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: start });
    await db.pool.query("UPDATE enemies SET space = $3 WHERE game_id = $1 AND id = $2", [id, unitId, space]);
    return unitId;
  };

  async function damage(id: string): Promise<[string, number][]> {
    const rows = await db.pool.query<{ space: string; damaged_at: string }>(
      "SELECT space, damaged_at FROM space_damage WHERE game_id = $1 ORDER BY damaged_at, space",
      [id],
    );
    return rows.rows.map((row) => [row.space, Number(row.damaged_at)]);
  }

  /** Marks a road damaged long ago, so no raid picks it. */
  const spent = async (id: string, space: string): Promise<void> => {
    await db.pool.query("INSERT INTO space_damage VALUES ($1, $2, 'road', 0)", [id, space]);
  };
  /** The spaces damaged by a raid of the test, `spent` ones left out. */
  const raided = async (id: string): Promise<string[]> =>
    (await damage(id)).filter(([, at]) => at > 0).map(([space]) => space);

  async function raiderAt(id: string, raiderId: string): Promise<string | undefined> {
    const rows = await db.pool.query<{ space: string }>("SELECT space FROM enemies WHERE game_id = $1 AND id = $2", [
      id,
      raiderId,
    ]);
    return rows.rows[0]?.space;
  }

  async function fights(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ space: string }>("SELECT space FROM fights WHERE game_id = $1", [id]);
    return rows.rows.map((row) => row.space);
  }

  async function draws(id: string): Promise<number> {
    const rows = await db.pool.query<{ rng_counter: string }>("SELECT rng_counter FROM games WHERE id = $1", [id]);
    return Number(rows.rows[0]?.rng_counter);
  }

  const slowed = (seen: SeatView): string[] =>
    seen.map.edges.filter((edge) => edge.road?.condition === 10).map((edge) => `${edge.from} ${edge.to}`).sort();

  /** Guards the first raid a day after appearing, and what every seat then sees: the roads' condition, and nothing of the hidden raider. */
  it("damage an unprotected road space a day after the raider appears", async () => {
    const id = await game();
    await raider(id, "a2");
    await pass(id, DAY - 1);
    assert.deepEqual(await damage(id), []);
    await pass(id, 1);
    assert.deepEqual(await damage(id), [["a1", DAY]]);
    for (const seat of [0, 1, 2]) {
      const seen = await view(id, seat);
      assert.deepEqual(slowed(seen), ["A_hold a1", "a1 a2"], `seat ${String(seat)}`);
      assert.deepEqual(seen.units.enemies, []);
    }
  });

  /** Guards the targets: damaged spaces and the King's land are not picked, and with nothing left nothing happens and no random draw is made. */
  it("do nothing when no road in reach of the raider can be damaged", async () => {
    const id = await game();
    await raider(id, "a2");
    await pass(id, 2 * DAY);
    const after = await draws(id);
    await pass(id, DAY);
    assert.deepEqual((await damage(id)).map(([space]) => space).sort(), ["a1", "a2"], "hub is the King's land");
    assert.equal(await draws(id), after);
    const nowhere = await raider(id, "B_hold");
    await spent(id, "b1");
    await spent(id, "B_hold");
    await pass(id, DAY);
    assert.equal(await raiderAt(id, nowhere), "B_hold");
    assert.equal(await draws(id), after);
  });

  /** Guards three raids in a life, the last at the very moment the raider leaves. */
  it("happen three times, the last as the raider leaves", async () => {
    const id = await game();
    const raiderId = await raider(id, "a2");
    const raided: number[] = [];
    for (let day = 0; day < 3; day += 1) {
      await pass(id, DAY);
      raided.push(...(await damage(id)).map(([, at]) => at));
      await db.pool.query("DELETE FROM space_damage WHERE game_id = $1", [id]);
    }
    assert.deepEqual(raided, [DAY, 2 * DAY, 3 * DAY]);
    assert.equal(await raiderAt(id, raiderId), undefined);
  });

  /** Guards the random pick among all the road spaces in reach, the raider's own among them: each is picked under some key, and one key always picks the same. */
  it("pick at random among the spaces around the raider", async () => {
    const picked = async (key: number): Promise<string> => {
      const id = await game({}, Buffer.alloc(32, key));
      await raider(id, "a1");
      await pass(id, DAY);
      return (await damage(id))[0]?.[0] ?? "";
    };
    const seen: string[] = [];
    for (let key = 0; key < 8; key += 1) {
      seen.push(await picked(key));
    }
    assert.deepEqual([...new Set(seen)].sort(), ["A_hold", "a1", "a2"]);
    assert.equal(await picked(3), seen[3]);
  });

  /** Guards travel: the step under way at the raid keeps its timing, and the next one has lost nearly all of the road's speed-up. */
  it("slow the steps started after the damage, not the one under way", async () => {
    const id = await game({ road_time_percent: 50, unit_seconds_per_hop: 600 });
    // Either space it can raid slows the second step.
    await raider(id, "a2");
    await pass(id, DAY - 150_000);
    const unitId = await soldier(id, "A_hold");
    await setUnitDestination(world, { gameId: id, unitId, destination: "a2" });
    await pass(id, 150_000);
    const during = (await view(id, 0)).units.own.find((unit) => unit.id === unitId);
    assert.equal(during?.travel?.arrivesAt, DAY + 150_000);
    await pass(id, 150_000);
    const after = (await view(id, 0)).units.own.find((unit) => unit.id === unitId);
    assert.deepEqual([after?.space, after?.travel?.arrivesAt], ["a1", DAY + 150_000 + 570_000]);
  });

  /** Guards that a condition stored while a space is damaged does not show until the repair, and is not lost. */
  it("cover a road condition stored meanwhile", async () => {
    const id = await game();
    await raider(id, "a2");
    await pass(id, DAY);
    await setRoadCondition(world, { gameId: id, between: ["a1", "a2"], condition: 40 });
    const onEdge = async (): Promise<number | undefined> =>
      (await view(id, 0)).map.edges.find((edge) => edge.from === "a1" && edge.to === "a2")?.road?.condition;
    assert.equal(await onEdge(), 10);
    await db.pool.query("DELETE FROM space_damage WHERE game_id = $1", [id]);
    assert.equal(await onEdge(), 40);
  });

  /** Guards protection: patrol and full intel on the target spare it, and the raider goes to the Soldier on it and fights. */
  it("attack the Soldier on a protected target instead", async () => {
    const id = await game();
    await soldier(id, "a1");
    await scout(id, "a1");
    const raiderId = await raider(id, "A_hold");
    await pass(id, DAY);
    assert.deepEqual(await damage(id), []);
    assert.equal(await raiderAt(id, raiderId), "a1");
    assert.deepEqual(await fights(id), ["a1"]);
    assert.deepEqual((await view(id, 0)).units.enemies, [{ id: raiderId, space: "a1", health: 1, maxHealth: 1, fighting: true }]);
  });

  /** Guards an attack on a Soldier whose own space is not at full intel: the fight starts all the same, its owner sees the raider, and a seat without sight of the space does not. */
  it("start the fight without full intel on the Soldier's space", async () => {
    const id = await game();
    await soldier(id, "a2");
    await scout(id, "A_hold");
    const raiderId = await raider(id, "A_hold");
    await spent(id, "A_hold");
    await pass(id, DAY);
    assert.deepEqual(await raided(id), []);
    assert.equal(await raiderAt(id, raiderId), "a2");
    assert.deepEqual(await fights(id), ["a2"]);
    assert.deepEqual((await view(id, 0)).units.enemies.map((enemy) => enemy.space), ["a2"]);
    assert.deepEqual((await view(id, 1)).units.enemies, []);
    const rounds = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'fight_round'", [id]);
    assert.equal(rounds.rowCount, 1);
  });

  /** Guards the last raid, due as the raider leaves: on a protected target it attacks the patrol, and the raider stays while the fight runs and leaves when it ends. */
  it("keep a raider whose last raid attacks a patrol until that fight ends", async () => {
    const id = await game();
    const raiderId = await raider(id, "A_hold");
    await pass(id, 2 * DAY);
    await db.pool.query("DELETE FROM space_damage WHERE game_id = $1", [id]);
    const unitId = await soldier(id, "a1");
    await scout(id, "a1");
    await pass(id, DAY);
    assert.deepEqual(await damage(id), []);
    assert.equal(await raiderAt(id, raiderId), "a1");
    await pass(id, DAY);
    assert.equal(await raiderAt(id, raiderId), "a1", "past its 3 days, still fighting");
    await qaRemoveUnit(world, id, unitId);
    assert.equal(await raiderAt(id, raiderId), undefined);
    assert.deepEqual(await fights(id), []);
  });

  /** Guards what does not protect: a patrol without intel, intel without a patrol, another seat's intel, and a wounded or moving Soldier. The space is damaged and the raider stays. */
  it("damage a space that is not both patrolled and at full intel by one seat", async () => {
    // Each returns how much game time it let pass itself, if any.
    const cases: Record<string, (id: string) => Promise<unknown>> = {
      "patrol without intel": (id) => soldier(id, "a1"),
      "intel without patrol": (id) => scout(id, "a1"),
      "another seat's intel": async (id) => [await soldier(id, "a1"), await scout(id, "a1", 1)],
      "a wounded Soldier": async (id) => {
        await scout(id, "a1");
        await soldier(id, "a1");
        await db.pool.query("UPDATE units SET damage = 1 WHERE game_id = $1 AND kind = 'soldier'", [id]);
      },
      "a moving Soldier": async (id) => {
        await scout(id, "a1");
        const unitId = await soldier(id, "a1");
        await pass(id, DAY - 1000);
        await setUnitDestination(world, { gameId: id, unitId, destination: "a2" });
        return DAY - 1000;
      },
    };
    for (const [name, arrange] of Object.entries(cases)) {
      const id = await game();
      const raiderId = await raider(id, "A_hold");
      await spent(id, "A_hold");
      const passed = await arrange(id);
      await pass(id, DAY - (typeof passed === "number" ? passed : 0));
      assert.deepEqual(await raided(id), ["a1"], name);
      assert.equal(await raiderAt(id, raiderId), "A_hold", name);
      assert.deepEqual(await fights(id), [], name);
    }
  });

  /** Guards the choice among protectors off the target: a random one, so each is picked under some key. */
  it("go to a random protector when none stands on the target", async () => {
    const seen = new Set<string | undefined>();
    for (let key = 0; key < 8; key += 1) {
      const id = await game({}, Buffer.alloc(32, key));
      await soldier(id, "A_hold");
      await soldier(id, "a2");
      // Full intel on A_hold and on the target a1, not on a2, so the raider there starts no fight by itself.
      await scout(id, "A_hold");
      const raiderId = await raider(id, "a2");
      await spent(id, "a2");
      await pass(id, DAY);
      assert.deepEqual(await raided(id), []);
      seen.add(await raiderAt(id, raiderId));
    }
    assert.deepEqual([...seen].sort(), ["A_hold", "a2"]);
  });

  /** Guards the designer's choice that each protecting space is as likely as another: a second Soldier in one of them changes no pick under any key. */
  it("pick the protecting space, however many Soldiers stand there", async () => {
    const picked = async (key: number, onHold: number): Promise<string | undefined> => {
      const id = await game({}, Buffer.alloc(32, key));
      for (let count = 0; count < onHold; count += 1) {
        await soldier(id, "A_hold");
      }
      await soldier(id, "a2");
      await scout(id, "A_hold");
      const raiderId = await raider(id, "a2");
      // Neither protector stands on the space left to raid, so the pick is drawn.
      await spent(id, "a2");
      await pass(id, DAY);
      return raiderAt(id, raiderId);
    };
    for (let key = 0; key < 8; key += 1) {
      assert.equal(await picked(key, 2), await picked(key, 1), `key ${String(key)}`);
    }
  });

  /** Guards the raider's own space (#441): protected, it starts a battle although the road it picked is not. */
  it("attack a Soldier protecting the raider's own space, though the raided space is unprotected", async () => {
    const id = await game();
    await soldier(id, "a1");
    // Full intel on hub and the spaces beside it: a2, not a1.
    await scout(id, "hub");
    const raiderId = await raider(id, "a2");
    await pass(id, DAY);
    assert.deepEqual(await damage(id), []);
    assert.equal(await raiderAt(id, raiderId), "a1");
    assert.deepEqual(await fights(id), ["a1"]);
  });

  /** Guards that a raid time counts with nothing to raid (#441): a protected raider still battles. */
  it("start a battle for a protected raider with no road to raid", async () => {
    const id = await game();
    await soldier(id, "a1");
    await scout(id, "hub");
    const raiderId = await raider(id, "a2");
    await db.pool.query("INSERT INTO space_damage VALUES ($1, 'a1', 'road', 0)", [id]);
    await pass(id, DAY);
    assert.equal(await raiderAt(id, raiderId), "a1");
    assert.deepEqual(await fights(id), ["a1"]);
    assert.deepEqual(await damage(id), [["a1", 0]]);
  });

  /** Guards that a protected raider never damages a road (#441): with its only protector in the King's land, nothing happens. */
  it("do nothing when a protected raider cannot reach its protector and the road is unprotected", async () => {
    const id = await game();
    await soldier(id, "hub");
    await scout(id, "hub");
    const raiderId = await raider(id, "a2");
    await pass(id, DAY);
    assert.equal(await raiderAt(id, raiderId), "a2");
    assert.deepEqual(await damage(id), []);
    assert.deepEqual(await fights(id), []);
  });

  /** Guards that an unreachable protector of the raider's own space leaves the raided space's protector to fight (#441). */
  it("attack the raided space's protector when the raider's own space's cannot be reached", async () => {
    const id = await game();
    await soldier(id, "hub");
    await scout(id, "hub");
    await soldier(id, "A_hold", 1);
    await scout(id, "A_hold", 1);
    const raiderId = await raider(id, "a2");
    await pass(id, DAY);
    assert.equal(await raiderAt(id, raiderId), "A_hold");
    assert.deepEqual(await fights(id), ["A_hold"]);
    assert.deepEqual(await damage(id), []);
  });

  /** Guards the designer's "where it stands" (#441): with both spaces protected, the raider's own space's Soldier is fought. */
  it("fight the protector of the raider's own space before that of the raided space", async () => {
    for (let key = 0; key < 4; key += 1) {
      const id = await game({}, Buffer.alloc(32, key));
      // Seat 0 protects a2, the raider's space, from a1. Seat 1 protects only the target a1, from A_hold.
      await soldier(id, "a1");
      await scout(id, "hub");
      await soldier(id, "A_hold", 1);
      await scout(id, "A_hold", 1);
      const raiderId = await raider(id, "a2");
      await pass(id, DAY);
      assert.equal(await raiderAt(id, raiderId), "a1", `key ${String(key)}`);
    }
  });

  /** Guards that protectors of the raider's own space are picked among at random, the one on the raided space no sooner. */
  it("pick among the protectors of the raider's own space, whichever stands on the raided space", async () => {
    const seen = new Set<string | undefined>();
    for (let key = 0; key < 8; key += 1) {
      const id = await game({}, Buffer.alloc(32, key));
      await soldier(id, "A_hold");
      await soldier(id, "a2");
      await scout(id, "A_hold");
      const raiderId = await raider(id, "a1");
      // Only A_hold is left to raid.
      await db.pool.query("INSERT INTO space_damage VALUES ($1, 'a2', 'road', 0)", [id]);
      await pass(id, DAY);
      seen.add(await raiderAt(id, raiderId));
    }
    assert.deepEqual([...seen].sort(), ["A_hold", "a2"]);
  });

  /**
   * Guards "on that space first" for the raider's own space (#441): a Soldier with it fights before one beside it. The
   * raid falls at the instant intel turns full, as the raider leaves; any earlier, the fight would have started by itself.
   */
  it("prefer the Soldier on the raider's own space", async () => {
    for (let key = 0; key < 8; key += 1) {
      const id = await game({ intel_rise_seconds: 72 * 3600 }, Buffer.alloc(32, key));
      await soldier(id, "a1");
      await soldier(id, "a2");
      await scout(id, "a1");
      const raiderId = await raider(id, "a1");
      await pass(id, 3 * DAY);
      assert.equal(await raiderAt(id, raiderId), "a1", `key ${String(key)}`);
      assert.deepEqual(await fights(id), ["a1"], `key ${String(key)}`);
    }
  });

  /** Guards that the Soldier on the target is preferred to another protector. */
  it("prefer the Soldier on the target", async () => {
    for (let key = 0; key < 4; key += 1) {
      const id = await game({}, Buffer.alloc(32, key));
      await soldier(id, "a2");
      await soldier(id, "a1");
      // Full intel on A_hold and on the target a1, not on a2, so the raider there starts no fight by itself.
      await scout(id, "A_hold");
      const raiderId = await raider(id, "a2");
      await spent(id, "a2");
      await pass(id, DAY);
      assert.equal(await raiderAt(id, raiderId), "a1");
    }
  });

  /** Guards the King's land: a raider never enters it, so with the only protector there nothing at all happens; another protector is attacked instead. */
  it("never follow a protector into the King's land", async () => {
    const attacked = async (other: boolean): Promise<[string | undefined, string[], number]> => {
      const id = await game();
      await soldier(id, "hub");
      await scout(id, "hub");
      if (other) {
        await soldier(id, "C_hold", 0);
      }
      const raiderId = await raider(id, "C_hold");
      await pass(id, DAY);
      return [await raiderAt(id, raiderId), await fights(id), (await damage(id)).length];
    };
    assert.deepEqual(await attacked(false), ["C_hold", [], 0]);
    assert.deepEqual(await attacked(true), ["C_hold", ["C_hold"], 0]);
  });

  /** Guards one raider to a space: with the only protector standing on a hidden raider, nothing happens: no damage, no move, no fight. */
  it("do nothing when the only protector's space holds another raider", async () => {
    const id = await game();
    await soldier(id, "a2");
    await scout(id, "A_hold");
    const first = await raider(id, "A_hold");
    await spent(id, "A_hold");
    await pass(id, 6 * HOUR);
    await raider(id, "a2");
    await pass(id, DAY - 6 * HOUR);
    assert.equal(await raiderAt(id, first), "A_hold");
    assert.deepEqual(await raided(id), []);
    assert.deepEqual(await fights(id), []);
  });

  /** Guards that a fighting Soldier protects nothing: of two raids at the same moment it stops only the first. */
  it("get past a Soldier that the first of two raiders has engaged", async () => {
    const id = await game();
    await soldier(id, "a1");
    await scout(id, "a1");
    const first = await raider(id, "A_hold");
    const second = await raider(id, "a2");
    await spent(id, "a2");
    await pass(id, DAY);
    assert.deepEqual([await raiderAt(id, first), await raiderAt(id, second)], ["a1", "a2"]);
    assert.deepEqual(await raided(id), ["a1"]);
  });

  /** Guards Must 1: a raider in a fight does not raid, at any of its raid times. */
  it("do not happen while the raider fights", async () => {
    const id = await game();
    await soldier(id, "a1");
    await scout(id, "a1");
    const raiderId = await raider(id, "a1");
    await pass(id, 3 * DAY);
    assert.deepEqual(await damage(id), []);
    assert.equal(await raiderAt(id, raiderId), "a1", "and it stays past its 3 days, fighting");
  });

  /** Guards that a removed raider takes its raids with it. */
  it("go with a removed raider", async () => {
    const id = await game();
    await qaRemoveUnit(world, id, await raider(id, "a2"));
    const queued = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind LIKE 'raider%'", [id]);
    assert.equal(queued.rowCount, 0);
  });
});
