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
  map_outer_town_min_minutes: 30,
  map_outer_town_max_minutes: 90,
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
  map_near_minutes: 30,
  map_farm_room: 4,
  map_candidates: 10,
  map_candidates_max: 300,
};

const LAYOUTS = {
  4: {
    map_hold_spacing_hexes: 9,
    map_capital_radius_hexes: 2,
    map_outer_width_hexes: 7,
    map_river_width: 2,
    map_access_seats: 2,
  },
  8: {
    map_hold_spacing_hexes: 6,
    map_capital_radius_hexes: 3,
    map_outer_width_hexes: 10,
    map_river_width: 3,
    map_access_seats: 3,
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
      4: "00a728cf955347effb6c40007d193c503dee7d06e1f36221719ac814fe94ae8b",
      8: "2f103c9bae6f24c0803fc0038524e8ea2816aa45ff0ec6a78e086e0e61c80541",
    },
  },
  {
    // Narrow limits and more towns: many tries are taken back, and some seeds are refused.
    name: "narrow travel time limits",
    overrides: { map_outer_towns_per_domain: 3, map_outer_town_min_minutes: 55, map_outer_town_max_minutes: 75 },
    seeds: upTo(30),
    expected: {
      4: "738f1880c2a8a2f3d5b6b17635990e2bc2fdb96798676352e0448f279dfddda4",
      8: "5b38469dd5dcf326982756cb6d2e4f5cfeaf4c1f14d0525a1960b03da4729bfe",
    },
  },
  {
    // Full of water: long bridges are shortened, roads double back and edge roads move to dry land.
    name: "flooded maps",
    overrides: { map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100, map_bridge_max_hexes: 1 },
    seeds: [...upTo(20), 519, 618],
    expected: {
      4: "83716e343451de02b5bbfa8f1c77db6da2148bfc2ba92ec97e7723b775ed3e25",
      8: "93f6f9ce9cf323f67495bb2ff5591124ee4fe710bcb96fef063967e35000453a",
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
    seeds: [306, 376, 2277],
    expected: {
      4: "8a85f2abe9c73e4d24e2b3b52799fb0f9c7ecda292edcbcf78cdbe555dd07138",
      8: "adad7c669bc166b353807825fa3372c9afaeef9302911b6ce623cdde8c814736",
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
      4: "a501232c0c16a3b9260a289eb8c2a0230edb397c2755bf8005102c737d685304",
      8: "6ffcf3a1b0e0c4eb2cd7bd7f4b58473b3388f81a3da749ade5c8ef71fff67cf9",
    },
  },
];

const PICKED: Record<4 | 8, string> = {
  4: "ee67e1890541df2176bbcd25ee97de04e627059b9dc59109d86cb77e046cc5f6",
  8: "0e2a319f4cd8bcce90bfb6749feb1f52432c4491676084ca86738fac76f2037c",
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
