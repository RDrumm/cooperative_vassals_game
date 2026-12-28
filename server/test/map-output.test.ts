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
  build_range_hexes: 3,
  map_stone_deposits: 10,
  map_ore_deposits: 8,
  map_gold_deposits: 3,
  map_deposit_outer_percent: 80,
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
      4: "d922fa4b92a72b5d8e51f8af3cfbe6c5fa014559ba93f5a794f3b0d4e5c8bccc",
      8: "6c88ad74af0873959b56210732e838e177ceef7176729c7a94cabd90f4fc53e8",
    },
  },
  {
    // Narrow limits and more towns: many tries are taken back, and some seeds are refused.
    name: "narrow travel time limits",
    overrides: { map_outer_towns_per_domain: 3, map_outer_town_min_minutes: 55, map_outer_town_max_minutes: 75 },
    seeds: upTo(30),
    expected: {
      4: "b5d14089e8c88964ee0d15a80f9a93e4159ea6c97dc34164c0f5273660aa538a",
      8: "b69465fe169ebd520c0ca2107b87c394cbdf1dc4cad4987800a16f3d385f97c8",
    },
  },
  {
    // Full of water: long bridges are shortened, roads double back and edge roads move to dry land.
    name: "flooded maps",
    overrides: { map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100, map_bridge_max_hexes: 1 },
    seeds: [...upTo(20), 519, 618],
    expected: {
      4: "fe54f28e4025887fb9d716bef0e490055640e4557f7a3bd613243852ae7b1c7b",
      8: "41f737f1a73a60da51fe87e17de00e12a0c3257b60fc783f1850aca5c624c6db",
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
      4: "c0b9f6d5bceb89c0a4ff81dcbd4dc2d8e6e96152bda9addadd6415bb5a502838",
      8: "68e0601f9a56da635851670a6a425af06f171ea4df101cdefdfca0aa3f7b7bf3",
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
      4: "8fbf87ab10a4514e9079a2a55f8a5e5f46c4f11b3a972644d62805ce40ad7b7d",
      8: "17ee936fa5608db6214698f5a9da4e090a2a87e090af8937c52f7341b68207da",
    },
  },
];

const PICKED: Record<4 | 8, string> = {
  4: "db7ffca0555d294fc90f1c3ab0f56b3b943120b4c3710ac1eadc42be4538cf8f",
  8: "1853d565371f429f252f113edeb83158d1fa138d332c4b7b8d9f64040cc40498",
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
