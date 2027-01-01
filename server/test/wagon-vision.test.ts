/**
 * Covers an own Wagon being hidden outside its owner's vision (#586, design MH-22): what the view sends of it, the upkeep
 * line, and where it was lost. What stayed as before is in `wagon-vision-regression.test.ts`. The fixture map is the road
 * `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub`; seat 0 sees `A_hold`, `a1`, `a2` and the spaces of
 * its towns `a2` and `b2` (`b1` in place of `b2` where a test needs `b2` out of sight). A Wagon's hop takes 10 minutes.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { qaRemoveUnit, qaSetIntel } from "../src/world/qa.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { WagonWorld, HOP, HOUR, MIN } from "./wagon-helpers.ts";

const FOOD = [{ good: "food", amount: 7 }];
const UNSEEN_B2 = withTowns(FIXTURE_MAP, [["a2", "b1"]]);

describe("own Wagons out of vision", () => {
  const t = new WagonWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** Guards an own Wagon out of sight being only away, with destination and cargo, and coming back whole in sight. */
  it("sends only the destination and cargo while it is out of sight", async () => {
    const id = await t.game();
    const out = await t.send(id, "A_hold", "b2");
    await t.pass(id, 3 * HOP);
    const away = { id: out, away: true, destination: "b2", cargo: FOOD };
    assert.deepEqual((await t.view(id)).wagons.own, [away]);

    // Out of the town `b2`, which the owner sees, and a hop on into `hub`, which it does not.
    const home = await t.send(id, "b2", "A_hold");
    await t.pass(id, HOP);
    assert.deepEqual((await t.view(id)).wagons.own, [{ id: home, away: true, destination: "A_hold", cargo: FOOD }]);
    await t.pass(id, HOP);
    const [back] = (await t.view(id)).wagons.own;
    assert.deepEqual(back?.travel, { from: "a2", to: "a1", departedAt: 5 * HOP, arrivesAt: 6 * HOP, destination: "A_hold" });
    assert.equal(back.arrivesAt, 7 * HOP);
  });

  /** Guards vision alone deciding, from the space it left: a unit's sight shows it, and losing that hides it; intel does not. */
  it("follows the owner's vision, not intel", async () => {
    const id = await t.game();
    const wagonId = await t.send(id, "A_hold", "b2");
    await qaSetIntel(t.world, id, 0, "hub", 100);
    await t.pass(id, 3 * HOP);
    assert.equal((await t.view(id)).wagons.own[0]?.away, true);
    const scout = await t.unit(id, "scout", "hub", 0);
    assert.equal((await t.view(id)).wagons.own.find((one) => one.id === wagonId)?.travel?.from, "hub");
    await qaRemoveUnit(t.world, id, scout);
    assert.equal((await t.view(id)).wagons.own[0]?.away, true);
  });

  /** Guards an away Wagon that a fight holds up saying nothing of the fight, the wait or its times. */
  it("says nothing of a wait out of sight", async () => {
    const id = await t.game();
    await t.send(id, "A_hold", "b2");
    await t.pass(id, 3 * HOP);
    await t.unit(id, "soldier", "b2", 2);
    await t.raider(id, "b2");
    await qaSetIntel(t.world, id, 2, "b2", 100);
    await t.pass(id, HOUR);
    const [own] = (await t.view(id)).wagons.own;
    assert.deepEqual(Object.keys(own ?? {}).sort(), ["away", "cargo", "destination", "id"]);
  });

  /** Guards the upkeep line counting only Wagons in sight, and counting one again once it is back in sight. */
  it("counts no Wagon out of sight in the upkeep", async () => {
    const id = await t.game();
    await t.unit(id, "soldier", "A_hold", 0);
    await t.send(id, "b2", "A_hold");
    await t.pass(id, HOP);
    assert.deepEqual((await t.view(id)).upkeep.arriving, []);
    await t.pass(id, HOP + MIN);
    assert.deepEqual((await t.view(id)).upkeep.arriving, FOOD);
  });

  /** Guards a loss out of sight: told at once with its cargo and time, without a place, and none stored. */
  it("names no place for a loss its owner cannot see", async () => {
    const id = await t.game({}, UNSEEN_B2);
    await t.raider(id, "b2");
    const entering = await t.send(id, "A_hold", "b1");
    await t.pass(id, 3 * HOP);
    const leaving = await t.send(id, "b1", "A_hold");
    await t.pass(id, HOP);
    const losses = (await t.view(id)).losses;
    assert.deepEqual(losses, [
      { unitId: entering, kind: "wagon", space: null, lostAt: 4 * HOP, cargo: FOOD },
      { unitId: leaving, kind: "wagon", space: null, lostAt: 4 * HOP, cargo: FOOD },
    ].sort((a, b) => a.unitId.localeCompare(b.unitId)));
    const stored = await t.db.pool.query("SELECT space FROM losses WHERE game_id = $1", [id]);
    assert.deepEqual(stored.rows, [{ space: null }, { space: null }]);
    // Sight of the space later does not bring the place back.
    await t.unit(id, "scout", "b2", 0);
    assert.deepEqual((await t.view(id)).losses.map((loss) => loss.space), [null, null]);
  });

  /** Guards a loss in sight keeping its place, also when a unit of the owner is what gives the sight. */
  it("names the place of a loss its owner sees", async () => {
    const id = await t.game();
    await t.raider(id, "b2");
    await t.unit(id, "scout", "hub", 0);
    const wagonId = await t.send(id, "A_hold", "b2");
    await t.pass(id, 4 * HOP);
    assert.deepEqual((await t.view(id)).losses.map((loss) => [loss.unitId, loss.space]), [[wagonId, "b2"]]);
  });

  /** Guards a Soldier lost in another space in the same millisecond giving no sight, whichever fight's round runs first. */
  it("names no place when a Soldier that saw it falls elsewhere in the same instant", async () => {
    for (const wagonsFightFirst of [true, false]) {
      const rules = { vision_radius_hops: 1, unit_vision_radius_hops: 1, raider_hit_percent: 100, soldier_health: 1 };
      const id = await t.game(rules, UNSEEN_B2);
      // At `b2` another seat's Soldier protects the Wagon; its owner sees it only through its own at `b1`.
      const fight = async (space: string, seat: number): Promise<void> => {
        await t.unit(id, "soldier", space, seat);
        await t.raider(id, space);
        await qaSetIntel(t.world, id, seat, space, 100);
      };
      const fights = [(): Promise<void> => fight("b2", 2), (): Promise<void> => fight("b1", 0)];
      // The Wagon is in `b2` when the fight there starts, so it is held until the fight is over.
      const wagonId = await t.send(id, "A_hold", "b1");
      await t.pass(id, 4 * HOP);
      for (const start of wagonsFightFirst ? fights : fights.toReversed()) {
        await start();
      }
      assert.equal((await t.view(id)).losses.length, 0, "control: waiting under the fight");
      await t.pass(id, HOUR);
      const losses = (await t.view(id)).losses;
      assert.deepEqual(
        losses.filter((loss) => loss.kind === "wagon").map((loss) => [loss.unitId, loss.space]),
        [[wagonId, null]],
        `wagon's fight first: ${String(wagonsFightFirst)}`,
      );
      assert.deepEqual(losses.filter((loss) => loss.kind === "soldier").map((loss) => loss.space), ["b1"], "control");
    }
  });
});
