/**
 * Covers that the map generator's output stays the same, seed for seed (#368): whole maps, and refusals, over a spread
 * of seeds at both sizes and under settings that take its rarer paths. The settings are fixed here, so tuning the
 * defaults does not move the digests. A change that is meant to alter maps bumps `MAP_GENERATOR_VERSION` and records
 * the new digests (the failure message shows them).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { generateMap } from "../src/world/map-pick.ts";
import { buildMap } from "../src/world/mapgen.ts";
import { resolveRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";

const SETTINGS: Partial<Ruleset> = {
  unit_seconds_per_hop: 600,
  rough_terrain_time_percent: 200,
  road_time_percent: 50,
  map_towns_per_domain: 2,
  map_town_distance_hexes: 3,
  map_outer_towns_per_domain: 2,
  map_outer_town_min_steps: 6,
  map_outer_town_max_steps: 18,
  map_outward_pull: 3,
  map_forest_percent: 35,
  map_forest_min_hexes: 15,
  map_forest_max_hexes: 25,
  map_mountain_percent: 7,
  map_range_min_length: 6,
  map_range_max_length: 8,
  map_range_hill_percent: 55,
  map_hill_group_percent: 12,
  map_hill_group_min_hexes: 6,
  map_hill_group_max_hexes: 10,
  map_lake_percent: 5,
  map_lake_min_hexes: 6,
  map_lake_max_hexes: 10,
  map_rivers_per_1000_edge_hexes: 26,
  map_river_min_length_percent: 56,
  map_river_max_length_percent: 94,
  map_bridge_max_hexes: 3,
  map_bridge_detour_hexes: 2,
  map_starting_scouts: 1,
  map_starting_soldiers: 1,
  map_fair_market_percent: 35,
  map_fair_town_percent: 35,
  map_fair_outer_percent: 50,
  map_fair_edge_percent: 80,
  build_range_hexes: 3,
  map_stone_deposits: 10,
  map_ore_deposits: 8,
  map_gold_deposits: 3,
  map_deposit_min_percent: 85,
  map_timber_spots: 4,
  map_start_timber_spots: 2,
  map_fish_spots: 4,
  map_start_fish_spots: 2,
  map_farm_room: 1,
  map_worth_deposit: 100,
  map_worth_timber: 25,
  map_worth_fish: 25,
  map_worth_farm: 5,
  map_fair_worth_percent: 25,
  map_candidates: 10,
  map_candidates_max: 300,
};

const LAYOUTS = {
  4: {
    map_hold_spacing_hexes: 9,
    map_capital_radius_hexes: 2,
    map_outer_width_hexes: 7,
    map_river_width: 2,
  },
  8: {
    map_hold_spacing_hexes: 6,
    map_capital_radius_hexes: 3,
    map_outer_width_hexes: 10,
    map_river_width: 3,
    map_stone_deposits: 18,
    map_ore_deposits: 14,
    map_gold_deposits: 5,
  },
} as const;

/** One digest of what each seed gives: its whole map, or why it was refused. */
function digest(
  players: 4 | 8,
  overrides: Partial<Ruleset>,
  seeds: readonly number[],
  make: (seed: number, players: number, config: Ruleset) => unknown,
): string {
  const config = resolveRuleset({ ...SETTINGS, ...LAYOUTS[players], ...overrides }, players);
  const hash = createHash("sha256");
  for (const seed of seeds) {
    let outcome: string;
    try {
      outcome = JSON.stringify(make(seed, players, config));
    } catch (error) {
      assert.ok(error instanceof RangeError);
      outcome = `refused: ${error.message}`;
    }
    hash.update(`${String(seed)} ${outcome}\n`);
  }
  return hash.digest("hex");
}

const upTo = (count: number): number[] => Array.from({ length: count }, (_, seed) => seed);

const CASES: readonly {
  name: string;
  overrides: Partial<Ruleset>;
  seeds: readonly number[];
  expected: Record<4 | 8, string>;
}[] = [
  {
    name: "the two layouts",
    overrides: {},
    seeds: [...upTo(60), 1234, 99_999, 4_294_967_295],
    expected: {
      4: "a56bc15049c6ea0b5f56ee5cbd9320b48fedb9aef36380ee6c8a871edaeb539c",
      8: "be5abd8488705439e0aa3b6b915f78209869a2dc1bfe62d961dabefb1fd254c7",
    },
  },
  {
    // Narrow limits and more towns: many tries are taken back, and some seeds are refused.
    name: "narrow travel time limits",
    overrides: { map_outer_towns_per_domain: 3, map_outer_town_min_steps: 11, map_outer_town_max_steps: 15 },
    seeds: upTo(30),
    expected: {
      4: "6d8090b747be4837120f55d0e6ca845ddd244bd07a50770619af6e597a2a7aaf",
      8: "bcc17964ed36c45d407376f1fc5560d4161d0775e3b86626ca17670c3d09679e",
    },
  },
  {
    // Full of water: long bridges are shortened, roads double back and edge roads move to dry land.
    name: "flooded maps",
    overrides: { map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100, map_bridge_max_hexes: 1 },
    seeds: [...upTo(20), 519, 618],
    expected: {
      4: "8ba12c9244949f9b2b84b7fa936215843274aa0fea788ffd20ab3561d5545adf",
      8: "626b7b6845160b82500e9e3f1489bcce0330cf67fc2cd34c3f5d62d425be2b0a",
    },
  },
  {
    // The layout on which a road once doubled back over itself.
    name: "a flooded map with a road that would double back",
    overrides: {
      map_hold_spacing_hexes: 8,
      map_capital_radius_hexes: 1,
      map_outer_width_hexes: 8,
      map_lake_percent: 100,
      map_rivers_per_1000_edge_hexes: 100,
    },
    seeds: [261, 342, 10_653],
    expected: {
      4: "d162884e48a42348e299b26a4096a54e11d170b92a753c2aef2f9ea9ca7a0d2a",
      8: "be4bbc46146fdcf19a6fa47074c709264ece040af750c1b7d3f786e7a306c063",
    },
  },
  {
    name: "other roads, towns and ground",
    overrides: {
      map_bridge_detour_hexes: 10,
      map_towns_per_domain: 3,
      map_outer_towns_per_domain: 4,
      map_forest_percent: 100,
      map_mountain_percent: 30,
      rough_terrain_time_percent: 135,
      road_time_percent: 33,
      unit_seconds_per_hop: 437,
    },
    seeds: upTo(20),
    expected: {
      4: "907811733eba415c5c2cd7b3579116e7c8dca7aa5601c7b3ca65b3cf81d47c34",
      8: "72f92eec5a6e3ac507d6e398887f5112798bc0a943c39d015ddc1958033f90c6",
    },
  },
];

const PICKED: Record<4 | 8, string> = {
  4: "655377a039dc79ad0b6c7cf3c78d37d6d52db3ed7f29d99479ae57ba92cbf58d",
  8: "56b70b3ecfa7c62d99fffc70a3b5e3e57d8cf4e6eec9194b6f9778e03cfbcb71",
};

describe("map generator output", () => {
  for (const { name, overrides, seeds, expected } of CASES) {
    for (const players of [4, 8] as const) {
      /** Guards that every seed gives the candidate, or the refusal, it gave when this generator version was recorded. */
      it(`is unchanged for ${name}, ${String(players)} players`, () => {
        assert.equal(digest(players, overrides, seeds, buildMap), expected[players]);
      });
    }
  }

  for (const players of [4, 8] as const) {
    /** Guards the choice among the candidates: which one a game gets for a seed. */
    it(`picks the same map for a seed, ${String(players)} players`, () => {
      assert.equal(digest(players, {}, [1, 2, 3], generateMap), PICKED[players]);
    });
  }
});
