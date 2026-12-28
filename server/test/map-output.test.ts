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
      4: "0059e9bcf52ddb5de39a8ee574c5930a327afa99edd5b9203c6cbb9b4adb68ea",
      8: "5a28b0fe7dbbb3434639429c473831b880ab28007f1f10cf982ba142f54694b8",
    },
  },
  {
    // Narrow limits and more towns: many tries are taken back, and some seeds are refused.
    name: "narrow travel time limits",
    overrides: { map_outer_towns_per_domain: 3, map_outer_town_min_minutes: 55, map_outer_town_max_minutes: 75 },
    seeds: upTo(30),
    expected: {
      4: "4a7ff18da9a04c946c8dc9a8ce7296af214cbf36d161639eb8237d48cc7ccd27",
      8: "20e07c1d73c08c953a491731a8f68fd2b7b5158a90c1a78c2678c7ceb15d6108",
    },
  },
  {
    // Full of water: long bridges are shortened, roads double back and edge roads move to dry land.
    name: "flooded maps",
    overrides: { map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100, map_bridge_max_hexes: 1 },
    seeds: [...upTo(20), 519, 618],
    expected: {
      4: "57cbde18a925a1d35c458faaf82e1ee32dd2e6bf63a2216c4bea2b2c815b8f12",
      8: "2a0700a1cb9abfe3bc1160c6c5317c3d82cbcbfcd6ea395dacd0bbfeedbaf5f5",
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
      4: "c28f1d47bbb256be1f6a044d19416e30bfacc1c6443bb4b16f84b93900f59ebe",
      8: "633c595a1710fed1ba4fd11f98d1ea124cb6b0d4ab87911914ee385e59cf8ef1",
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
      4: "0722a25ef47e92e7dde976533da65510de1062ff62768bbc04b81fa08b879c97",
      8: "083513846b72f739c30d33bf7a249245509788dd853d4a9e0ca4148623074eef",
    },
  },
];

const PICKED: Record<4 | 8, string> = {
  4: "74cf1c16bf823d64bab1a76e8e9059ec4a9617ff182132259ff4fabbd155dab6",
  8: "3b5755836bba2e284790a094f9d6beb8d1e7f0ec2019b665006c8eb5be87b87a",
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
