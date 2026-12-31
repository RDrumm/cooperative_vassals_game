/**
 * Covers an owner's own Builder outside its vision (#554): it is sent as `away` with its job and nothing else, its
 * repair time only while it is in vision, and a destroyed one's place only when the owner could see it die, as for a
 * bearer (#444). The fixture map is the road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub` and
 * `C_hold` beside `c1`. With a vision range of 1, seat 0's hold sees `A_hold` and `a1`. A Builder's hop takes 5
 * minutes.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { qaRemoveUnit, qaSetIntel } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { spawnUnit } from "../src/world/units.ts";
import type { OwnBuilderView } from "../src/world/view.ts";
import { BuilderWorld, HOP, HOUR, REPAIR } from "./builder-helpers.ts";

/** The raider always hits, the Soldiers never do, and one hit is enough. */
const RAIDER_WINS: Partial<Ruleset> = { raider_hit_percent: 100, soldier_health: 1 };

describe("an own Builder outside vision", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (ruleset: Partial<Ruleset> = {}): Promise<string> => t.game({ vision_radius_hops: 1, ...ruleset });

  /** A game with `b1` damaged and seat 0's Builder `hops` hops into the walk there. */
  async function walking(hops: number, ruleset: Partial<Ruleset> = {}): Promise<[string, string]> {
    const id = await game(ruleset);
    await t.damage(id, "b1");
    const job = await t.add(id, "b1");
    await t.pass(id, hops * HOP);
    return [id, job];
  }

  const scout = (id: string, space: string): Promise<string> =>
    spawnUnit(t.world, { gameId: id, seat: 0, kind: "scout", space });

  /** A raider in `space` and a Soldier of `seat` with full intel there, so the fight has started. */
  async function fight(id: string, space: string, seat: number): Promise<void> {
    await t.soldier(id, space, seat);
    await t.raider(id, space);
    await qaSetIntel(t.world, id, seat, space, 100);
  }

  const losses = async (id: string): Promise<[string, string | null][]> =>
    (await t.view(id)).losses.map((loss): [string, string | null] => [loss.kind, loss.space]);

  const builderLosses = async (id: string): Promise<(string | null)[]> =>
    (await losses(id)).filter(([kind]) => kind === "builder").map(([, space]) => space);

  const away = (jobId: string | null): OwnBuilderView => (
    { slot: 0, state: "away", jobId, space: null, travel: null, repair: null }
  );

  /** Guards the whole trip: live while in vision, then only `away`, on the way, at work and going home. */
  it("is sent as away, with its job alone, from where its owner stops seeing it until it is seen again", async () => {
    const [id, job] = await walking(1);
    const seen = await t.builder(id);
    assert.deepEqual([seen.state, seen.space, seen.travel?.to], ["travelling", "a1", "a2"]);
    await t.pass(id, HOP);
    assert.deepEqual(await t.builder(id), away(job));
    await t.pass(id, 3 * HOP);
    assert.deepEqual(await t.builder(id), away(job), "at work");
    assert.deepEqual((await t.jobs(id)).map((one) => [one.id, one.started, one.paused]), [[job, true, false]]);
    await t.pass(id, REPAIR);
    assert.deepEqual(await t.builder(id), away(null), "going home");
    await t.pass(id, 3 * HOP);
    assert.deepEqual(await t.builder(id), away(null), "in a2");
    await t.pass(id, HOP);
    assert.deepEqual([(await t.builder(id)).space, (await t.builder(id)).travel?.to], ["a1", "A_hold"]);
    await t.pass(id, HOP);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards the finish time (decided 2026-12-25, narrowed 2026-12-30): sent only while the Builder is in vision. */
  it("sends the repair time only while the Builder is in vision", async () => {
    const [id] = await walking(5);
    const blind = await t.view(id);
    assert.equal(JSON.stringify(blind.units).includes("doneAt"), false);
    assert.equal(JSON.stringify(blind).includes(String(5 * HOP + REPAIR)), false);
    const unit = await scout(id, "b1");
    const seen = await t.builder(id);
    assert.deepEqual([seen.state, seen.space, seen.repair], ["working", "b1", { space: "b1", doneAt: 5 * HOP + REPAIR }]);
    await qaRemoveUnit(t.world, id, unit);
    assert.deepEqual((await t.builder(id)).repair, null);
  });

  /** Guards a fight out of sight: not even that the Builder is held up is sent. */
  it("says nothing of a fight that stops it out of sight", async () => {
    const [id, job] = await walking(3);
    await fight(id, "b2", 2);
    assert.deepEqual(await t.builder(id), away(job));
  });

  /** Guards the loss being told at once but the place not: also not when the space is seen later. */
  it("tells of a loss out of vision without the place, then and later", async () => {
    const [id] = await walking(2);
    await t.raider(id, "a2");
    const lost = await t.builder(id);
    assert.deepEqual([lost.state, lost.space, lost.returnsAt], ["lost", null, 2 * HOP + 24 * HOUR]);
    assert.deepEqual((await t.jobs(id)).map((job) => job.paused), [true]);
    assert.deepEqual(await builderLosses(id), [null]);
    await scout(id, "a2");
    assert.deepEqual(await builderLosses(id), [null]);
    const stored = await t.db.pool.query("SELECT space FROM losses WHERE game_id = $1", [id]);
    assert.deepEqual(stored.rows, [{ space: null }]);
  });

  /** Guards the place of a loss the owner saw, from its hold or a unit, kept when that unit is lost later. */
  it("tells where it was lost when its owner could see it", async () => {
    const [near] = await walking(1);
    await t.raider(near, "a1");
    assert.deepEqual(await builderLosses(near), ["a1"]);
    const [id] = await walking(4);
    const unit = await scout(id, "b1");
    await t.raider(id, "b2");
    await t.pass(id, 1);
    await qaRemoveUnit(t.world, id, unit);
    assert.deepEqual(await builderLosses(id), ["b2"]);
  });

  /** Guards the protecting Soldier falling: it gives no sight of the Builder it leaves to the raider. */
  it("gets no place from an own Soldier that falls as the Builder dies", async () => {
    const [id] = await walking(4, RAIDER_WINS);
    await fight(id, "b2", 0);
    assert.equal((await t.builder(id)).state, "travelling");
    await t.pass(id, HOUR);
    assert.deepEqual(await builderLosses(id), [null]);
    assert.deepEqual((await losses(id)).filter(([kind]) => kind === "soldier"), [["soldier", "b2"]]);
  });

  /** Guards a Soldier lost elsewhere in the same millisecond giving no sight, whichever fight's round runs first. */
  it("gets no place from a Soldier that falls elsewhere in the same instant", async () => {
    for (const builderFirst of [true, false]) {
      const [id] = await walking(4, RAIDER_WINS);
      // At `b2` another seat's Soldier protects the Builder; its owner sees it only through its own at `b1`.
      const fights = [(): Promise<void> => fight(id, "b2", 2), (): Promise<void> => fight(id, "b1", 0)];
      for (const start of builderFirst ? fights : fights.toReversed()) {
        await start();
      }
      assert.equal((await t.builder(id)).state, "travelling");
      await t.pass(id, HOUR);
      assert.deepEqual(await builderLosses(id), [null], `builder first: ${String(builderFirst)}`);
    }
  });

  /** Guards QA's reveal-all still showing where an unseen Builder is and where one was lost. */
  it("leaves QA's reveal-all showing it", async () => {
    const [id] = await walking(2);
    const reveal = await loadRevealView(t.world, id);
    assert.deepEqual(reveal.builders.filter((one) => one.seat === 0).map((one) => one.space), ["a2"]);
  });
});
