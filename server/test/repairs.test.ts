/**
 * Covers road repair (#420, design MH-10 and MH-15): which damaged space a Builder takes, how long it takes with one
 * or more Builders, that the progress stays on the road, what stops a repair, and what each seat is sent. The fixture
 * map is a road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub` and `C_hold` beside `c1`; `hub` is
 * beside `a2`, `b2` and `c1`. A unit's hop takes 5 minutes and a bearer's 10.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaRemoveUnit, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { syncRepairs } from "../src/world/repairs.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { scheduleEvent } from "../src/world/game.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { OwnUnitView, SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, SPACES } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const UNIT_HOP = 5 * MIN;
const DAY = 24 * HOUR;
const REPAIR = 4 * HOUR;

describe("road repair", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, map = FIXTURE_MAP): Promise<string> =>
    createGame(db.pool, wall, {
      map, seed: 1, sandbox: true, randomRaiders: false, rulesKey: Buffer.alloc(32, 7),
      // No raids unless a test asks, and nobody hits, so a fight runs until a test ends it.
      ruleset: { ...FLAT_GROUND, raid_interval_hours: 96, soldier_hit_percent: 0, raider_hit_percent: 0, ...ruleset },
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

  const unit = (id: string, kind: UnitKind, space: string, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind, space });

  const builder = (id: string, space: string, seat = 0): Promise<string> => unit(id, "builder", space, seat);

  const own = async (id: string, unitId: string, seat = 0): Promise<OwnUnitView | undefined> =>
    (await view(id, seat)).units.own.find((one) => one.id === unitId);

  const repairing = async (id: string, unitId: string, seat = 0): Promise<OwnUnitView["repair"]> =>
    (await own(id, unitId, seat))?.repair;

  /** Damages spaces now, as a raid does: the damage and what follows for the Builders, in one transaction. */
  async function damage(id: string, ...spaces: string[]): Promise<void> {
    await runCommand<null>(world, id, async ({ client, game: row, map, now }) => {
      for (const space of spaces) {
        await client.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, $2, 'road', $3)", [
          id,
          space,
          now,
        ]);
      }
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      await syncRepairs(client, { gameId: id, config: row.config, map, now, schedule });
      return { value: null, changed: true };
    });
  }

  async function damaged(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ space: string }>(
      "SELECT space FROM space_damage WHERE game_id = $1 ORDER BY space",
      [id],
    );
    return rows.rows.map((row) => row.space);
  }

  /** A raider and a Soldier of seat 2 with full intel: the fight has started when this returns. */
  async function fight(id: string, space: string): Promise<string> {
    const soldierId = await unit(id, "soldier", space, 2);
    await qaSpawnUnit(world, id, { kind: "enemy", space });
    await qaSetIntel(world, id, 2, space, 100);
    return soldierId;
  }

  /** Guards the designer's number: 4 hours. */
  it("takes 4 hours by default", () => {
    assert.equal(DEFAULT_RULESET.repair_hours, 4);
  });

  /** Guards the basic repair: no order, exactly 4 hours, the owner sees what and until when, the Builder stays put. */
  it("repairs its own space in 4 hours", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a1");
    assert.deepEqual(await repairing(id, one), { space: "a1", doneAt: REPAIR });
    await pass(id, REPAIR - 1);
    assert.deepEqual(await damaged(id), ["a1"]);
    await pass(id, 1);
    assert.deepEqual(await damaged(id), []);
    const after = await own(id, one);
    assert.deepEqual([after?.space, after?.travel, after?.repair], ["a1", null, null]);
  });

  /** Guards the order of work: own space, then the neighbour damaged longest ago, one at a time; others are skipped. */
  it("takes its own space first, then the oldest damage beside it", async () => {
    const id = await game();
    const one = await builder(id, "hub");
    await damage(id, "c1");
    await pass(id, MIN);
    await damage(id, "a2");
    await pass(id, MIN);
    await damage(id, "hub", "a1");
    const done: string[] = [];
    let at = 2 * MIN;
    for (let turn = 0; turn < 3; turn += 1) {
      const job = await repairing(id, one);
      assert.ok(job);
      done.push(job.space);
      await pass(id, job.doneAt - at);
      at = job.doneAt;
    }
    assert.deepEqual(done, ["hub", "c1", "a2"]);
    assert.deepEqual(await damaged(id), ["a1"], "out of reach");
    assert.equal(await repairing(id, one), null);
  });

  /** Guards a tie, which raids at one moment make: the first in the map's order, not the first direction looked in. */
  it("takes the first in the map's order of two damaged together", async () => {
    // The same map listed backwards, so `c1` comes before `a2`, which is looked at first around `hub`.
    const id = await game({}, { ...FIXTURE_MAP, spaces: [...SPACES].reverse() });
    const one = await builder(id, "hub");
    await damage(id, "a2", "c1");
    assert.equal((await repairing(id, one))?.space, "c1");
  });

  /** Guards the designer's rule that Builders add up, whoever owns them: 2 hours, 1 h 20 min, 1 hour. */
  it("is quicker with every Builder on the space, of any seat", async () => {
    for (const [seats, ms] of [[[0, 1], 2 * HOUR], [[0, 1, 2], 80 * MIN], [[0, 1, 2, 0], HOUR]] as const) {
      const id = await game();
      for (const seat of seats) {
        await builder(id, "a1", seat);
      }
      await damage(id, "a1");
      await pass(id, ms - 1);
      assert.deepEqual(await damaged(id), ["a1"], String(seats.length));
      await pass(id, 1);
      assert.deepEqual(await damaged(id), [], String(seats.length));
    }
  });

  /** Guards a helper that joins and one that leaves partway: only the rate from then on changes. */
  it("changes the rate only from when a Builder joins or leaves", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a1");
    await pass(id, HOUR);
    const helper = await builder(id, "a1", 1);
    // 3 hours of work left between two.
    assert.equal((await repairing(id, one))?.doneAt, HOUR + 90 * MIN);
    await pass(id, 30 * MIN);
    await qaRemoveUnit(world, id, helper);
    assert.equal((await repairing(id, one))?.doneAt, 90 * MIN + 2 * HOUR);
  });

  /** Guards the accepted leak: the owner's finish time counts a Builder it cannot see, and no other seat gets `repair`. */
  it("shows the real finish time to the owner only", async () => {
    const id = await game({ vision_radius_hops: 1, unit_vision_radius_hops: 1 });
    const one = await builder(id, "a1");
    const other = await builder(id, "hub", 1);
    await damage(id, "a2");
    assert.ok((await view(id, 0)).units.allies.every((ally) => ally.id !== other), "out of seat 0's sight");
    assert.deepEqual(await repairing(id, one), { space: "a2", doneAt: 2 * HOUR });
    const seen = (await view(id, 1)).units.allies;
    assert.ok(seen.every((ally) => !("repair" in ally)));
    await qaSpawnUnit(world, id, { kind: "builder", seat: 0, space: "b2" });
    const allies = (await view(id, 1)).units.allies;
    assert.ok(allies.length > 0 && allies.every((ally) => !("repair" in ally)));
  });

  /** Guards an order partway: the Builder leaves, the work done stays on the road, and the next one carries on there. */
  it("keeps the progress on the road when a Builder is ordered away", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a1");
    await pass(id, HOUR - 10 * MIN);
    await sendOrder(world, {
      gameId: id, fromSeat: 0, accountId: NO_PLAYER, unitId: one, destination: "b1", idempotencyKey: randomUUID(),
    });
    await pass(id, 10 * MIN);
    assert.equal(await repairing(id, one), null);
    await pass(id, 2 * DAY);
    assert.deepEqual(await damaged(id), ["a1"]);
    const next = await builder(id, "A_hold", 1);
    assert.deepEqual(await repairing(id, next, 1), { space: "a1", doneAt: HOUR + 2 * DAY + 3 * HOUR });
  });

  /** Guards a Builder on the move: it repairs nothing on the way and starts where it stops. */
  it("repairs only while standing still", async () => {
    const id = await game();
    const one = await builder(id, "A_hold");
    await setUnitDestination(world, { gameId: id, unitId: one, destination: "a2" });
    await damage(id, "a1");
    assert.equal(await repairing(id, one), null);
    await pass(id, 2 * UNIT_HOP);
    assert.deepEqual(await repairing(id, one), { space: "a1", doneAt: 2 * UNIT_HOP + REPAIR });
  });

  /** Guards a fight where the Builder stands: the repair pauses and carries on with the same progress afterwards. */
  it("pauses while a fight runs where the Builder stands", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a1");
    await pass(id, HOUR);
    const soldierId = await fight(id, "a1");
    assert.equal(await repairing(id, one), null);
    await pass(id, DAY);
    assert.deepEqual(await damaged(id), ["a1"]);
    // With its Soldier gone the fight is over; the raider would destroy the Builder, so it goes too.
    await db.pool.query("DELETE FROM enemies WHERE game_id = $1", [id]);
    await qaRemoveUnit(world, id, soldierId);
    assert.equal((await repairing(id, one))?.doneAt, HOUR + DAY + 3 * HOUR);
  });

  /** Guards that only the Builder's own space counts: a fight on the damaged neighbour does not stop it. */
  it("goes on when the fight is on the damaged neighbour", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a2");
    await fight(id, "a2");
    assert.deepEqual(await repairing(id, one), { space: "a2", doneAt: REPAIR });
  });

  /** Guards a destroyed Builder: its work stays on the road. */
  it("keeps the progress when the Builder is destroyed", async () => {
    const id = await game();
    await builder(id, "a1");
    await damage(id, "a1");
    await pass(id, HOUR);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a1" });
    const next = await builder(id, "A_hold", 1);
    assert.equal((await repairing(id, next, 1))?.doneAt, HOUR + 3 * HOUR);
  });

  /** Guards a real raid: a waiting Builder starts by itself the moment a space in reach is damaged. */
  it("starts on its own when a raid damages a space in reach", async () => {
    const id = await game({ raid_interval_hours: 24 });
    const one = await builder(id, "A_hold");
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await pass(id, DAY - 1);
    assert.equal(await repairing(id, one), null);
    await pass(id, 1);
    assert.deepEqual(await repairing(id, one), { space: "a1", doneAt: DAY + REPAIR });
    await pass(id, REPAIR);
    assert.deepEqual(await damaged(id), []);
  });

  /** Guards new damage during a repair: on the Builder's own space it takes over, and the first keeps its progress. */
  it("switches to its own space when that is damaged during a repair", async () => {
    const id = await game();
    const one = await builder(id, "a1");
    await damage(id, "a2");
    await pass(id, HOUR);
    await damage(id, "a1");
    assert.deepEqual(await repairing(id, one), { space: "a1", doneAt: HOUR + REPAIR });
    await pass(id, REPAIR);
    assert.deepEqual(await repairing(id, one), { space: "a2", doneAt: HOUR + REPAIR + 3 * HOUR });
  });

  /** Guards the roads: a repaired space is full speed again, except towards a neighbour that is still damaged. */
  it("gives the road speed back, except where the other end is still damaged", async () => {
    const id = await game({ road_time_percent: 50 });
    await builder(id, "A_hold");
    await damage(id, "a1", "a2");
    await pass(id, REPAIR);
    const slow = (await view(id)).map.edges.filter((edge) => edge.road?.condition === DEFAULT_RULESET.damaged_road_condition);
    assert.deepEqual(slow.map((edge) => `${edge.from} ${edge.to}`).sort(), ["a1 a2", "a2 hub"]);
  });

  /** Guards the step under way: a repair finishing during it leaves its arrival time, and the next step is fast again. */
  it("keeps the timing of a step under way when the repair finishes", async () => {
    const id = await game({ road_time_percent: 50, unit_seconds_per_hop: 600 });
    await builder(id, "a1");
    await damage(id, "a1");
    await pass(id, REPAIR - MIN);
    const walker = await unit(id, "soldier", "A_hold");
    await setUnitDestination(world, { gameId: id, unitId: walker, destination: "a2" });
    // Started while damaged, so it takes 95% of the 10 minutes without a road.
    const arrivesAt = REPAIR - MIN + 9.5 * MIN;
    assert.equal((await own(id, walker))?.travel?.arrivesAt, arrivesAt);
    await pass(id, MIN);
    assert.deepEqual(await damaged(id), []);
    assert.equal((await own(id, walker))?.travel?.arrivesAt, arrivesAt);
    await pass(id, arrivesAt - REPAIR);
    assert.equal((await own(id, walker))?.travel?.arrivesAt, arrivesAt + UNIT_HOP);
  });

  /** Guards a new raid during a repair: the raid event's damage is taken up at once and the first keeps its progress. */
  it("takes up a raid that comes during a repair", async () => {
    const id = await game({ raid_interval_hours: 24 });
    const one = await builder(id, "a1");
    // A raider on `a2` can raid only `a1`.
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await pass(id, DAY - HOUR);
    await damage(id, "a2");
    assert.deepEqual(await repairing(id, one), { space: "a2", doneAt: DAY - HOUR + REPAIR });
    await pass(id, HOUR);
    assert.deepEqual(await damaged(id), ["a1", "a2"]);
    assert.deepEqual(await repairing(id, one), { space: "a1", doneAt: DAY + REPAIR });
    await pass(id, REPAIR);
    assert.deepEqual(await repairing(id, one), { space: "a2", doneAt: DAY + REPAIR + 3 * HOUR });
  });

  /** Guards the designer's rule that a Builder with a walking order, held up by a fight ahead, does not repair. */
  it("does not repair while a fight ahead holds up its walk", async () => {
    const id = await game();
    const one = await builder(id, "A_hold");
    await setUnitDestination(world, { gameId: id, unitId: one, destination: "a2" });
    await fight(id, "a1");
    assert.equal((await own(id, one))?.travel?.waiting, true);
    await damage(id, "A_hold");
    assert.equal(await repairing(id, one), null);
    await pass(id, DAY);
    assert.deepEqual(await damaged(id), ["A_hold"]);
  });

  /** Guards that settling again changes nothing and leaves one pending finish per space under repair. */
  it("queues one finish per space and is quiet in between", async () => {
    const id = await game();
    await builder(id, "a1");
    await builder(id, "a1", 1);
    await damage(id, "a1");
    const before = (await view(id)).revision;
    await pass(id, HOUR);
    assert.equal((await view(id)).revision, before);
    const queued = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'repair_done'", [id]);
    assert.equal(queued.rowCount, 1);
  });
});
