/** Covers the map generator's terrain over many seeds (#346, #356): ranges, amounts, sizes, the pull outwards and clump shape. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { neighbourIds } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { defaultRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import {
  SEEDS,
  only,
  ONE_FOREST,
  ONE_HILL_GROUP,
  ONE_LAKE,
  ONE_RIVER,
  riverLengths,
  BARE,
  spacesOf,
  isJoinedLine,
  extent,
  share,
} from "./fixtures/mapgen.ts";

const ONE_RANGE = { map_mountain_percent: 1 };

describe("map generator: terrain over many seeds", () => {
  /**
   * Guards ranges: a joined line of mountains, shorter than a river, with hills beside it when the chance is 100, on every
   * map, and stretched out rather than cut short on most (short ones are kept, designer, 2026-12-18).
   */
  it("makes mountain ranges short lines with hills beside them", () => {
    const config = defaultRuleset(8);
    assert.ok(config.map_range_max_length < riverLengths(8)[0]);
    let long = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_RANGE, map_range_hill_percent: 100 });
      const mountains = spacesOf(map, "mountains");
      assert.ok(mountains.length <= config.map_range_max_length);
      assert.ok(isJoinedLine(map, "mountains"), `seed ${String(seed)}: not one line`);
      const holds = new Set(map.domains.map((domain) => domain.hold));
      for (const id of mountains) {
        for (const next of neighbourIds(map, id).filter((each) => !holds.has(each) && !map.capital.includes(each))) {
          assert.ok(["mountains", "hills"].includes(map.terrain[next] as string), `${next} beside a mountain`);
        }
      }
      long += extent(mountains) >= config.map_range_min_length / 2 ? 1 : 0;
    }
    assert.ok(long / 300 > 0.65, `only ${String(long)} of 300 ranges are stretched out`);
  });

  /** Guards the amount settings: 0 of a feature means none of its terrain, and more means more of it. */
  it("follows each feature's amount", () => {
    for (const [kind, one, many] of [
      ["forest", ONE_FOREST, { map_forest_percent: 17 }],
      ["mountains", ONE_RANGE, { map_mountain_percent: 6 }],
      ["hills", ONE_HILL_GROUP, { map_hill_group_percent: 7 }],
      ["lake", ONE_LAKE, { map_lake_percent: 7 }],
      ["river", ONE_RIVER, { map_rivers_per_1000_edge_hexes: 74 }],
    ] as const) {
      const total = (amounts: Partial<Ruleset>): number =>
        SEEDS.reduce((sum, seed) => sum + spacesOf(only(seed, amounts), kind).length, 0);
      assert.equal(total({}), 0, kind);
      const few = total(one);
      assert.ok(few > 0 && total(many) > few * 3, `${kind}: ${String(few)} then ${String(total(many))}`);
    }
  });

  /**
   * Guards that terrain scales with the map (designer, 2026-12-19): with the same settings, forests drawn alone cover
   * about their percentage of the land outside the capital on a small map and on one about twice as wide, less what
   * overlaps, and the default rivers cover about the same share of both.
   */
  it("keeps the share of terrain on a larger map", () => {
    const large = { map_hold_spacing_hexes: 12, map_capital_radius_hexes: 8, map_outer_width_hexes: 20 };
    const covered = (kind: MapTerrain, overrides: Partial<Ruleset>): number => {
      const maps = Array.from({ length: 30 }, (_, seed) => only(seed, { ...BARE, ...overrides }));
      return share(maps, (maps[0] as GameMap).capital.length === 37 ? 3 : 8, 100, (terrain) => terrain === kind);
    };
    for (const size of [{}, large]) {
      const forest = covered("forest", { map_forest_percent: 20, ...size });
      assert.ok(forest > 0.14 && forest <= 0.21, `forest covers ${String(forest)}`);
    }
    const rivers = { map_rivers_per_1000_edge_hexes: defaultRuleset(8).map_rivers_per_1000_edge_hexes };
    const ratio = covered("river", { ...rivers, ...large }) / covered("river", rivers);
    assert.ok(ratio > 0.75 && ratio < 1.25, `rivers: ${String(ratio)} times the share`);
  });

  /** Guards the size settings: over many maps a lone lake takes every size from its smallest to its largest, and no other. */
  it("draws sizes from the smallest to the largest", () => {
    const sizes = new Set<number>();
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_LAKE, map_lake_min_hexes: 7, map_lake_max_hexes: 10 });
      const domainsFree = map.domains.every((domain) => neighbourIds(map, domain.hold).every((id) => map.terrain[id] === "open"));
      if (domainsFree) {
        sizes.add(spacesOf(map, "lake").length);
      }
    }
    assert.deepEqual([...sizes].sort((a, b) => a - b), [7, 8, 9, 10]);
  });

  /** Guards the pull towards the map edge (designer, 2026-12-18): the stronger it is, the less forest is near the holds. */
  it("pulls terrain outwards by the set strength", () => {
    const near = [0, 1, 2, 3].map((pull) => {
      const maps = Array.from({ length: 100 }, (_, seed) =>
        only(seed, { ...BARE, map_forest_percent: 20, map_outward_pull: pull }),
      );
      return share(maps, 4, 8, (terrain) => terrain === "forest");
    });
    assert.deepEqual(near, [...near].sort((a, b) => b - a));
    assert.ok((near[0] as number) > 2 * (near[2] as number), near.join(", "));
  });

  /**
   * Guards that clumps grow compact. In a forest of about 40 hexes, over 100 seeds, a hex has about 4.6 forest
   * neighbours on average, against about 3.7 when a clump grows without favouring filled-in hexes.
   */
  it("grows compact clumps", () => {
    let total = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const map = only(seed, { ...BARE, map_forest_percent: 4, map_forest_min_hexes: 30, map_forest_max_hexes: 50 });
      const forest = spacesOf(map, "forest");
      const beside = forest.flatMap((id) => neighbourIds(map, id).filter((next) => map.terrain[next] === "forest"));
      total += beside.length / forest.length;
    }
    assert.ok(total / 100 > 4.2, `${String(total / 100)} neighbours on average`);
  });
});
