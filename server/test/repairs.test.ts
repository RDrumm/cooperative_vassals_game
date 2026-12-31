/**
 * Covers road repair by queued Builders (#420, #530, design MH-10 and MH-15): the trip, which space is worked on, how
 * long it takes with one or more Builders, that the progress stays on the road, and what stops a repair. The fixture
 * map is a road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub` and `C_hold` beside `c1`; `hub` is
 * beside `a2`, `b2` and `c1`. A Builder's hop takes 5 minutes.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { removeJob } from "../src/world/builders.ts";
import { qaRemoveUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { setUnitDestination } from "../src/world/units.ts";
import { BuilderWorld, DAY, HOP, HOUR, MIN, ONE_EACH, REPAIR } from "./builder-helpers.ts";
import { SPACES } from "./fixtures/map.ts";

describe("road repair", () => {
  // These rules are read from the owner's own Builders, so every space is in vision (#554).
  const t = new BuilderWorld({ vision_radius_hops: 9 });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** Guards the designer's number: 4 hours. */
  it("takes 4 hours by default", () => {
    assert.equal(DEFAULT_RULESET.repair_hours, 4);
  });

  /** Guards the whole trip: out at once, 4 hours at the space, home again, and the finished job leaves the queue. */
  it("sends the Builder out, repairs in 4 hours and brings it home", async () => {
    const id = await t.game();
    await t.damage(id, "a2");
    await t.add(id, "a2");
    assert.deepEqual((await t.builder(id)).travel?.destination, "a2");
    await t.pass(id, 2 * HOP);
    const there = await t.builder(id);
    assert.deepEqual([there.state, there.space, there.repair], ["working", "a2", { space: "a2", doneAt: 2 * HOP + REPAIR }]);
    await t.pass(id, REPAIR - 1);
    assert.deepEqual(await t.damaged(id), ["a2"]);
    await t.pass(id, 1);
    assert.deepEqual([await t.damaged(id), await t.queue(id)], [[], []]);
    assert.deepEqual((await t.builder(id)).travel?.destination, "A_hold");
    await t.pass(id, 2 * HOP);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards the order of work: the tapped space, then its neighbours longest damaged first, and nothing further off. */
  it("repairs its space, then the oldest damage beside it, and no further", async () => {
    const id = await t.game();
    await t.damage(id, "c1");
    await t.pass(id, MIN);
    await t.damage(id, "a2");
    await t.pass(id, MIN);
    await t.damage(id, "hub", "a1");
    await t.add(id, "hub");
    await t.pass(id, 3 * HOP);
    const done: string[] = [];
    for (let turn = 0; turn < 3; turn += 1) {
      const { repair } = await t.builder(id);
      assert.ok(repair);
      done.push(repair.space);
      await t.pass(id, repair.doneAt - (await t.view(id)).serverTime);
    }
    assert.deepEqual(done, ["hub", "c1", "a2"]);
    assert.deepEqual(await t.damaged(id), ["a1"], "out of reach");
    const after = await t.builder(id);
    assert.deepEqual([after.jobId, after.travel?.destination], [null, "A_hold"]);
  });

  /** Guards a tie: of two damaged together, the first in the map's order. */
  it("takes the first in the map's order of two damaged together", async () => {
    // The same map listed backwards, so `c1` comes before `a2`, which is looked at first around `hub`.
    const id = await t.game({}, { map: { ...ONE_EACH, spaces: [...SPACES].reverse() } });
    await t.damage(id, "hub", "a2", "c1");
    await t.add(id, "hub");
    await t.pass(id, 3 * HOP + REPAIR);
    assert.equal((await t.builder(id)).repair?.space, "c1");
  });

  /** Guards the designer's rule that Builders add up, whoever owns them: two take half the time. */
  it("is quicker with every Builder on the space, of any seat", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    await t.add(id, "hub", 0);
    await t.add(id, "hub", 1);
    await t.pass(id, 3 * HOP + REPAIR / 2 - 1);
    assert.deepEqual(await t.damaged(id), ["hub"]);
    await t.pass(id, 1);
    assert.deepEqual(await t.damaged(id), []);
    assert.deepEqual([await t.queue(id, 0), await t.queue(id, 1)], [[], []]);
  });

  /** Guards a helper that joins and one that leaves partway: only the rate from then on changes. */
  it("changes the rate only from when a Builder joins or leaves", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    await t.add(id, "hub", 0);
    await t.pass(id, 3 * HOP + HOUR);
    const helper = await t.add(id, "hub", 1);
    await t.pass(id, 3 * HOP);
    // 3 hours less the 15 minutes the helper walked, shared by two.
    const joined = 6 * HOP + HOUR;
    const left = REPAIR - HOUR - 3 * HOP;
    assert.equal((await t.builder(id)).repair?.doneAt, joined + left / 2);
    await t.pass(id, 30 * MIN);
    await removeJob(t.world, { gameId: id, seat: 1, accountId: NO_PLAYER, jobId: helper });
    assert.equal((await t.builder(id)).repair?.doneAt, joined + 30 * MIN + left - HOUR);
  });

  /** Guards the progress staying on the road: a job removed partway leaves it for the next Builder. */
  it("keeps the progress on the road when its job is removed", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    const job = await t.add(id, "hub", 0);
    await t.pass(id, 3 * HOP + HOUR);
    await removeJob(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, jobId: job });
    await t.pass(id, DAY);
    assert.deepEqual(await t.damaged(id), ["hub"]);
    const at = (await t.view(id)).serverTime;
    await t.add(id, "hub", 1);
    await t.pass(id, 3 * HOP);
    assert.equal((await t.builder(id, 1)).repair?.doneAt, at + 3 * HOP + 3 * HOUR);
  });

  /** Guards that a Builder on the way repairs nothing it walks past. */
  it("repairs nothing on the way", async () => {
    const id = await t.game();
    await t.damage(id, "a1", "b1");
    await t.add(id, "b1");
    await t.pass(id, HOP);
    const passing = await t.builder(id);
    assert.deepEqual([passing.space, passing.repair], ["a1", null]);
    await t.pass(id, DAY);
    assert.deepEqual(await t.damaged(id), ["a1"]);
  });

  /** Guards a fight where the Builder works: the repair pauses and carries on with the same progress afterwards. */
  it("pauses while a fight runs where the Builder works", async () => {
    const id = await t.game();
    await t.damage(id, "a1");
    await t.add(id, "a1");
    await t.pass(id, HOP + HOUR);
    const { soldierId, raiderId } = await t.fight(id, "a1");
    assert.equal((await t.builder(id)).repair, null);
    await t.pass(id, DAY);
    assert.deepEqual(await t.damaged(id), ["a1"]);
    await qaRemoveUnit(t.world, id, raiderId);
    await qaRemoveUnit(t.world, id, soldierId);
    assert.equal((await t.builder(id)).repair?.doneAt, HOP + HOUR + DAY + 3 * HOUR);
  });

  /** Guards that only the Builder's own space counts: a fight on the damaged neighbour does not stop it. */
  it("goes on when the fight is on the damaged neighbour", async () => {
    const id = await t.game();
    await t.damage(id, "a1");
    await t.add(id, "a1");
    await t.pass(id, HOP);
    await t.damage(id, "a2");
    await t.fight(id, "a2");
    await t.pass(id, REPAIR);
    assert.deepEqual((await t.builder(id)).repair, { space: "a2", doneAt: HOP + 2 * REPAIR });
  });

  /** Guards a destroyed Builder: its work stays on the road. */
  it("keeps the progress when the Builder is destroyed", async () => {
    const id = await t.game();
    await t.damage(id, "a2");
    await t.add(id, "a2", 0);
    await t.pass(id, 2 * HOP + HOUR);
    const raiderId = await t.raider(id, "a2");
    await qaRemoveUnit(t.world, id, raiderId);
    await t.add(id, "a2", 1);
    await t.pass(id, 4 * HOP);
    assert.equal((await t.builder(id, 1)).repair?.doneAt, 6 * HOP + HOUR + 3 * HOUR);
  });

  /** Guards a real raid during a repair: damage beside the job is taken up without another tap. */
  it("takes up a raid that damages a space beside its job", async () => {
    const id = await t.game({ raid_interval_hours: 24 });
    // With `a2`, its own space, damaged already, a raider there can raid only `a1`.
    await t.raider(id, "a2");
    await t.damage(id, "a2");
    await t.pass(id, DAY - HOUR);
    await t.damage(id, "A_hold");
    await t.add(id, "A_hold");
    await t.pass(id, HOUR);
    // `a1` is also a town, so the raid damages it and the road.
    // Sorted here: the database's order of "A_hold" and "a1" depends on its locale.
    assert.deepEqual((await t.damaged(id)).sort(), ["A_hold", "a1", "a1", "a2"]);
    await t.pass(id, 3 * HOUR);
    assert.deepEqual((await t.builder(id)).repair, { space: "a1", doneAt: DAY + 3 * HOUR + REPAIR });
  });

  /** Guards new damage on the job's own space being taken first, the neighbour keeping its progress. */
  it("goes back to its own space when that is damaged again", async () => {
    const id = await t.game();
    await t.damage(id, "a1", "a2");
    await t.add(id, "a1");
    await t.pass(id, HOP + REPAIR + HOUR);
    await t.damage(id, "a1");
    assert.equal((await t.builder(id)).repair?.space, "a1");
    await t.pass(id, REPAIR);
    assert.deepEqual((await t.builder(id)).repair, { space: "a2", doneAt: HOP + 2 * REPAIR + HOUR + 3 * HOUR });
  });

  /** Guards the roads: a repaired space is full speed again, except towards a neighbour that is still damaged. */
  it("gives the road speed back, except where the other end is still damaged", async () => {
    const id = await t.game({ road_time_percent: 50 });
    await t.damage(id, "a1", "b1");
    await t.add(id, "a1");
    await t.pass(id, DAY);
    const slow = (await t.view(id)).map.edges.filter((edge) => edge.road?.condition === DEFAULT_RULESET.damaged_road_condition);
    assert.deepEqual(slow.map((edge) => `${edge.from} ${edge.to}`).sort(), ["b1 B_hold", "b2 b1"]);
  });

  /** Guards the step under way: a repair finishing during it leaves a unit's arrival time, and the next step is fast. */
  it("keeps the timing of a step under way when the repair finishes", async () => {
    const id = await t.game({ road_time_percent: 50, unit_seconds_per_hop: 600 });
    await t.damage(id, "a1");
    await t.add(id, "a1");
    const arrived = (await t.builder(id)).travel?.arrivesAt as number;
    const done = arrived + REPAIR;
    await t.pass(id, done - MIN);
    const walker = await t.soldier(id, "A_hold", 0);
    await setUnitDestination(t.world, { gameId: id, unitId: walker, destination: "a2" });
    const own = async (): Promise<number | undefined> =>
      (await t.view(id)).units.own.find((one) => one.id === walker)?.travel?.arrivesAt;
    // Started while damaged, so it takes 95% of the 10 minutes without a road.
    const arrivesAt = done - MIN + 9.5 * MIN;
    assert.equal(await own(), arrivesAt);
    await t.pass(id, MIN);
    assert.deepEqual(await t.damaged(id), []);
    assert.equal(await own(), arrivesAt);
    await t.pass(id, arrivesAt - done);
    assert.equal(await own(), arrivesAt + 5 * MIN);
  });

  /** Guards that settling again changes nothing and leaves one pending finish per space under repair. */
  it("queues one finish per space and is quiet in between", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    await t.add(id, "hub", 0);
    await t.add(id, "hub", 1);
    await t.pass(id, 3 * HOP);
    const before = (await t.view(id)).revision;
    await t.pass(id, HOUR);
    assert.equal((await t.view(id)).revision, before);
    const queued = await t.db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'repair_done'", [id]);
    assert.equal(queued.rowCount, 1);
  });
});
