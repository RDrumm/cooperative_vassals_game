/**
 * What was already hidden or refused before towns and finished buildings gave vision (#587), and must stay so. Written
 * to pass on the code from before and after. The fixture map is the road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold`
 * with `c1` off `hub`, then `C_hold`; seat 0 sees `A_hold`, `a1` and `a2` from its hold. Seat 0 owns the towns `a1` and
 * `a2`, seat 1 `b1`; `b2` is an unclaimed outer town reserved for seat 0.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AppError } from "../src/errors.ts";
import { removeBuilding } from "../src/world/builders.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { qaSendWagon, qaSetIntel } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import type { SeatView } from "../src/world/view.ts";
import { spawnUnit } from "../src/world/units.ts";
import { BuilderWorld, HOUR, MIN } from "./builder-helpers.ts";
import { withoutTownNames } from "./helpers.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";

const OWNED = withTowns(FIXTURE_MAP, [["a1", "a2"], ["b1"]]);
const MAP: StoredMap = {
  ...OWNED,
  domains: OWNED.domains.map((domain) => (domain.seat === 0 ? { ...domain, outerTowns: ["b2"] } : domain)),
};

describe("what stays hidden about vision", () => {
  const t = new BuilderWorld({ wagon_seconds_per_hop: 600 });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (map: StoredMap = MAP): Promise<string> => t.game({}, { map });

  /** Stores a building or site as if it had been built, without Builders or Wagons. */
  async function put(id: string, seat: number, space: string, built: boolean, revealed = true): Promise<void> {
    await t.db.pool.query(
      `INSERT INTO buildings (game_id, seat, kind, space, access, built, revealed) VALUES ($1, $2, 'farm', $3, $3, $4, $5)`,
      [id, seat, space, built, revealed],
    );
  }

  const unseen = (view: SeatView, space: string): void => {
    assert.equal(view.vision.includes(space), false, `${space} in vision`);
    assert.equal(view.intel.some((entry) => entry.space === space), false, `intel on ${space}`);
  };

  const notSent = async (id: string, space: string): Promise<void> => {
    await spawnUnit(t.world, { gameId: id, seat: 1, kind: "scout", space });
    await t.raider(id, space);
    const seen = await t.view(id);
    unseen(seen, space);
    assert.deepEqual([seen.units.allies.filter((unit) => unit.space === space), seen.units.enemies], [[], []]);
  };

  /** Guards a build site giving its owner no vision or intel, whether or not others see it yet. */
  it("shows nothing around an own build site", async () => {
    const id = await game();
    await put(id, 0, "c1", false);
    await notSent(id, "c1");
    await put(id, 0, "b1", false, false);
    await notSent(id, "b1");
  });

  /** Guards another seat's finished building and town giving the viewer no vision or intel. */
  it("shows nothing around another seat's building or town", async () => {
    const id = await game();
    await put(id, 1, "c1", true);
    await notSent(id, "c1");
    await notSent(id, "b1");
  });

  /** Guards an unclaimed outer town giving nobody vision or intel, the seat it is reserved for included. */
  it("shows nothing around an unclaimed outer town", async () => {
    const id = await game();
    await notSent(id, "b2");
    unseen(await t.view(id, 2), "b2");
  });

  /** Guards a building giving no intel: a raider on it with no fight is not sent to its owner, even after hours. */
  it("hides an unscouted raider on an own finished building", async () => {
    const id = await game();
    await put(id, 0, "c1", true);
    const raider = await t.raider(id, "c1");
    await t.pass(id, 5 * HOUR);
    const seen = await t.view(id);
    assert.deepEqual(seen.units.enemies, []);
    assert.equal(seen.intel.some((entry) => entry.space === "c1"), false);
    assert.equal(JSON.stringify(seen).includes(raider), false);
  });

  /** Guards another seat being sent nothing of a seat's buildings beyond seat, space, kind and whether built. */
  it("sends another seat only what a building is", async () => {
    const id = await game();
    await put(id, 0, "c1", true);
    const other = await t.view(id, 1);
    assert.deepEqual(other.buildings.others, [{ seat: 0, space: "c1", kind: "farm", built: true }]);
    assert.deepEqual(other.buildings.own, []);
    for (const space of ["a1", "a2"]) {
      unseen(other, space);
    }
  });

  /** Guards no seat being sent anything of a raider camp, also one next to a town or a finished building. */
  it("sends no seat anything about a camp", async () => {
    const id = await game();
    await put(id, 0, "c1", true);
    const camps = await t.db.pool.query<{ id: string }>(
      "INSERT INTO camps (game_id, space, trolls, warriors) VALUES ($1, 'hub', 1, 2), ($1, 'b2', 0, 1) RETURNING id",
      [id],
    );
    for (const seat of [0, 1, 2]) {
      const sent = JSON.stringify(withoutTownNames(await t.view(id, seat)));
      for (const camp of camps.rows) {
        assert.equal(sent.includes(camp.id), false);
      }
      assert.equal(/camp|troll|warrior|ruin/i.test(sent), false);
    }
  });

  /** Guards the place of a loss out of sight: a Wagon destroyed where its owner sees nothing is not placed. */
  it("names no place for a Wagon lost out of sight", async () => {
    // Its own map: the Wagon's two ends are the seat's, with a space it does not see between them.
    const id = await game(withTowns(FIXTURE_MAP, [["a2", "b1"]]));
    await t.raider(id, "b2");
    await qaSendWagon(t.world, id, { seat: 0, from: "a2", to: "b1", cargo: [{ good: "food", amount: 1 }] });
    await t.pass(id, 30 * MIN);
    assert.deepEqual((await t.view(id)).losses.map((loss) => [loss.kind, loss.space]), [["wagon", null]]);
    assert.deepEqual((await t.view(id, 1)).losses, []);
  });

  /** Guards removal refusing another seat's building and an empty space as one answer, and removing an own site. */
  it("removes only an own site, and answers anything else as nothing", async () => {
    const id = await game();
    await put(id, 0, "c1", false);
    await put(id, 0, "hub", true);
    const nothing = (error: unknown): boolean =>
      error instanceof AppError && error.statusCode === 404 && error.code === "building_not_found";
    const remove = (seat: number, space: string): Promise<void> =>
      removeBuilding(t.world, { gameId: id, seat, accountId: NO_PLAYER, space });
    await assert.rejects(remove(1, "c1"), nothing);
    await assert.rejects(remove(1, "hub"), nothing);
    await assert.rejects(remove(0, "a1"), nothing);
    await remove(0, "c1");
    assert.deepEqual((await t.view(id)).buildings.own.map((one) => one.space), ["hub"]);
    // A raider's intel set by hand still follows the old rule: intel alone, out of vision, shows nothing.
    await t.raider(id, "c1");
    await qaSetIntel(t.world, id, 0, "c1", 100);
    assert.deepEqual((await t.view(id)).units.enemies, []);
  });
});
