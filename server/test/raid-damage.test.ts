/**
 * Covers raids on towns, buildings and build sites (#507, design MH-15): what one raid does to a space, what is taken
 * and who is told, how damage slows and stops refining and production, who repairs what and in which order, and how a
 * fishery is protected from its bank. The map is a road from seat 0's hold `0,0` through its town `1,0`, its starting
 * farm `2,0` and `3,0` to seat 1's town `5,0` and hold `6,0`; `3,-1` is a lake beside `2,0` and `3,0`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { addRepair, removeBuilding, resumeJob } from "../src/world/builders.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { damageSpace } from "../src/world/damage.ts";
import type { Hit } from "../src/world/damage.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaRaid, qaRemoveUnit, qaSetIntel, qaSpawnUnit, qaStockTown } from "../src/world/qa.ts";
import { resolveRuleset, RulesetError } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { storedMapOf, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const HOP = 5 * MIN;

const LINE = ["0,0", "1,0", "2,0", "3,0", "4,0", "5,0", "6,0"];
const hex = (space: string): { q: number; r: number } => {
  const [q, r] = space.split(",").map(Number) as [number, number];
  return { q, r };
};
const MAP = withTowns(
  storedMapOf(
    Object.fromEntries([...LINE, "3,-1"].map((space) => [space, hex(space)])),
    { "3,-1": "lake" },
    LINE.slice(1).map((space, at) => [LINE[at] as string, space, 100] as const),
    ["0,0", "6,0"],
  ),
  [["1,0"], ["5,0"]],
);

describe("raid damage settings", () => {
  /** Guards the designer's two raids, and the range of the portion a raid takes. */
  it("take 2 raids and a share of 0 to 100 percent", () => {
    assert.equal(resolveRuleset({}).raid_damage_steps, 2);
    assert.throws(() => resolveRuleset({ raid_damage_steps: 0 }), RulesetError);
    assert.throws(() => resolveRuleset({ raid_take_percent: 101 }), RulesetError);
    assert.equal(resolveRuleset({ raid_take_percent: 0 }).raid_take_percent, 0);
  });
});

describe("raid damage to towns, buildings and sites", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, key = 7, clock = false): Promise<string> =>
    createGame(db.pool, wall, {
      map: MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      startingFarm: true,
      townClock: clock,
      rulesKey: Buffer.alloc(32, key),
      ruleset: {
        ...FLAT_GROUND, builder_seconds_per_hop: 300, raid_interval_hours: 96, soldier_hit_percent: 0,
        raider_hit_percent: 0, town_request_start_hours: 0, ...ruleset,
      },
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

  /** Damages and robs a space with no raider, as a raid on it does. */
  const hit = (id: string, space: string): Promise<Hit[]> =>
    runCommand<Hit[] | null>(world, id, async ({ client, game: found, map, now }) => {
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      const value = await damageSpace(client, { gameId: id, config: found.config, map, now, schedule }, space);
      return { value, changed: value.length > 0 };
    }).then((hits) => hits ?? []);

  const put = async (id: string, kind: string, place: string, good: string, amount: number): Promise<void> => {
    await db.pool.query(
      `INSERT INTO stores (game_id, place_kind, place_id, good, amount) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (game_id, place_kind, place_id, good) DO UPDATE SET amount = $5`,
      [id, kind, place, good, amount],
    );
  };

  async function held(id: string, kind: string, place: string, good: string): Promise<number> {
    const rows = await db.pool.query<{ amount: number }>(
      "SELECT amount FROM stores WHERE game_id = $1 AND place_kind = $2 AND place_id = $3 AND good = $4",
      [id, kind, place, good],
    );
    return rows.rows[0]?.amount ?? 0;
  }

  async function levels(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ space: string; kind: string; level: number }>(
      "SELECT space, kind, level FROM space_damage WHERE game_id = $1 ORDER BY space, kind",
      [id],
    );
    return rows.rows.map((row) => `${row.space} ${row.kind} ${String(row.level)}`);
  }

  async function building(id: string, space: string, options: { seat?: number; kind?: string; access?: string; built?: boolean; revealed?: boolean } = {}): Promise<string> {
    const { seat = 0, kind = "quarry", access = space, built = true, revealed = built } = options;
    const made = await db.pool.query<{ id: string }>(
      `INSERT INTO buildings (game_id, seat, kind, space, access, built, revealed)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [id, seat, kind, space, access, built, revealed],
    );
    return (made.rows[0] as { id: string }).id;
  }

  const repair = (id: string, space: string, seat = 0): Promise<{ jobId: string }> =>
    addRepair(world, { gameId: id, seat, accountId: NO_PLAYER, space, idempotencyKey: randomUUID() });

  const code = (expected: string) => (error: unknown): boolean => (error as { code?: string }).code === expected;

  /**
   * Guards one raid on a town's space: the road and the town are both hit, a share of each store is taken rounded up,
   * and only the owner is told what, where and when, while every seat sees the damage.
   */
  it("damages and robs a town and its road, telling only the owner what was taken", async () => {
    const id = await game();
    await put(id, "town", "1,0", "gold", 10);
    await put(id, "town", "1,0", "stone", 1);
    await put(id, "refinery", "1,0", "stone", 8);
    await put(id, "hold", "0,0", "gold", 33);
    const hits = await hit(id, "1,0");
    const taken = [{ good: "stone", amount: 3 }, { good: "gold", amount: 3 }];
    assert.deepEqual(hits, [
      { kind: "road", seat: null, level: 1, taken: [] },
      { kind: "town", seat: 0, level: 1, taken },
    ]);
    assert.equal(await held(id, "town", "1,0", "gold"), 7);
    assert.equal(await held(id, "hold", "0,0", "gold"), 33);
    const owner = await view(id, 0);
    assert.deepEqual(
      owner.losses.map(({ kind, from, space, lostAt, cargo }) => ({ kind, from, space, lostAt, cargo })),
      [{ kind: "raid", from: "town", space: "1,0", lostAt: owner.serverTime, cargo: taken }],
    );
    const other = await view(id, 1);
    assert.deepEqual(other.losses, []);
    for (const seen of [owner, other]) {
      assert.deepEqual(seen.map.damaged, ["1,0"]);
      assert.deepEqual(seen.map.damagedPlaces, [{ space: "1,0", kind: "town", level: 1, maxLevel: 2 }]);
    }
  });

  /**
   * Guards full damage: the second raid stops the town, a third only takes goods and keeps it, and with nothing stored
   * the space is no target at all.
   */
  it("goes on robbing a fully damaged town while it stores goods, and then leaves it", async () => {
    const id = await game();
    await put(id, "town", "1,0", "gold", 4);
    await hit(id, "1,0");
    await hit(id, "1,0");
    assert.deepEqual(await levels(id), ["1,0 road 1", "1,0 town 2"]);
    assert.deepEqual(await hit(id, "1,0"), [{ kind: "town", seat: 0, level: null, taken: [{ good: "gold", amount: 1 }] }]);
    await put(id, "town", "1,0", "gold", 0);
    assert.deepEqual(await hit(id, "1,0"), []);
    assert.equal((await view(id)).losses.length, 3);
  });

  /**
   * Guards the one rounding of a town's good over its pool and line storage: 10 in the line and 1 in the pool lose 3,
   * the pool's first, not 1 and 3.
   */
  it("rounds a town's share once over the pool and the line storage", async () => {
    const id = await game();
    await put(id, "town", "1,0", "stone", 1);
    await put(id, "refinery", "1,0", "stone", 10);
    const hits = await hit(id, "1,0");
    assert.deepEqual(hits.find((one) => one.kind === "town")?.taken, [{ good: "stone", amount: 3 }]);
    assert.equal(await held(id, "town", "1,0", "stone"), 0);
    // 8 are left, one of which the line has just started on.
    assert.equal(await held(id, "refinery", "1,0", "stone"), 7);
  });

  /** Guards damage being for refining only: a fully damaged town still makes gold and its Wagon leaves with it. */
  it("still makes gold and sends the Wagons of a fully damaged town", async () => {
    const id = await game({ raid_take_percent: 0 }, 7, true);
    await hit(id, "1,0");
    await hit(id, "1,0");
    // The population's gold comes at its own moments, so take the Wagons one by one until one carries some.
    let gold: number[] = [];
    for (let turn = 0; turn < 4 && gold.length === 0; turn += 1) {
      await db.pool.query("DELETE FROM wagons WHERE game_id = $1", [id]);
      const seen = await view(id);
      await pass(id, (seen.towns[0]?.nextWagonAt as number) - seen.serverTime);
      const sent = await db.pool.query<{ amount: number }>(
        `SELECT s.amount FROM wagons w JOIN stores s ON s.game_id = w.game_id AND s.place_id = w.id::text
         WHERE w.game_id = $1 AND w.space = '1,0' AND w.seat = 0 AND s.good = 'gold'`,
        [id],
      );
      gold = sent.rows.map((row) => row.amount);
    }
    assert.deepEqual(gold, [resolveRuleset({}).town_gold_per_step]);
    assert.ok((await levels(id)).includes("1,0 town 2"), "still fully damaged");
  });

  /** Guards the unclaimed town: a town no seat owns has no damage, only the road on its space. */
  it("hits only the road of an unclaimed town", async () => {
    const id = await game();
    await db.pool.query("DELETE FROM towns WHERE game_id = $1 AND space = '5,0'", [id]);
    assert.deepEqual((await hit(id, "5,0")).map((one) => one.kind), ["road"]);
  });

  /** Guards the King's land for a caller with no raider: nothing there is damaged or taken, road or stores. */
  it("does nothing to the King's land, whoever calls", async () => {
    const id = await createGame(db.pool, wall, {
      map: { ...MAP, market: "1,0", capital: ["1,0"] }, seed: 1, sandbox: true, randomRaiders: false,
    });
    await put(id, "town", "1,0", "gold", 8);
    assert.deepEqual(await hit(id, "1,0"), []);
    assert.equal(await held(id, "town", "1,0", "gold"), 8);
    assert.deepEqual(await levels(id), []);
  });

  /**
   * Guards buildings: damage halves and then stops what one sends, rounded up, never takes anything, and removing it
   * takes its damage with it.
   */
  it("slows and stops a building, and forgets its damage when it is removed", async () => {
    const id = await game({ building_output_amount: 3 }, 7, true);
    const sent = async (): Promise<number[]> => {
      await db.pool.query("DELETE FROM wagons WHERE game_id = $1", [id]);
      const seen = await view(id);
      await pass(id, (seen.towns[0]?.nextWagonAt as number) - seen.serverTime);
      const rows = await db.pool.query<{ amount: number }>(
        `SELECT s.amount FROM wagons w JOIN stores s ON s.game_id = w.game_id AND s.place_id = w.id::text
         WHERE w.game_id = $1 AND w.space = '2,0' AND w.seat = 0`,
        [id],
      );
      return rows.rows.map((row) => row.amount);
    };
    assert.deepEqual(await sent(), [3]);
    assert.deepEqual((await hit(id, "2,0")).map((one) => [one.kind, one.level, one.taken]), [["road", 1, []], ["building", 1, []]]);
    assert.equal((await view(id)).buildings.own[0]?.built, true);
    assert.deepEqual(await sent(), [2]);
    await hit(id, "2,0");
    assert.deepEqual(await sent(), []);
    assert.deepEqual(await hit(id, "2,0"), [], "fully damaged with nothing stored is no target");
    await removeBuilding(world, { gameId: id, seat: 0, accountId: NO_PLAYER, space: "2,0" });
    assert.deepEqual(await levels(id), ["2,0 road 1"]);
  });

  /**
   * Guards build sites: a raid takes a share of what arrived, never damages the site, also before anyone else can see
   * it, and an empty site is no target. What was taken is missing again, so the hold sends it.
   */
  it("robs a build site, also one only its owner knows of, without damaging it", async () => {
    const id = await game();
    const site = await building(id, "3,-1", { built: false, revealed: false, kind: "fishery", access: "3,0" });
    assert.deepEqual(await hit(id, "3,-1"), []);
    await put(id, "site", site, "wood", 10);
    assert.deepEqual(await hit(id, "3,-1"), [{ kind: "site", seat: 0, level: null, taken: [{ good: "wood", amount: 3 }] }]);
    assert.equal(await held(id, "site", site, "wood"), 7);
    assert.deepEqual(await levels(id), []);
    const owner = await view(id);
    assert.deepEqual(owner.losses.map((loss) => [loss.from, loss.space]), [["site", "3,-1"]]);
    const own = owner.buildings.own.find((one) => one.space === "3,-1");
    assert.deepEqual(own?.arrived, [{ good: "wood", amount: 7 }]);
    const other = await view(id, 1);
    assert.deepEqual([other.losses, other.buildings.others.filter((one) => one.space === "3,-1")], [[], []]);
    assert.deepEqual(other.map.damagedPlaces, []);
  });

  /**
   * Guards a site's progress: what was built stays, and the count stops where the materials left no longer reach.
   */
  it("keeps a site's progress and stops the work past its materials", async () => {
    const id = await game({ building_build_hours: 10 });
    const site = await building(id, "3,0", { built: false, revealed: true });
    await db.pool.query("UPDATE buildings SET work_done_ms = $2 WHERE id = $1", [site, 9 * HOUR]);
    await put(id, "site", site, "wood", 10);
    await hit(id, "3,0");
    assert.equal(await held(id, "site", site, "wood"), 7);
    const rows = await db.pool.query<{ work_done_ms: string; counted_at: string | null }>(
      "SELECT work_done_ms, counted_at FROM buildings WHERE id = $1",
      [site],
    );
    assert.deepEqual(rows.rows, [{ work_done_ms: String(9 * HOUR), counted_at: null }]);
  });

  /**
   * Guards a piece a town is refining: at half damage its remaining time doubles, at full it stands still, a new piece
   * does not start, and after repair it carries on with nothing lost. A repair back to whole lets the lines start.
   */
  it("slows, freezes and resumes what a town is refining", async () => {
    const id = await game({ town_refine_hours: 4, raid_take_percent: 0, repair_hours: 4 });
    await qaStockTown(world, id, 0, "1,0", [{ good: "stone", amount: 3 }]);
    const line = async (): Promise<{ done_at: string | null; left_ms: string | null }> =>
      (await db.pool.query<{ done_at: string | null; left_ms: string | null }>(
        "SELECT done_at, left_ms FROM town_lines WHERE game_id = $1 AND space = '1,0' AND good = 'stone'",
        [id],
      )).rows[0] as { done_at: string | null; left_ms: string | null };
    await pass(id, HOUR);
    const now = (await view(id)).serverTime;
    assert.equal(Number((await line()).done_at), now + 3 * HOUR);
    await hit(id, "1,0");
    assert.equal(Number((await line()).done_at), now + 6 * HOUR);
    await pass(id, 2 * HOUR);
    await hit(id, "1,0");
    assert.deepEqual(await line(), { done_at: null, left_ms: String(2 * HOUR) });
    await pass(id, 30 * HOUR);
    assert.equal(await held(id, "town", "1,0", "cut_stone"), 0);
    // Repaired: the Builder walks one hop and takes 4 hours.
    await repair(id, "1,0");
    await pass(id, HOP + 4 * HOUR);
    const repaired = (await view(id)).serverTime;
    assert.deepEqual(await levels(id), ["1,0 road 1"]);
    assert.equal(Number((await line()).done_at), repaired + 2 * HOUR);
    await pass(id, 2 * HOUR);
    assert.equal(Number((await line()).done_at), repaired + 6 * HOUR, "the next piece takes the whole time");
  });

  /**
   * Guards who repairs what and in which order: the owner's Builder takes the town first and then the road, 4 hours
   * each, while another seat may not repair the town but works on the road beside it.
   */
  it("repairs the town before the road, 4 hours each, and only for its owner", async () => {
    const id = await game();
    await hit(id, "5,0");
    await assert.rejects(repair(id, "1,0"), code("not_damaged"));
    await hit(id, "1,0");
    await db.pool.query("DELETE FROM space_damage WHERE game_id = $1 AND space = '5,0'", [id]);
    await repair(id, "1,0");
    await pass(id, HOP);
    const started = (await view(id)).serverTime;
    assert.deepEqual((await view(id)).units.builders[0]?.repair, { space: "1,0", doneAt: started + 4 * HOUR });
    await pass(id, 4 * HOUR);
    assert.deepEqual(await levels(id), ["1,0 road 1"]);
    await pass(id, 4 * HOUR - 1);
    assert.deepEqual(await levels(id), ["1,0 road 1"]);
    await pass(id, 1);
    assert.deepEqual(await levels(id), []);
    assert.deepEqual((await view(id)).builds, []);
  });

  /** Guards one space at a time: a neighbour's town and road are both done before a neighbour damaged in between. */
  it("finishes a neighbour's town and road before the next neighbour", async () => {
    const id = await game();
    await db.pool.query(
      `INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, '2,0', 'road', 0), ($1, '1,0', 'town', 1),
         ($1, '3,0', 'road', 2), ($1, '1,0', 'road', 3)`,
      [id],
    );
    await repair(id, "2,0");
    await pass(id, 10 * HOP);
    const order: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const before = await levels(id);
      await pass(id, 4 * HOUR);
      const after = await levels(id);
      order.push(...before.filter((row) => !after.includes(row)));
    }
    assert.deepEqual(order, ["2,0 road 1", "1,0 town 1", "1,0 road 1", "3,0 road 1"]);
  });

  /** Guards the owner check of the repair command where no road is damaged: another seat's town is nothing to it. */
  it("refuses another seat the repair of a damaged town with a whole road", async () => {
    const id = await game();
    await db.pool.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, '1,0', 'town', 0)", [id]);
    await assert.rejects(repair(id, "1,0", 1), code("not_damaged"));
    await repair(id, "1,0");
  });

  /** Guards another seat's Builder: it takes the road of a damaged town's space and leaves the town to its owner. */
  it("lets another seat repair the road but not the town", async () => {
    const id = await game();
    await hit(id, "1,0");
    await assert.rejects(removeBuilding(world, { gameId: id, seat: 1, accountId: NO_PLAYER, space: "1,0" }), code("building_not_found"));
    await repair(id, "1,0", 1);
    await pass(id, 5 * HOP + 4 * HOUR);
    assert.deepEqual(await levels(id), ["1,0 town 1"]);
    assert.deepEqual((await view(id, 1)).builds, []);
  });

  /**
   * Guards a fishery's repair: the Builder stops at the bank it was built from, repairs the fishery from there and then
   * the damage beside it.
   */
  it("repairs a fishery from its bank", async () => {
    const id = await game();
    await building(id, "3,-1", { kind: "fishery", access: "3,0" });
    await hit(id, "3,-1");
    await assert.rejects(repair(id, "3,-1", 1), code("not_damaged"));
    await hit(id, "3,0");
    await repair(id, "3,-1");
    // The owner sees its Builder and its work only in vision (#554).
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "2,0" });
    assert.equal((await view(id)).units.builders[0]?.travel?.destination, "3,0");
    // The road into the bank is damaged, so the last hop is slower than a whole road's.
    await pass(id, 10 * HOP);
    const first = (await view(id)).units.builders[0]?.repair;
    assert.ok(first);
    assert.equal(first.space, "3,-1");
    await pass(id, first.doneAt - (await view(id)).serverTime);
    assert.deepEqual(await levels(id), ["3,0 road 1"]);
    await pass(id, 4 * HOUR);
    assert.deepEqual(await levels(id), []);
  });

  const act = (id: string, jobId: string): Parameters<typeof resumeJob>[1] =>
    ({ gameId: id, seat: 0, accountId: NO_PLAYER, jobId });
  const remove = (id: string, space: string): Promise<void> =>
    removeBuilding(world, { gameId: id, seat: 0, accountId: NO_PLAYER, space });

  /**
   * A damaged fishery with its repair queued, and the bank's road damaged too, so that something stays in reach of the
   * water once the fishery is gone.
   */
  async function queuedFishery(): Promise<{ id: string; jobId: string }> {
    const id = await game({ respawn_hours: 24 });
    await building(id, "3,-1", { kind: "fishery", access: "3,0" });
    await hit(id, "3,-1");
    await hit(id, "3,0");
    return { id, jobId: (await repair(id, "3,-1")).jobId };
  }

  /** Destroys the Builder on its way: a raider stands where it steps next. */
  async function loseBuilder(id: string): Promise<void> {
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "2,0" });
    await pass(id, 3 * HOP);
    assert.equal((await view(id)).units.builders[0]?.state, "lost");
    await qaRemoveUnit(world, id, unitId);
  }

  /** The Builder is back and the game goes on for every seat, with nothing left queued. */
  async function goesOn(id: string): Promise<void> {
    await pass(id, 30 * HOUR);
    assert.equal((await view(id)).units.builders[0]?.state, "at_hold");
    assert.deepEqual((await view(id)).builds, []);
    await view(id, 1);
  }

  /**
   * Guards a removed fishery's repair, resumed while no Builder is free and before the removal: the job goes with the
   * fishery, since no Builder can be sent onto the water, and the game goes on.
   */
  it("drops a resumed fishery repair when the fishery is removed", async () => {
    const { id, jobId } = await queuedFishery();
    await loseBuilder(id);
    await resumeJob(world, act(id, jobId));
    await remove(id, "3,-1");
    await goesOn(id);
  });

  /** Guards the other order: the removal drops the paused job, so there is nothing to resume. */
  it("drops a paused fishery repair when the fishery is removed", async () => {
    const { id, jobId } = await queuedFishery();
    await loseBuilder(id);
    await remove(id, "3,-1");
    await assert.rejects(resumeJob(world, act(id, jobId)), code("job_not_found"));
    await goesOn(id);
  });

  /**
   * Guards a fishery removed while its Builder is on the way: the Builder goes on to the bank, and once it is lost the
   * job goes instead of waiting for a Builder that cannot be sent onto the water.
   */
  it("drops the repair of a removed fishery when its Builder is then lost", async () => {
    const { id, jobId } = await queuedFishery();
    await remove(id, "3,-1");
    assert.equal((await view(id)).builds.length, 1);
    await loseBuilder(id);
    await assert.rejects(resumeJob(world, act(id, jobId)), code("job_not_found"));
    await goesOn(id);
  });

  /**
   * Guards a fishery's protection: with its bank patrolled and scouted a raid on it becomes a fight and takes nothing,
   * and without that it is raided from a space beside it.
   */
  it("protects a fishery when its bank is protected", async () => {
    for (const guarded of [false, true]) {
      const id = await game();
      await db.pool.query("DELETE FROM buildings WHERE game_id = $1", [id]);
      await building(id, "3,-1", { kind: "fishery", access: "3,0" });
      // Only the lake is left to raid from 2,0: the roads beside it are damaged and the town is gone.
      await db.pool.query("DELETE FROM towns WHERE game_id = $1", [id]);
      for (const space of ["1,0", "2,0", "3,0"]) {
        await db.pool.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, $2, 'road', 0)", [id, space]);
      }
      if (guarded) {
        // The Soldier on 4,0 patrols the bank 3,0 but not the lake's other side.
        await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "4,0" });
        await qaSetIntel(world, id, 0, "3,0", 100);
      }
      const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "2,0" });
      const { raid } = await qaRaid(world, id, unitId);
      assert.equal(raid.target, "3,-1");
      assert.equal(raid.movedTo, guarded ? "4,0" : null);
      assert.deepEqual((await levels(id)).filter((row) => row.startsWith("3,-1")), guarded ? [] : ["3,-1 building 1"]);
    }
  });

  /** Guards the reach: a raid picks among the raider's own space and those beside it, and the answer says what was hit. */
  it("raids the raider's own space too, and says what was hit and taken", async () => {
    const seen = new Set<string | null>();
    for (let round = 0; round < 12; round += 1) {
      const id = await game({}, round);
      await put(id, "town", "1,0", "gold", 8);
      const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "1,0" });
      const { raid } = await qaRaid(world, id, unitId);
      seen.add(raid.target);
      if (raid.target === "1,0") {
        assert.deepEqual(raid.hit, [
          { kind: "road", seat: null, level: 1, taken: [] },
          { kind: "town", seat: 0, level: 1, taken: [{ good: "gold", amount: 2 }] },
        ]);
      }
    }
    assert.deepEqual([...seen].sort(), ["0,0", "1,0", "2,0"]);
  });
});
