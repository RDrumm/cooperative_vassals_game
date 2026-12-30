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
  map_starting_builders: 1,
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
      4: "dfefd77d197fc902980cc46d50babe1c23edbe82fffef016f1b29d155e1ef455",
      8: "0ec0f6cb78bc399251374ece34cf49c00e3e0e3173b22925c444187166b89c4f",
    },
  },
  {
    // Narrow limits and more towns: many tries are taken back, and some seeds are refused.
    name: "narrow travel time limits",
    overrides: { map_outer_towns_per_domain: 3, map_outer_town_min_steps: 11, map_outer_town_max_steps: 15 },
    seeds: upTo(30),
    expected: {
      4: "f93555391484ec8c260cc4e376e86223e24bb25a664416099237e12b4d85d651",
      8: "ea1756e63393cbee8a8e0a2453cffb1b7637a73750e43741e4edd5780f86b9cf",
    },
  },
  {
    // Full of water: long bridges are shortened, roads double back and edge roads move to dry land.
    name: "flooded maps",
    overrides: { map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100, map_bridge_max_hexes: 1 },
    seeds: [...upTo(20), 519, 618],
    expected: {
      4: "d23fa8d6b493b7776b296e5eb4570533821920a0ee7fb44cb7ea754467472d4d",
      8: "1966d30d39c023d3c977306585bfdff25e5a0ceb6ccddf1ba2b8c53d17724630",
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
      4: "18e59529e54892eb6c60032824545509b8f9a5a81e26fd5b48a259205dd92fb3",
      8: "438f9bfca49f363c6b108c28ddc5798caf096e05151389529da1d5d5cf3ba338",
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
      4: "0fe625d9554f80fe16d208e748e46ede94cf4f81d10d8c60d9f93d6a9c027ceb",
      8: "b5350ada5db2f1c2990a75c887c22d504625570803aab369e0c1b8532f956d85",
    },
  },
];

const PICKED: Record<4 | 8, string> = {
  4: "57848a7a8c659a3edf7930b8865dcc252b1e5714fe1ce3983c52115942c37203",
  8: "0c0273e35a1a03d3e46bc17628852cef85fe016f06b9f545b5b5490a31b99554",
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
