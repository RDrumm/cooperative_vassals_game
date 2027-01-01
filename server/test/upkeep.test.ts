/**
 * Covers upkeep (#509, design MH-17 and MH-16): who pays what and when, how a short supply is paid, which unit is
 * disbanded and when, healing, what the warning says and what each seat is told. The map is a road
 * `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with seat 0's towns `a2` and `b2`; no seat starts with a unit. Nobody
 * hits in a fight, so one runs until a test ends it.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaRemoveUnit, qaSendWagon, qaSetIntel, qaSetSupply, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET, RulesetError, resolveRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { LossView, OwnUnitView, SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Rules keys to try, for what a random draw decides. */
const KEYS = [1, 2, 3, 4, 5, 6, 7, 8];

const towns = [["a2", "b2"], ["b1"], []];
const MAP: StoredMap = {
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, towns: towns[domain.seat] ?? [] })),
};

// For a test that needs `b2` out of seat 0's sight: a town's space is always in its owner's vision (#587).
const NO_B2_TOWN = withTowns(FIXTURE_MAP, [["a2"], ["b1"]]);

const RULES: Partial<Ruleset> = {
  ...FLAT_GROUND,
  wagon_seconds_per_hop: 600,
  soldier_health: 5,
  raid_interval_hours: 96,
  soldier_hit_percent: 0,
  raider_hit_percent: 0,
};

describe("upkeep settings", () => {
  /** Guards the placeholders (once a day; a Soldier 2 food and 1 gold, a Scout 1 and 1), that a cost may be nothing and that the interval may not. */
  it("are ruleset numbers", () => {
    const set = DEFAULT_RULESET;
    assert.deepEqual(
      [set.upkeep_interval_hours, set.upkeep_soldier_food, set.upkeep_soldier_gold, set.upkeep_scout_food, set.upkeep_scout_gold],
      [24, 2, 1, 1, 1],
    );
    assert.equal(resolveRuleset({ upkeep_scout_food: 0 }).upkeep_scout_food, 0);
    assert.throws(() => resolveRuleset({ upkeep_interval_hours: 0 }), RulesetError);
  });
});

describe("upkeep", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, key = 7, map: StoredMap = MAP): Promise<string> =>
    createGame(db.pool, wall, {
      map, seed: 1, sandbox: true, randomRaiders: false, upkeep: true, rulesKey: Buffer.alloc(32, key),
      ruleset: { ...RULES, ...ruleset },
    });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function view(id: string, seat = 0): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  const unit = (id: string, kind: UnitKind, space = "A_hold", seat = 0): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind, space });

  async function supply(id: string, food: number, gold: number, seat = 0): Promise<void> {
    await qaSetSupply(world, id, seat, "food", food);
    await qaSetSupply(world, id, seat, "gold", gold);
  }

  async function held(id: string, seat = 0): Promise<[number, number]> {
    const amounts = (await view(id, seat)).supply;
    const of = (good: string): number => amounts.find((one) => one.good === good)?.amount ?? -1;
    return [of("food"), of("gold")];
  }

  const own = async (id: string, seat = 0): Promise<OwnUnitView[]> => (await view(id, seat)).units.own;
  const unitIds = async (id: string, seat = 0): Promise<string[]> => (await own(id, seat)).map((one) => one.id).sort();
  const health = async (id: string, unitId: string): Promise<number | undefined> =>
    (await own(id)).find((one) => one.id === unitId)?.health;

  const disbanded = async (id: string, seat = 0): Promise<LossView[]> =>
    (await view(id, seat)).losses.filter((loss) => loss.disbanded !== undefined);

  async function wound(id: string, ...unitIdList: string[]): Promise<void> {
    await db.pool.query("UPDATE units SET damage = 2 WHERE game_id = $1 AND id = ANY($2)", [id, unitIdList]);
  }

  /**
   * A unit at seat 0's hold with an id set by `key` and `n`, for tests of a random draw: it picks by place in id order,
   * so with the ids the server makes, which unit a key picks would change from run to run.
   */
  async function numbered(id: string, kind: UnitKind, key: number, n: number): Promise<string> {
    const fixed = `00000000-0000-4000-8000-${String(key * 100 + n).padStart(12, "0")}`;
    await db.pool.query("UPDATE units SET id = $3 WHERE game_id = $1 AND id = $2", [id, await unit(id, kind), fixed]);
    return fixed;
  }

  /** A Soldier of seat 0 at `space` in a running fight. */
  async function fighter(id: string, space: string): Promise<{ soldierId: string; raiderId: string }> {
    const soldierId = await unit(id, "soldier", space);
    const raiderId = (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;
    await qaSetIntel(world, id, 0, space, 100);
    return { soldierId, raiderId };
  }

  async function debts(id: string): Promise<number> {
    const rows = await db.pool.query("SELECT 1 FROM upkeep_debts WHERE game_id = $1", [id]);
    return rows.rows.length;
  }

  /** Guards Must 1: every seat pays for its Scouts and Soldiers at the same moment, once each interval, and Builders and Wagons cost nothing. */
  it("is paid from each seat's supply at every interval", async () => {
    const id = await game();
    await unit(id, "soldier");
    await unit(id, "scout");
    await unit(id, "scout", "B_hold", 1);
    await qaSendWagon(world, id, { seat: 0, from: "a2", to: "b2", cargo: [] });
    await pass(id, DAY - 1);
    assert.deepEqual([await held(id), await held(id, 1)], [[20, 20], [20, 20]]);
    await pass(id, 1);
    assert.deepEqual([await held(id), await held(id, 1), await held(id, 2)], [[17, 18], [19, 19], [20, 20]]);
    await pass(id, DAY);
    assert.deepEqual([await held(id), await held(id, 1)], [[14, 16], [18, 18]]);
    assert.deepEqual(await disbanded(id), []);
  });

  /** Guards the shortfall of food alone: one unit goes at once, its owner alone is told which, where, when and why, and the rest are paid. */
  it("disbands one unit when food is short", async () => {
    const id = await game();
    const units = [await unit(id, "soldier"), await unit(id, "soldier"), await unit(id, "scout", "a1")];
    await supply(id, 4, 20);
    await pass(id, DAY);
    const [gone, ...more] = await disbanded(id);
    assert.deepEqual(more, []);
    assert.ok(gone !== undefined && units.includes(gone.unitId));
    assert.deepEqual([gone.lostAt, gone.disbanded], [DAY, { missing: ["food"] }]);
    assert.equal(gone.space, gone.kind === "scout" ? "a1" : "A_hold");
    assert.deepEqual(await unitIds(id), units.filter((one) => one !== gone.unitId).sort());
    assert.deepEqual(await held(id), gone.kind === "scout" ? [0, 18] : [1, 18]);
    for (const seat of [1, 2]) {
      assert.deepEqual((await view(id, seat)).losses, []);
    }
  });

  /** Guards the shortfall of gold alone, and of both goods: still one unit for the shortfall, naming what ran short. */
  it("disbands one unit when gold is short, and one when both are", async () => {
    for (const [food, gold, missing] of [[20, 1, ["gold"]], [0, 0, ["gold", "food"]]] as const) {
      const id = await game();
      await unit(id, "soldier");
      await unit(id, "soldier");
      await supply(id, food, gold);
      await pass(id, DAY);
      assert.deepEqual((await disbanded(id)).map((loss) => loss.disbanded), [{ missing: [...missing] }]);
      assert.equal((await own(id)).length, 1);
      // The one left was paid where the supply held both its goods, and took neither where it did not.
      assert.deepEqual(await held(id), food === 0 ? [0, 0] : [18, 0]);
    }
  });

  /** Guards who can be chosen: only a unit whose upkeep takes a short good, and among those any of them. */
  it("chooses at random among the units that take a short good", async () => {
    const chosen = new Set<number>();
    for (const key of KEYS) {
      const id = await game({ upkeep_scout_food: 0 }, key);
      const soldiers: string[] = [];
      for (const n of [1, 2, 3]) {
        soldiers.push(await numbered(id, "soldier", key, n));
      }
      await numbered(id, "scout", key, 4);
      await supply(id, 0, 20);
      await pass(id, DAY);
      const [gone] = await disbanded(id);
      assert.equal(gone?.kind, "soldier", `key ${String(key)}`);
      chosen.add(soldiers.indexOf(gone.unitId));
    }
    assert.ok(chosen.size > 1);
  });

  /** Guards the order of a short supply: the unit goes first, healthy ones are paid before wounded ones, a unit takes both goods or none, and only a paid one heals. */
  it("pays the healthy before the wounded, all of a unit's goods or none", async () => {
    const seen = new Set<boolean>();
    for (const key of KEYS) {
      const id = await game({}, key);
      const healthy = await numbered(id, "soldier", key, 1);
      const wounded = [await numbered(id, "soldier", key, 2), await numbered(id, "soldier", key, 3)];
      await wound(id, ...wounded);
      await supply(id, 3, 10);
      await pass(id, DAY);
      // One goes, and the food left covers one of the two that stay: its gold alone is taken.
      assert.deepEqual(await held(id), [1, 9], `key ${String(key)}`);
      const healthyStays = (await unitIds(id)).includes(healthy);
      const healed = (await Promise.all(wounded.map((one) => health(id, one)))).filter((value) => value === 4);
      assert.equal(healed.length, healthyStays ? 0 : 1, `key ${String(key)}`);
      seen.add(healthyStays);
    }
    assert.equal(seen.size, 2);
  });

  /** Guards that the disbanded unit's share goes to the others: a wounded Soldier left behind is paid and heals. */
  it("heals the wounded that the disbanded unit's share pays for", async () => {
    const id = await game();
    const both = [await unit(id, "soldier"), await unit(id, "soldier")];
    await wound(id, ...both);
    await supply(id, 2, 1);
    await pass(id, DAY);
    assert.deepEqual((await own(id)).map((one) => one.health), [4]);
    assert.deepEqual(await held(id), [0, 0]);
  });

  /** Guards healing over days: 1 health at each upkeep while paid, up to full, and none once the supply runs out. */
  it("heals a paid Soldier by one at each upkeep", async () => {
    const id = await game();
    const soldierId = await unit(id, "soldier");
    await wound(id, soldierId);
    await pass(id, DAY);
    assert.equal(await health(id, soldierId), 4);
    await pass(id, DAY);
    assert.equal(await health(id, soldierId), 5);
    await pass(id, DAY);
    assert.equal(await health(id, soldierId), 5);
  });

  /** Guards the designer's answer on frozen seats: a kicked seat pays and loses units like any other. */
  it("goes on in a frozen seat", async () => {
    const id = await game();
    await unit(id, "soldier", "B_hold", 1);
    await db.pool.query("UPDATE seats SET frozen_reason = 'vote' WHERE game_id = $1 AND index = 1", [id]);
    assert.deepEqual((await view(id)).frozenSeats.map((one) => one.seat), [1]);
    await pass(id, DAY);
    assert.deepEqual(await held(id, 1), [18, 19]);
    await supply(id, 0, 0, 1);
    await pass(id, DAY);
    assert.deepEqual(await unitIds(id, 1), []);
  });

  /** Guards that a unit on the road can be disbanded, and its arrival is dropped with it. */
  it("disbands a unit on the road", async () => {
    const id = await game();
    await pass(id, DAY - MIN);
    const scout = await unit(id, "scout");
    await setUnitDestination(world, { gameId: id, unitId: scout, destination: "b1" });
    await supply(id, 0, 0);
    await pass(id, MIN);
    assert.deepEqual((await disbanded(id)).map((loss) => [loss.unitId, loss.space]), [[scout, "A_hold"]]);
    await pass(id, HOUR);
    assert.deepEqual(await unitIds(id), []);
  });

  /** Guards that a disbanded Soldier stops protecting at once: what it guarded from a raider is lost as if it had left. */
  it("leaves the unprotected to the raider", async () => {
    const id = await game();
    await unit(id, "soldier");
    const raiderId = (await qaSpawnUnit(world, id, { kind: "enemy", space: "c1" })).unitId;
    await db.pool.query("UPDATE enemies SET space = 'A_hold' WHERE id = $1", [raiderId]);
    await supply(id, 0, 0);
    await pass(id, DAY);
    const kinds = (await view(id)).losses.map((loss) => loss.kind);
    assert.ok(kinds.includes("soldier") && kinds.includes("builder"), kinds.join());
  });

  /** Guards that a fighting Soldier is never chosen while another unit qualifies, a Scout beside the fight included. */
  it("spares a fighting Soldier while another unit qualifies", async () => {
    for (const key of KEYS) {
      const id = await game({}, key);
      const { soldierId } = await fighter(id, "a2");
      const scout = await unit(id, "scout", "a2");
      await supply(id, 0, 0);
      await pass(id, DAY);
      assert.deepEqual((await disbanded(id)).map((loss) => loss.unitId), [scout]);
      assert.deepEqual(await unitIds(id), [soldierId]);
      assert.equal(await debts(id), 0);
    }
  });

  /** Guards the owed disbanding: nobody goes while all fight; the Soldier goes as its fight ends, though goods have come and another unit is free. */
  it("disbands a fighting Soldier when its fight is over", async () => {
    // Over several keys, so a draw that could also pick the free unit would show.
    for (const key of KEYS) {
      const id = await game({}, key);
      const { soldierId, raiderId } = await fighter(id, "a2");
      await supply(id, 0, 0);
      await pass(id, DAY);
      assert.deepEqual([await unitIds(id), await debts(id)], [[soldierId], 1]);
      await supply(id, 50, 50);
      const later = await unit(id, "soldier");
      await pass(id, HOUR);
      assert.deepEqual(await disbanded(id), []);
      await qaRemoveUnit(world, id, raiderId);
      await settle(world, id);
      assert.deepEqual(await disbanded(id), [
        { unitId: soldierId, kind: "soldier", space: "a2", lostAt: DAY + HOUR, disbanded: { missing: ["gold", "food"] } },
      ]);
      assert.deepEqual([await unitIds(id), await debts(id)], [[later], 0]);
    
    }
  });

  /** Guards that of several owed Soldiers only the first out of its fight goes. */
  it("disbands only the first owed Soldier to come out", async () => {
    const id = await game();
    const first = await fighter(id, "a2");
    const second = await fighter(id, "b2");
    await supply(id, 0, 0);
    await pass(id, DAY);
    await qaRemoveUnit(world, id, second.raiderId);
    await settle(world, id);
    assert.deepEqual((await disbanded(id)).map((loss) => loss.unitId), [second.soldierId]);
    await qaRemoveUnit(world, id, first.raiderId);
    await settle(world, id);
    assert.deepEqual(await unitIds(id), [first.soldierId]);
  });

  /** Guards the lapse: when every owed unit dies, no other unit pays for it. */
  it("lets the debt lapse when the owed units die", async () => {
    const id = await game();
    const { soldierId } = await fighter(id, "a2");
    await supply(id, 0, 0);
    await pass(id, DAY);
    const later = await unit(id, "scout");
    await qaRemoveUnit(world, id, soldierId);
    await settle(world, id);
    assert.deepEqual([await unitIds(id), await debts(id), await disbanded(id)], [[later], 0, []]);
  });

  /** Guards that the next upkeep decides afresh: paid in full then, the debt is gone and the fight's end costs nothing. */
  it("drops the debt at the next upkeep", async () => {
    const id = await game();
    const { soldierId, raiderId } = await fighter(id, "a2");
    await supply(id, 0, 0);
    await pass(id, DAY);
    await supply(id, 50, 50);
    await pass(id, DAY);
    assert.equal(await debts(id), 0);
    await qaRemoveUnit(world, id, raiderId);
    await settle(world, id);
    assert.deepEqual(await unitIds(id), [soldierId]);
  });

  /** Seat 0 or 1 sends a message to the other, whose bearer takes 10 minutes a hop along the road. */
  async function send(id: string, fromSeat: number): Promise<void> {
    await sendMessage(world, { gameId: id, fromSeat, toSeat: 1 - fromSeat, body: "hi", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
  }

  const bearerPlaces = async (id: string, seat: number): Promise<(string | null)[]> =>
    (await view(id, seat)).losses.filter((loss) => loss.kind === "bearer").map((loss) => loss.space);

  /** Guards that a disbanded Soldier gives no sight of a bearer that died in the same instant, before it went. */
  it("tells no place of a bearer only the disbanded unit saw die", async () => {
    const id = await game({ vision_radius_hops: 1 }, 7, NO_B2_TOWN);
    const { soldierId, raiderId } = await fighter(id, "b1");
    await supply(id, 0, 0);
    await pass(id, DAY);
    await send(id, 0);
    await pass(id, 40 * MIN);
    // In one instant: the bearer walking through `b2` dies, then the fight ends and the owed Soldier goes.
    await qaSpawnUnit(world, id, { kind: "enemy", space: "b2" });
    await qaRemoveUnit(world, id, raiderId);
    await settle(world, id);
    assert.deepEqual((await disbanded(id)).map((loss) => loss.unitId), [soldierId]);
    assert.deepEqual(await bearerPlaces(id, 0), [null]);
  });

  /** Guards the same between seats in one upkeep: seat 0's Soldier goes and leaves seat 1's bearer to the raider, then seat 1's Scout, its only sight of the place, goes. */
  it("tells no place when one upkeep disbands the protector and then the only sight", async () => {
    const id = await game({ vision_radius_hops: 1 }, 7, NO_B2_TOWN);
    await unit(id, "soldier", "b2");
    await pass(id, DAY - 25 * MIN);
    await send(id, 1);
    await pass(id, 20 * MIN);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "b2" });
    await unit(id, "scout", "hub", 1);
    await supply(id, 0, 0);
    await supply(id, 0, 0, 1);
    assert.deepEqual(await bearerPlaces(id, 1), []);
    await pass(id, 5 * MIN);
    assert.equal((await disbanded(id)).length, 1);
    assert.equal((await disbanded(id, 1)).length, 1);
    assert.deepEqual(await bearerPlaces(id, 1), [null]);
  });

  /** Guards that an owed disbanding moves the shared revision no further than the fight's end it comes with: by 1. */
  it("moves the revision by one when an owed disbanding follows a fight", async () => {
    const id = await game({ soldier_hit_percent: 100 });
    await pass(id, DAY - 30 * MIN);
    await fighter(id, "a2");
    await supply(id, 0, 0);
    await pass(id, 30 * MIN);
    assert.equal(await debts(id), 1);
    const before = (await view(id)).revision;
    // The first round, an hour after the fight began, destroys the raider.
    await pass(id, 30 * MIN);
    assert.equal((await disbanded(id)).length, 1);
    assert.equal((await view(id)).revision, before + 1);
  });

  /** Guards Must 4: the next upkeep, its cost and what the supply alone lacks of each good, and nothing lacking when it covers it. */
  it("warns of what the supply does not cover", async () => {
    const id = await game();
    assert.deepEqual((await view(id)).upkeep, { nextAt: DAY, cost: [], short: [], arriving: [] });
    await unit(id, "soldier");
    await unit(id, "scout");
    const cost = [{ good: "gold", amount: 2 }, { good: "food", amount: 3 }];
    assert.deepEqual((await view(id)).upkeep, { nextAt: DAY, cost, short: [], arriving: [] });
    await supply(id, 1, 20);
    assert.deepEqual((await view(id)).upkeep.short, [{ good: "food", amount: 2 }]);
    await supply(id, 3, 0);
    assert.deepEqual((await view(id)).upkeep.short, [{ good: "gold", amount: 2 }]);
    await supply(id, 0, 1);
    assert.deepEqual((await view(id)).upkeep.short, [{ good: "gold", amount: 1 }, { good: "food", amount: 3 }]);
    await pass(id, DAY);
    assert.equal((await view(id)).upkeep.nextAt, 2 * DAY);
  });

  /** Guards a Wagon still on its way: the warning names what it brings in time, but stays, and the shortfall at the upkeep counts the supply alone. */
  it("names what Wagons should bring in time, and does not count it", async () => {
    // The Wagons start in sight, as only those count (#586).
    const id = await game({ vision_radius_hops: 9 });
    await unit(id, "soldier");
    await supply(id, 0, 20);
    await supply(id, 0, 20, 1);
    await pass(id, DAY - 45 * MIN);
    const food = [{ good: "food" as const, amount: 9 }];
    // Four hops to the hold: one in time, then one due at the moment itself and one to a town.
    await qaSendWagon(world, id, { seat: 0, from: "b2", to: "A_hold", cargo: food });
    await pass(id, 5 * MIN);
    await qaSendWagon(world, id, { seat: 0, from: "b2", to: "A_hold", cargo: food });
    await qaSendWagon(world, id, { seat: 0, from: "a2", to: "b2", cargo: food });
    const warned = (await view(id)).upkeep;
    assert.deepEqual(warned.short, [{ good: "food", amount: 2 }]);
    assert.deepEqual(warned.arriving, food);
    assert.deepEqual((await view(id, 1)).upkeep, { nextAt: DAY, cost: [], short: [], arriving: [] });

    const late = await game({ vision_radius_hops: 9 });
    await unit(late, "soldier");
    await supply(late, 0, 20);
    await pass(late, DAY - 30 * MIN);
    await qaSendWagon(world, late, { seat: 0, from: "b2", to: "A_hold", cargo: food });
    assert.deepEqual((await view(late)).upkeep.arriving, []);
    await pass(late, 30 * MIN);
    assert.deepEqual((await disbanded(late)).map((loss) => loss.disbanded), [{ missing: ["food"] }]);
    assert.deepEqual(await held(late), [0, 20]);
  });

  /** Guards that a game without random moments has no next upkeep to show. */
  it("has no next upkeep where none is queued", async () => {
    const id = await createGame(db.pool, wall, { map: MAP, seed: 1, sandbox: true, randomRaiders: false });
    assert.equal((await view(id)).upkeep.nextAt, null);
  });
});
