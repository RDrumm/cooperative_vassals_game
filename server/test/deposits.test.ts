/**
 * Covers where the generator puts deposits of stone, ore and gold (#395), on candidate maps: that they lie where a
 * deposit may, however the map turns out, and that the amounts and the share past the starting towns are followed. What every game's map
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
   * and each where exactly one player could build (within 3 spaces of a hold, town or reserved outer town of theirs).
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
          assert.equal(reaching.length, 1, `${label}: players who could build there`);
        }
        const order = map.spaces.filter((id) => id in map.deposits);
        assert.deepEqual(Object.keys(map.deposits), order, "listed in the order of the spaces");
      }
    }
  });

  /**
   * Guards Must 2 and the amounts: each kind is filled up to its setting (these maps have hills enough, though a map can
   * run out and end below it), gold is the rarest, and most deposits lie beyond the holds.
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
   * Guards where the filling deposits go (designer, 2026-12-28): the outer ring starts past the starting towns, and the
   * setting is the share of the draws that go there. The filling ones are those a map has beyond what it gets with all
   * amounts 0.
   */
  it("fills in mostly past the starting towns", () => {
    const none = { map_stone_deposits: 0, map_ore_deposits: 0, map_gold_deposits: 0 };
    for (const players of PLAYER_COUNTS) {
      const share = (percent: number): number => {
        const config = resolveRuleset({ map_deposit_outer_percent: percent }, players);
        const bare = new Map(builtMaps(20, players, resolveRuleset({ ...none }, players), 90));
        const filled = builtMaps(20, players, config, 90).flatMap(([seed, map]) => {
          const ruled = (bare.get(seed) as GameMap).deposits;
          const ring = fromCentre(map.domains[0]?.hold as string) + config.map_town_distance_hexes;
          return Object.keys(map.deposits)
            .filter((id) => !(id in ruled))
            .map((id) => fromCentre(id) > ring);
        });
        assert.ok(filled.length > 100, String(filled.length));
        return filled.filter(Boolean).length / filled.length;
      };
      const [all, set, never] = [share(100), share(defaultRuleset(players).map_deposit_outer_percent), share(0)];
      // Not 0 at 0 percent: the hills nearer the centre run out, more so with more players.
      assert.ok(all >= 0.97 && never < set - 0.1, `${String(all)} ${String(set)} ${String(never)}`);
      assert.ok(set >= 0.7 && set <= 0.9, String(set));
    }
  });

  /**
   * Guards that what the rules need is placed even when an amount is smaller: with
   * all amounts 0, every seat still has at least one near, gold for no more seats than the rules ask.
   */
  it("places what the rules need whatever the amounts", () => {
    const none = { map_stone_deposits: 0, map_ore_deposits: 0, map_gold_deposits: 0 };
    const bare = builtMaps(10, 4, resolveRuleset(none, 4), 90);
    assert.ok(count(bare, "gold").every((found) => found === 2), count(bare, "gold").join());
    assert.ok(count(bare, "stone").every((found) => found >= 1));
    assert.ok(count(bare, "ore").every((found) => found >= 1));
  });
});
