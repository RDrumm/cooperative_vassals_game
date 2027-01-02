/**
 * Covers vision and intel from towns and vision from finished buildings, and a building's own output timer (#587). The
 * fixture map is the road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub`, then `C_hold`; seat 0 sees
 * `A_hold`, `a1` and `a2` from its hold. Seat 0 owns the towns `a2` and `b2`, and `c1` is an unclaimed outer town
 * reserved for it. Bearers, Builders and Wagons take 10, 5 and 10 minutes a space. What must stay hidden is in
 * `vision-sources-regression.test.ts`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { sendMessage } from "../src/world/bearers.ts";
import { loadCoverSources, coveredSpaces } from "../src/world/enemies.ts";
import type { StoredMap, WorldMap } from "../src/world/game-map.ts";
import { loadMap } from "../src/world/game-map.ts";
import { scheduleEvent } from "../src/world/game.ts";
import { FULL_INTEL } from "../src/world/intel.ts";
import { qaSendWagon, qaSetIntel, qaViewAs } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { syncRepairs } from "../src/world/repairs.ts";
import { resolveRuleset, RulesetError } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand } from "../src/world/settle.ts";
import { claimOuterTown } from "../src/world/town-claim.ts";
import { spawnUnit } from "../src/world/units.ts";
import { BuilderWorld, HOUR, MIN } from "./builder-helpers.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";

const OWNED = withTowns(FIXTURE_MAP, [["a2", "b2"]]);
const MAP: StoredMap = {
  ...OWNED,
  domains: OWNED.domains.map((domain) => (domain.seat === 0 ? { ...domain, outerTowns: ["c1"] } : domain)),
};

describe("vision and intel from towns and buildings", () => {
  const t = new BuilderWorld({ wagon_seconds_per_hop: 600, bearer_seconds_per_hop: 600 });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (map: StoredMap = MAP): Promise<string> => t.game({}, { map });
  const scout = (id: string, space: string, seat: number): Promise<string> =>
    spawnUnit(t.world, { gameId: id, seat, kind: "scout", space });
  const intelOn = async (id: string, space: string, seat = 0): Promise<unknown> =>
    (await t.view(id, seat)).intel.find((entry) => entry.space === space);
  const held = (space: string): unknown => ({ space, level: FULL_INTEL, rising: true, changesAt: null });
  const claim = (id: string): Promise<unknown> =>
    claimOuterTown(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, space: "c1", idempotencyKey: randomUUID() });

  async function put(id: string, seat: number, space: string, kind = "farm", access = space): Promise<void> {
    await t.db.pool.query(
      `INSERT INTO buildings (game_id, seat, kind, space, access, built, revealed) VALUES ($1, $2, $3, $4, $5, true, true)`,
      [id, seat, kind, space, access],
    );
  }

  /** Guards Must 1: an own town's space is in vision and at full intel from the start, and shows who is there. */
  it("gives a town vision and full intel of its own space only", async () => {
    const id = await game();
    await scout(id, "b2", 2);
    await t.raider(id, "b2");
    const seen = await t.view(id);
    assert.deepEqual([...seen.vision].sort(), ["A_hold", "a1", "a2", "b2"]);
    assert.deepEqual(await intelOn(id, "b2"), held("b2"));
    assert.deepEqual(await intelOn(id, "a2"), held("a2"));
    assert.equal(await intelOn(id, "b1"), undefined);
    assert.equal(seen.units.enemies.length, 1);
    assert.equal(seen.units.allies.filter((unit) => unit.space === "b2").length, 1);
    const other = await t.view(id, 1);
    assert.equal(other.intel.length, 0, "another seat gets none of it");
    assert.deepEqual((await loadRevealView(t.world, id)).seats[0]?.vision, ["A_hold", "a1", "a2", "b2"]);
  });

  /** Guards a level set by hand on an own town, full or lower, never draining away with time. */
  it("does not drain a town's intel after QA sets it", async () => {
    for (const level of [100, 40]) {
      const id = await game();
      await t.raider(id, "b2");
      await qaSetIntel(t.world, id, 0, "b2", level);
      await t.pass(id, 5 * HOUR);
      assert.deepEqual(await intelOn(id, "b2"), held("b2"), `set to ${String(level)}`);
      assert.equal((await t.view(id)).units.enemies.length, 1);
    }
  });

  /** Guards town intel never draining, and a lower level set by hand lasting only until the next refresh. */
  it("keeps a town's intel full", async () => {
    const id = await game();
    await t.pass(id, 100 * HOUR);
    assert.deepEqual(await intelOn(id, "b2"), held("b2"));
    await qaSetIntel(t.world, id, 0, "b2", 40);
    await scout(id, "B_hold", 1);
    assert.deepEqual(await intelOn(id, "b2"), held("b2"));
  });

  /** Guards town intel counting as a Scout's: patrolled it is covered, and a Soldier on a raider there fights. */
  it("lets a Soldier patrol and fight on a town's intel", async () => {
    const id = await game();
    await spawnUnit(t.world, { gameId: id, seat: 0, kind: "soldier", space: "hub" });
    const client = await t.db.pool.connect();
    try {
      const map: WorldMap = await loadMap(client, id);
      const config = resolveRuleset({});
      assert.ok(coveredSpaces(await loadCoverSources(client, { gameId: id, config, map, now: 0 })).has("b2"));
    } finally {
      client.release();
    }
    await t.raider(id, "b2");
    await spawnUnit(t.world, { gameId: id, seat: 0, kind: "soldier", space: "b2" });
    assert.deepEqual((await t.view(id)).fights.map((fight) => fight.space), ["b2"]);
  });

  /** Guards a claimed town: nothing while its Wagon is on the way, then vision and full intel. */
  it("gives a claimed town vision and intel when the Wagon arrives", async () => {
    const id = await game();
    await t.db.pool.query("UPDATE stores SET amount = 100 WHERE game_id = $1 AND place_kind = 'hold'", [id]);
    await claim(id);
    await t.pass(id, 39 * MIN);
    assert.equal((await t.view(id)).vision.includes("c1"), false);
    assert.equal(await intelOn(id, "c1"), undefined);
    await t.pass(id, MIN);
    assert.deepEqual(await intelOn(id, "c1"), held("c1"));
    assert.equal((await t.view(id)).vision.includes("c1"), true);
  });

  /** Guards a claim on a space whose intel was draining, full or lower, filling it at once and for good. */
  it("fills draining intel when the space is claimed", async () => {
    for (const level of [100, 40]) {
      const id = await game();
      await t.db.pool.query("UPDATE stores SET amount = 100 WHERE game_id = $1 AND place_kind = 'hold'", [id]);
      await qaSetIntel(t.world, id, 0, "c1", level);
      assert.notDeepEqual(await intelOn(id, "c1"), held("c1"), "control: the intel is draining before the claim");
      await claim(id);
      await t.pass(id, 40 * MIN);
      assert.deepEqual(await intelOn(id, "c1"), held("c1"), `set to ${String(level)}`);
    }
  });

  /** Guards the claim starting the fight that its full intel allows, at once. */
  it("starts a fight where a claim brings a Soldier full intel", async () => {
    const id = await game();
    await t.db.pool.query("UPDATE stores SET amount = 100 WHERE game_id = $1 AND place_kind = 'hold'", [id]);
    await spawnUnit(t.world, { gameId: id, seat: 0, kind: "soldier", space: "c1" });
    await t.raider(id, "c1");
    assert.deepEqual((await t.view(id)).fights, [], "control: no intel, no fight");
    await claim(id);
    await t.pass(id, 40 * MIN);
    assert.deepEqual((await t.view(id)).fights.map((fight) => fight.space), ["c1"]);
  });

  /** Guards Must 2: a finished building's space is in vision, without intel, and a Wagon lost there is placed. */
  it("gives a finished building vision of its space only, and no intel", async () => {
    const id = await game(withTowns(FIXTURE_MAP, [["a2", "B_hold"]]));
    await put(id, 0, "b1");
    await scout(id, "b1", 1);
    const seen = await t.view(id);
    assert.deepEqual([seen.vision.includes("b1"), seen.vision.includes("b2")], [true, false]);
    assert.equal(seen.units.allies.filter((unit) => unit.space === "b1").length, 1);
    assert.equal(await intelOn(id, "b1"), undefined);
    await t.raider(id, "b1");
    await qaSendWagon(t.world, id, { seat: 0, from: "B_hold", to: "a2", cargo: [{ good: "food", amount: 1 }] });
    await t.pass(id, 10 * MIN);
    assert.deepEqual((await t.view(id)).losses.map((loss) => [loss.kind, loss.space]), [["wagon", "b1"]]);
  });

  /** Guards a fishery's own space being the water it stands on, not the bank its Wagons leave from. */
  it("gives a fishery vision of the water, not of its bank", async () => {
    const id = await game();
    await put(id, 0, "c1", "fishery", "hub");
    const seen = await t.view(id);
    assert.deepEqual([seen.vision.includes("c1"), seen.vision.includes("hub")], [true, false]);
  });

  /** Guards a sender learning of a delivery at once when a building or a claimed town brings the bearer into vision. */
  it("tells a sender of a delivery the new vision shows", async () => {
    for (const source of ["building", "town"] as const) {
      // Seat 1's letter goes nowhere near seat 0's vision until the source appears on `b2`'s side of the way back.
      const id = await game({
        ...FIXTURE_MAP,
        domains: FIXTURE_MAP.domains.map((domain) => (domain.seat === 0 ? { ...domain, outerTowns: ["b1"] } : domain)),
      });
      await sendMessage(t.world, { gameId: id, fromSeat: 0, toSeat: 1, body: "word", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
      // Six hops out, then one home: the bearer is on the way from `b1`.
      await t.pass(id, 70 * MIN);
      const delivered = async (): Promise<number | null | undefined> => (await qaViewAs(t.world, id, 0)).messages[0]?.deliveredAt;
      assert.equal(await delivered(), null, source);
      await runCommand<null>(t.world, id, async ({ client, game: found, map, now }) => {
        const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
          scheduleEvent(client, id, kind, dueAt, payload);
        const moment = { gameId: id, config: found.config, map, now, schedule };
        if (source === "town") {
          const { claimTown } = await import("../src/world/town-claim.ts");
          await claimTown(client, moment, 0, "b1");
        } else {
          await client.query(
            `INSERT INTO buildings (game_id, seat, kind, space, access, revealed, work_done_ms) VALUES ($1, 0, 'farm', 'b1', 'b1', true, $2)`,
            [id, found.config.building_build_hours * HOUR],
          );
          await syncRepairs(client, moment);
        }
        return { value: null, changed: true };
      });
      assert.notEqual(await delivered(), null, source);
    }
  });

  /** Guards Must 3: the timer is the configured one, and it runs on with no town in reach. */
  it("sends from a building every configured interval, with or without a town", async () => {
    const id = await game();
    await runCommand<null>(t.world, id, async ({ client, game: found, map, now }) => {
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      await client.query(
        `INSERT INTO buildings (game_id, seat, kind, space, access, revealed, work_done_ms) VALUES ($1, 0, 'farm', 'a1', 'a1', true, $2)`,
        [id, found.config.building_build_hours * HOUR],
      );
      await syncRepairs(client, { gameId: id, config: { ...found.config, building_output_interval_hours: 1 }, map, now, schedule });
      return { value: null, changed: true };
    });
    const next = async (): Promise<number | null | undefined> => (await t.view(id)).buildings.own[0]?.nextWagonAt;
    assert.equal(await next(), HOUR);
    await t.db.pool.query("DELETE FROM towns WHERE game_id = $1", [id]);
    await t.pass(id, HOUR);
    // The game's own ruleset says 3 hours from then on.
    assert.equal(await next(), 4 * HOUR);
    assert.deepEqual((await t.view(id)).wagons.own, []);
  });

  /** Guards the new number of the ruleset: version 37, 3 hours, and refused below 1. */
  it("takes the output interval from the ruleset", () => {
    const rules = resolveRuleset({});
    assert.deepEqual([rules.version, rules.building_output_interval_hours], [37, 3]);
    assert.throws(() => resolveRuleset({ building_output_interval_hours: 0 }), RulesetError);
  });
});
