/**
 * What was already hidden or refused about Builders before an own Builder was hidden outside vision (#554), and must
 * stay so. The queue commands' refusals (another seat, a frozen seat, a stranger) and where another seat's Builder is
 * shown are in `builds.test.ts`; the places of lost bearers are in `noncombatants.test.ts`. The fixture map is the road
 * `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub` and `C_hold` beside `c1`. A Builder's hop takes 5
 * minutes.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { qaSetIntel } from "../src/world/qa.ts";
import { BuilderWorld, HOP, HOUR, REPAIR } from "./builder-helpers.ts";

describe("what stays hidden about Builders", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** Guards another seat's view holding no job, slot, state or repair, in its vision or not, working or lost. */
  it("tells another seat nothing of a queue, a job or a loss", async () => {
    for (const vision of [1, 9]) {
      const id = await t.game({ vision_radius_hops: vision });
      await t.damage(id, "a2", "b1");
      const jobs = [await t.add(id, "a2"), await t.add(id, "b1")];
      const hidden = async (): Promise<void> => {
        const other = await t.view(id, 1);
        assert.deepEqual([other.builds, other.losses], [[], []]);
        assert.deepEqual(other.units.builders.map((one) => [one.slot, one.state, one.jobId, one.repair]), [[0, "at_hold", null, null]]);
        for (const seen of other.units.otherBuilders) {
          assert.deepEqual(Object.keys(seen).sort(), ["seat", "space", "travel"]);
        }
        const text = JSON.stringify(other);
        assert.equal(jobs.some((job) => text.includes(job)), false);
      };
      await hidden();
      await t.pass(id, 2 * HOP + REPAIR / 2);
      await hidden();
      await t.raider(id, "a2");
      assert.equal((await t.view(id)).losses.length, 1);
      await hidden();
    }
  });

  /** Guards Builders giving no vision, walking or at work. */
  it("gives its owner no vision", async () => {
    const id = await t.game({ vision_radius_hops: 1 });
    const before = (await t.view(id)).vision;
    await t.damage(id, "b1");
    await t.add(id, "b1");
    for (const wait of [2 * HOP, 3 * HOP, HOUR]) {
      await t.pass(id, wait);
      assert.deepEqual((await t.view(id)).vision, before);
    }
  });

  /** Guards only a bearer's or a Builder's loss being able to go without a place: a Soldier's and a Wagon's always has one. */
  it("never stores a Soldier or Wagon loss without a place", async () => {
    const id = await t.game();
    for (const [kind, cargo] of [["soldier", null], ["wagon", "[]"]]) {
      await assert.rejects(
        t.db.pool.query(
          `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, cargo)
           VALUES ($1, 0, gen_random_uuid(), $2, NULL, 0, $3)`,
          [id, kind, cargo],
        ),
        /losses_space_known/,
      );
    }
  });

  /** Guards a Soldier's loss keeping its place when the seat can no longer see it. */
  it("tells the owner where an unseen Soldier fell", async () => {
    const id = await t.game({ vision_radius_hops: 1, raider_hit_percent: 100, soldier_health: 1 });
    await t.soldier(id, "b1", 0);
    await t.raider(id, "b1");
    await qaSetIntel(t.world, id, 0, "b1", 100);
    await t.pass(id, HOUR);
    assert.deepEqual((await t.view(id)).losses.map((loss) => [loss.kind, loss.space]), [["soldier", "b1"]]);
  });
});
