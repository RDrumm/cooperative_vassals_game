/**
 * What was already hidden or refused about Wagons before an own Wagon was hidden outside vision (#586), and must stay
 * so, with what an own Wagon in sight is sent. Written to pass on the code from before and after. Losses of other seats'
 * Wagons are also in `wagons.test.ts`, upkeep in `upkeep-regression.test.ts`. The fixture map is the road
 * `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub`; seat 0 sees `A_hold`, `a1` and `a2`. A Wagon's hop
 * takes 10 minutes.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { qaSetIntel } from "../src/world/qa.ts";
import { WagonWorld, HOP } from "./wagon-helpers.ts";

describe("what stays hidden about Wagons", () => {
  const t = new WagonWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** Guards another seat getting a Wagon only in its vision, whatever its intel, and with no `arrivesAt` of its own. */
  it("sends another seat's Wagon only in vision, without its arrivesAt", async () => {
    const id = await t.game();
    const wagonId = await t.send(id, "A_hold", "b2");
    // Seat 1's Scout sees `c1` and `hub`, not `a1` or `a2`.
    await t.unit(id, "scout", "c1", 1);
    await qaSetIntel(t.world, id, 1, "a1", 100);
    for (const wait of [0, HOP, HOP]) {
      await t.pass(id, wait);
      const hidden = await t.view(id, 1);
      assert.deepEqual(hidden.wagons, { own: [], others: [] });
      assert.equal(JSON.stringify(hidden).includes(wagonId), false);
    }
    await t.pass(id, HOP);
    const [seen] = (await t.view(id, 1)).wagons.others;
    assert.deepEqual(Object.keys(seen ?? {}).sort(), ["cargo", "id", "seat", "travel"]);
    assert.deepEqual(Object.keys(seen?.travel ?? {}).sort(), ["arrivesAt", "departedAt", "destination", "from", "to"]);
  });

  /** Guards an own Wagon in sight being sent whole: step, destination, cargo and arrival time. */
  it("sends an owner their Wagon in sight with its step and arrival time", async () => {
    const id = await t.game();
    const wagonId = await t.send(id, "A_hold", "b2");
    await t.pass(id, HOP);
    assert.deepEqual((await t.view(id)).wagons.own, [{
      id: wagonId,
      travel: { from: "a1", to: "a2", departedAt: HOP, arrivesAt: 2 * HOP, destination: "b2" },
      cargo: [{ good: "food", amount: 7 }],
      arrivesAt: 4 * HOP,
    }]);
  });

  /** Guards the upkeep line: it counts a Wagon in sight for its owner, and nothing of it reaches another seat. */
  it("counts a Wagon in sight in its owner's upkeep only", async () => {
    const id = await t.game();
    await t.unit(id, "soldier", "A_hold", 0);
    await t.unit(id, "soldier", "B_hold", 1);
    await t.send(id, "a2", "A_hold");
    assert.deepEqual((await t.view(id)).upkeep.arriving, [{ good: "food", amount: 7 }]);
    assert.deepEqual((await t.view(id, 1)).upkeep.arriving, []);
  });

  /** Guards another seat learning nothing of a lost Wagon, seen by its owner or not. */
  it("tells no other seat of a lost Wagon", async () => {
    const id = await t.game();
    await t.raider(id, "a1");
    await t.raider(id, "b2");
    await t.send(id, "A_hold", "a2");
    await t.send(id, "b2", "A_hold");
    await t.pass(id, HOP);
    assert.equal((await t.view(id)).losses.length, 2, "control");
    assert.deepEqual([(await t.view(id, 1)).losses, (await t.view(id, 2)).losses], [[], []]);
  });

  /** Guards the loss list still refusing a Soldier, Scout or raid loss without a place, and an unknown kind. */
  it("refuses a Soldier, Scout or raid loss without a place, and an unknown kind", async () => {
    const id = await t.game();
    const loss = (kind: string, space: string | null, missing: string | null): Promise<unknown> =>
      t.db.pool.query(
        `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, missing)
         VALUES ($1, 0, gen_random_uuid(), $2, $3, 0, $4)`,
        [id, kind, space, missing],
      );
    await assert.rejects(loss("soldier", null, null), /losses_space_known/);
    await assert.rejects(loss("scout", null, '["food"]'), /losses_space_known/);
    await assert.rejects(
      t.db.pool.query(
        `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, cargo, robbed)
         VALUES ($1, 0, gen_random_uuid(), 'raid', NULL, 0, '[{"good":"food","amount":1}]', 'town')`,
        [id],
      ),
      /losses_space_known/,
    );
    await assert.rejects(loss("cart", "a1", null), /losses_kind_check/);
  });
});
