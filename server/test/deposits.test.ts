/**
 * Covers where the generator puts deposits of stone, ore and gold (#395), on candidate maps: that they lie where a
 * deposit may, however the map turns out, and that the amounts and the outer share are followed. What every game's map
 * promises each player is in `map-rules.maps.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEPOSIT_KINDS } from "../src/world/deposits.ts";
import type { DepositKind } from "../src/world/deposits.ts";
import { hexDistance, neighbourIds, parseSpaceId } from "../src/world/mapgen.ts";
import type { GameMap } from "../src/world/mapgen.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import { builtMaps, fromCentre } from "./fixtures/mapgen.ts";

const count = (maps: readonly [number, GameMap][], kind: DepositKind): number[] =>
  maps.map(([, map]) => Object.values(map.deposits).filter((each) => each === kind).length);

/** The share of all the maps' deposits that lie farther out than the holds. */
function outerShare(maps: readonly [number, GameMap][]): number {
  const beyond = maps.flatMap(([, map]) => {
    const holds = fromCentre(map.domains[0]?.hold as string);
    return Object.keys(map.deposits).map((id) => fromCentre(id) > holds);
  });
  return beyond.filter(Boolean).length / beyond.length;
}

describe("resource deposits", () => {
  /**
   * Guards Musts 1 and 7: deposits lie on hills, ore beside mountains, never on a road, hold, town or in the capital,
   * and never where two players could both build (within 3 spaces of a hold, town or reserved outer town of each).
   */
  it("puts them only where a deposit may be", () => {
    for (const players of PLAYER_COUNTS) {
      for (const [seed, map] of builtMaps(20, players, defaultRuleset(players), 90)) {
        const used = new Set([
          ...map.capital,
          ...map.roads.flatMap((road) => [road.from, road.to]),
          ...map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]),
        ]);
        for (const [id, kind] of Object.entries(map.deposits)) {
          const label = `${String(players)} players, seed ${String(seed)}: ${kind} at ${id}`;
          assert.equal(map.terrain[id], "hills", label);
          assert.ok(kind !== "ore" || neighbourIds(map, id).some((next) => map.terrain[next] === "mountains"), label);
          assert.ok(!used.has(id), label);
          const reaching = map.domains.filter((domain) =>
            [domain.hold, ...domain.towns, ...domain.outerTowns].some(
              (place) => hexDistance(parseSpaceId(place), parseSpaceId(id)) <= 3,
            ),
          );
          assert.ok(reaching.length <= 1, `${label}: ${String(reaching.length)} players`);
        }
        const order = map.spaces.filter((id) => id in map.deposits);
        assert.deepEqual(Object.keys(map.deposits), order, "listed in the order of the spaces");
      }
    }
  });

  /**
   * Guards Must 2 and the amounts: each kind is filled up to its setting, which may only be passed by the ones the rules
   * need; gold is the rarest, and most deposits lie in the outer ring.
   */
  it("places the set amounts, gold rare, mostly in the outer ring", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const maps = builtMaps(20, players, config, 90);
      const wanted = {
        stone: config.map_stone_deposits,
        ore: config.map_ore_deposits,
        gold: config.map_gold_deposits,
      };
      for (const kind of DEPOSIT_KINDS) {
        assert.ok(count(maps, kind).every((found) => found === wanted[kind]), `${kind}: ${count(maps, kind).join()}`);
      }
      assert.ok(wanted.gold < wanted.ore && wanted.gold < wanted.stone);
      assert.ok(outerShare(maps) >= 0.75, String(outerShare(maps)));
    }
  });

  /**
   * Guards that the outer share is a setting, and that what the rules need is placed even when an amount is smaller: with
   * all amounts 0, every seat still has at least one near, gold for no more seats than the rules ask.
   */
  it("follows the outer share, and places what the rules need whatever the amounts", () => {
    const none = { map_stone_deposits: 0, map_ore_deposits: 0, map_gold_deposits: 0 };
    const bare = builtMaps(10, 4, resolveRuleset(none, 4), 90);
    assert.ok(count(bare, "gold").every((found) => found === 2), count(bare, "gold").join());
    assert.ok(count(bare, "stone").every((found) => found >= 1));
    assert.ok(count(bare, "ore").every((found) => found >= 1));
    const outward = builtMaps(20, 4, resolveRuleset({ map_deposit_outer_percent: 100 }, 4), 90);
    const inward = builtMaps(20, 4, resolveRuleset({ map_deposit_outer_percent: 0 }, 4), 90);
    assert.ok(outerShare(outward) > outerShare(inward) + 0.05, `${String(outerShare(outward))} ${String(outerShare(inward))}`);
  });
});
