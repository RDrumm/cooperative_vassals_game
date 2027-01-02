/**
 * Covers the map generator (#333, #346, #356, #358, #364) on a few maps each: determinism, the three rings, holds,
 * terrain kinds and shapes, roads, towns, starting units and the `map_*` settings. The rules checked over many seeds are
 * in the `mapgen-*.maps.test.ts` files, which CI runs without coverage (#405).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sharesSide } from "./fixtures/map.ts";
import { WorldMap } from "../src/world/game-map.ts";
import {
  buildMap,
  hexDistance,
  isPassable,
  isRough,
  neighbourIds,
  parseSpaceId,
  spaceId,
} from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import {
  DEFAULT_RULESET,
  PLAYER_COUNTS,
  RulesetError,
  defaultRuleset,
  parseRuleset,
  parseStoredRuleset,
  resolveRuleset,
} from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import {
  generateMap,
  builtMaps,
  CENTRE,
  SEEDS,
  fromCentre,
  NO_FEATURES,
  only,
  ONE_FOREST,
  ONE_HILL_GROUP,
  ONE_LAKE,
  BARE,
  spacesOf,
  groups,
  byRoad,
  isWater,
  share,
} from "./fixtures/mapgen.ts";

/** The edge spaces straight out from a hold: the nearest to the point where the ray from the centre through it ends. */
function straightOut(map: GameMap, hold: string): string[] {
  const { q, r } = parseSpaceId(hold);
  const scale = map.radius / fromCentre(hold);
  const gaps = map.spaces
    .filter((id) => fromCentre(id) === map.radius)
    .map((id) => ({ id, gap: hexDistance({ q: q * scale, r: r * scale }, parseSpaceId(id)) }));
  const nearest = Math.min(...gaps.map((each) => each.gap));
  return gaps.filter((each) => each.gap < nearest + 1e-6).map((each) => each.id);
}

describe("map generator", () => {
  /** Guards determinism: a seed and player count always give the same map, and another seed gives another. */
  it("gives the same map for the same seed and player count", () => {
    for (const players of PLAYER_COUNTS) {
      const first = generateMap(7, players, defaultRuleset(players));
      assert.deepEqual(generateMap(7, players, defaultRuleset(players)), first);
      assert.notDeepEqual(generateMap(8, players, defaultRuleset(players)), first);
      assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
    }
  });

  /**
   * Guards that the map names each seat's main road end, on the map edge and with the road into it (#402), also where
   * another road goes on from that hex, which the roads alone cannot tell from a road passing through. That needs an outer
   * town close to the map edge, so the outer ring is narrower here than in a game (#605).
   */
  it("names where each road built to the map edge ends", () => {
    let goneOn = 0;
    for (const [players, outer] of [[4, 7], [8, 10]] as const) {
      const settings = { map_fair_edge_percent: 1000, map_outer_width_hexes: outer };
      for (const seed of [8, 3]) {
        const { map, mainRoads } = buildMap(seed, players, resolveRuleset(settings, players));
        const expected = mainRoads.map((road) => ({ space: road.at(-1), from: road.at(-2) }));
        assert.deepEqual(map.roadExits, expected);
        assert.equal(map.roadExits.length, players);
        for (const { space, from } of map.roadExits) {
          assert.equal(fromCentre(space), map.radius, space);
          const joined = map.roads.filter((road) => road.from === space || road.to === space);
          assert.ok(joined.some((road) => road.from === from || road.to === from), space);
          goneOn += joined.length > 1 ? 1 : 0;
        }
      }
    }
    assert.ok(goneOn > 0, "no seed has a road going on from an exit");
  });

  /** Guards that a map stored before exits were recorded still loads, and sends an empty list (#402). */
  it("sends an empty exit list for a map stored without one", () => {
    const { roadExits, ...older } = generateMap(8, 4, defaultRuleset(4));
    assert.deepEqual(new WorldMap({ ...older, roadExits }).places.roadExits, roadExits);
    assert.deepEqual(new WorldMap(older as GameMap).places.roadExits, []);
  });

  /** Guards the grid: a full hexagon around the market, with neighbours exactly where hexes share a side. */
  it("is a hexagon of spaces around the market", () => {
    const map = generateMap(3, 8, defaultRuleset(8));
    assert.equal(map.market, "0,0");
    assert.equal(map.spaces.length, 3 * map.radius * (map.radius + 1) + 1);
    assert.equal(new Set(map.spaces).size, map.spaces.length);
    assert.deepEqual(Object.keys(map.terrain), map.spaces);
    assert.equal(neighbourIds(map, "0,0").length, 6);
    assert.equal(neighbourIds(map, spaceId({ q: map.radius, r: 0 })).length, 3);
    for (const road of map.roads) {
      assert.ok(sharesSide(parseSpaceId(road.from), parseSpaceId(road.to)));
      assert.ok(map.spaces.includes(road.from) && map.spaces.includes(road.to));
      assert.equal(road.condition, 100);
    }
  });

  /** Guards that the capital's radius and the outer ring's width are exactly their settings, and the capital a full hexagon. */
  it("gives the capital and the outer ring their configured size", () => {
    for (const [capital, outer] of [[0, 1], [2, 6]] as const) {
      for (const players of PLAYER_COUNTS) {
        // A ring one hex wide has no room for outer towns.
        const settings = { map_capital_radius_hexes: capital, map_outer_width_hexes: outer, map_outer_towns_per_domain: 0 };
        const config = resolveRuleset(settings, players);
        const map = generateMap(5, players, { ...config, map_hold_spacing_hexes: 10 });
        assert.equal(Math.max(...map.capital.map(fromCentre)), capital);
        assert.equal(map.capital.length, 3 * capital * (capital + 1) + 1);
        assert.equal(map.radius - fromCentre((map.domains[0] as GameMap["domains"][number]).hold), outer);
      }
    }
  });

  /** Guards hold placement for every player count: equally far from the centre, within a hex of the set spacing from each neighbour. */
  it("places holds evenly on one ring", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      for (const [, map] of builtMaps(10, players, config, 90)) {
        const holds = map.domains.map((domain) => parseSpaceId(domain.hold));
        assert.deepEqual(
          map.domains.map((domain) => domain.seat),
          [...Array(players).keys()],
        );
        assert.equal(new Set(holds.map((hold) => hexDistance(CENTRE, hold))).size, 1);
        holds.forEach((hold, seat) => {
          const gap = hexDistance(hold, holds[(seat + 1) % players] as typeof hold);
          assert.ok(Math.abs(gap - config.map_hold_spacing_hexes) <= 1, `${String(players)} players: a gap of ${String(gap)}`);
        });
      }
    }
  });

  /** Guards that the spacing setting is followed, so the designer can tune it. */
  it("follows the spacing setting", () => {
    for (const spacing of [9, 14]) {
      for (const players of PLAYER_COUNTS) {
        const map = generateMap(11, players, resolveRuleset({ map_hold_spacing_hexes: spacing }, players));
        const [first, second] = map.domains.map((domain) => parseSpaceId(domain.hold));
        const gap = hexDistance(first as typeof CENTRE, second as typeof CENTRE);
        assert.ok(Math.abs(gap - spacing) <= 1, `${String(players)} players: a gap of ${String(gap)}`);
      }
    }
  });

  /**
   * Guards the roads: from each hold one reaches the market, one leads to the map edge straight out from that hold (so
   * another seat's road cannot stand in for it) or, when that is in water, to the nearest dry hex there, and its towns
   * are reached without crossing the capital.
   */
  it("connects every hold to the capital, the map edge and its towns by road", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      for (const [seed, map] of builtMaps(10, players, config, 90)) {
        const capital = new Set(map.capital);
        for (const domain of map.domains) {
          assert.ok(byRoad(map, domain.hold).has(map.market), "no road to the capital");
          const outside = byRoad(map, domain.hold, (id) => capital.has(id));
          const fromExit = (id: string): number =>
            Math.min(...straightOut(map, domain.hold).map((exit) => hexDistance(parseSpaceId(exit), parseSpaceId(id))));
          const dry = map.spaces.filter((id) => fromCentre(id) === map.radius && !isWater(map, id));
          // A hex of slack: a bridge cut short can leave a nearer hex dry after the road was laid.
          const near = Math.min(...dry.map(fromExit)) + 1;
          assert.ok(
            dry.some((id) => outside.has(id) && fromExit(id) <= near),
            `${String(players)} players, seed ${String(seed)}, seat ${String(domain.seat)}: no road to the map edge`,
          );
          for (const town of domain.towns) {
            assert.ok(outside.has(town), "no road to a town");
          }
        }
      }
    }
  });

  /**
   * Guards that a road never doubles back, which would leave a dead-end stub: a road ends only at a hold, a town or the
   * map edge. On these flooded maps a road steps onto an island and back, to start its bridge afresh, and the loop is cut
   * out. The seeds are those of generator version 11; they keep the layout this was found on (round 1), whatever the
   * defaults are.
   */
  it("leaves no dead-end stubs of road", () => {
    const layout = { map_hold_spacing_hexes: 8, map_capital_radius_hexes: 1, map_outer_width_hexes: 8 };
    const flooded = { ...layout, map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100 };
    for (const [players, seeds] of [
      [4, [10_653]],
      [8, [261, 342]],
    ] as const) {
      for (const seed of seeds) {
        const map = generateMap(seed, players, resolveRuleset(flooded, players));
        const ends = map.roads.flatMap((road) => [road.from, road.to]);
        const places = new Set(map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]));
        const stubs = ends.filter((id) => ends.indexOf(id) === ends.lastIndexOf(id) && !places.has(id));
        assert.deepEqual(
          stubs.filter((id) => fromCentre(id) < map.radius),
          [],
          `${String(players)} players, seed ${String(seed)}`,
        );
      }
    }
  });

  /** Guards the towns: two per domain (config), near their own hold and no other, outside the capital, not on one another. */
  it("puts the configured number of towns near each hold", () => {
    for (const count of [2, 3]) {
      const map = generateMap(2, 8, resolveRuleset({ map_towns_per_domain: count }, 8));
      const towns = map.domains.flatMap((domain) => domain.towns);
      assert.equal(new Set([...towns, ...map.domains.map((domain) => domain.hold)]).size, 8 * (count + 1));
      for (const domain of map.domains) {
        assert.equal(domain.towns.length, count);
        for (const town of domain.towns) {
          assert.equal(hexDistance(parseSpaceId(town), parseSpaceId(domain.hold)), 3);
          assert.ok(!map.capital.includes(town));
          // It is never as near another player's hold as its own.
          for (const other of map.domains.filter((each) => each !== domain)) {
            assert.ok(hexDistance(parseSpaceId(town), parseSpaceId(other.hold)) > 3, `${town} and ${other.hold}`);
          }
        }
      }
    }
  });

  /** Guards that the travel time settings are followed, and that limits no place can meet are refused. */
  it("places outer towns by the travel time settings", () => {
    const towns = (overrides: Partial<Ruleset>): string[] =>
      generateMap(1, 8, resolveRuleset(overrides, 8)).domains.flatMap((domain) => domain.outerTowns);
    assert.notDeepEqual(towns({ map_outer_town_min_steps: 9 }), towns({}));
    assert.notDeepEqual(towns({ map_outer_town_max_steps: 11 }), towns({}));
    assert.throws(() => towns({ map_outer_town_min_steps: 100, map_outer_town_max_steps: 120 }), /travel time limits/);
    assert.throws(() => towns({ map_outer_town_min_steps: 1, map_outer_town_max_steps: 1 }), /travel time limits/);
    assert.throws(
      () => resolveRuleset({ map_outer_town_min_steps: 13 }),
      /map_outer_town_min_steps must be at most map_outer_town_max_steps/,
    );
  });

  /** Guards the order of the marked spots: no more timber or fish spots at the start than a player gets in all. */
  it("refuses more timber or fish spots at the start than in all", () => {
    assert.throws(() => resolveRuleset({ map_start_timber_spots: 5 }), /map_start_timber_spots must be at most map_timber_spots/);
    assert.throws(() => resolveRuleset({ map_start_fish_spots: 5 }), /map_start_fish_spots must be at most map_fish_spots/);
  });

  /** Guards the refusal when the outer ring has no room for the outer towns asked for. */
  it("refuses outer towns that do not fit", () => {
    assert.throws(
      () =>
        generateMap(
          1,
          8,
          resolveRuleset({ map_outer_width_hexes: 1, map_outer_towns_per_domain: 6, map_towns_per_domain: 0 }, 8),
        ),
      /no room for every outer town/,
    );
  });

  /** Guards the starting units: a Scout and a Soldier by default (config), no Builder unit (#530), beside the hold, on its roads. */
  it("starts each seat with its units beside the hold", () => {
    const map = generateMap(4, 8, defaultRuleset(8));
    for (const domain of map.domains) {
      assert.deepEqual(
        domain.units.map((unit) => unit.kind),
        ["scout", "soldier"],
      );
      for (const unit of domain.units) {
        assert.equal(hexDistance(parseSpaceId(unit.space), parseSpaceId(domain.hold)), 1);
        assert.ok(byRoad(map, domain.hold).has(unit.space));
      }
    }
    const more = generateMap(4, 4, resolveRuleset({ map_starting_scouts: 0, map_starting_soldiers: 6 }));
    assert.equal(more.domains[0]?.units.length, 6);
  });

  /** Guards the terrain gradient: a capital that only rivers enter, then rough and impassable ground rarer at the holds than beyond, on default maps (which have lakes). */
  it("makes rough and impassable terrain more common farther out", () => {
    for (const players of PLAYER_COUNTS) {
      const maps = builtMaps(30, players, defaultRuleset(players), players === 4 ? 95 : 90).map(([, each]) => each);
      const map = maps[0] as GameMap;
      const capital = Math.max(...map.capital.map(fromCentre));
      const holds = fromCentre((map.domains[0] as GameMap["domains"][number]).hold);
      for (const matches of [isRough, (terrain: MapTerrain): boolean => !isPassable(terrain)]) {
        assert.ok(share(maps, capital, holds, matches) < share(maps, holds, map.radius, matches));
      }
      assert.equal(share(maps, -1, capital, (terrain) => terrain !== "open" && terrain !== "river"), 0);
      const kinds = new Set(maps.flatMap((each) => Object.values(each.terrain)));
      assert.deepEqual([...kinds].sort(), ["forest", "hills", "lake", "mountains", "open", "river"]);
    }
  });

  /** Guards the rules of each kind: what can be entered without a road, and what is rough. */
  it("classes lakes with rivers and mountains", () => {
    const kinds: MapTerrain[] = ["open", "forest", "hills", "mountains", "river", "lake"];
    assert.deepEqual(kinds.filter((kind) => !isPassable(kind)), ["mountains", "river", "lake"]);
    assert.deepEqual(kinds.filter(isRough), ["forest", "hills"]);
  });

  /** Guards forests and lakes: large joined clumps of forest, and lakes that are joined clumps smaller than them. */
  it("makes forests large clumps and lakes smaller ones", () => {
    const config = defaultRuleset(8);
    assert.ok(config.map_lake_max_hexes < config.map_forest_min_hexes);
    for (const [kind, one, smallest, largest] of [
      ["forest", ONE_FOREST, config.map_forest_min_hexes, config.map_forest_max_hexes],
      ["lake", ONE_LAKE, config.map_lake_min_hexes, config.map_lake_max_hexes],
    ] as const) {
      for (const seed of SEEDS) {
        const found = groups(only(seed, one), kind);
        // Holds and towns are cleared afterwards, so a clump may lose a few hexes or be cut.
        const total = found.reduce((sum, group) => sum + group.length, 0);
        assert.ok(total <= largest, `${kind}: ${String(total)} hexes`);
        assert.ok(Math.max(...found.map((group) => group.length)) >= smallest / 2, `${kind}, seed ${String(seed)}`);
      }
      // Over several seeds the clump is whole: most of its hexes are in the largest group.
      const whole = SEEDS.map((seed) => groups(only(seed, one), kind).length);
      assert.ok(whole.filter((count) => count === 1).length > SEEDS.length / 2, kind);
    }
  });

  /** Guards hills of their own (designer, 2026-12-18): with no mountains at all there are still groups of hills. */
  it("makes groups of hills without mountains", () => {
    for (const seed of SEEDS) {
      const map = only(seed, ONE_HILL_GROUP);
      const config = defaultRuleset(8);
      assert.equal(spacesOf(map, "mountains").length, 0);
      const found = groups(map, "hills");
      assert.ok(Math.max(...found.map((group) => group.length)) >= config.map_hill_group_min_hexes / 2, `seed ${String(seed)}`);
      assert.ok(spacesOf(map, "hills").length <= config.map_hill_group_max_hexes);
    }
  });

  /** Guards the bound on the work a map takes: settings that ask for too many features are refused, with the way out. */
  it("refuses more features than a map may have", () => {
    const tiny = { map_forest_percent: 100, map_forest_min_hexes: 1, map_forest_max_hexes: 1 };
    assert.throws(() => only(1, tiny), /forests are too many \(at most 200\)/);
  });

  /** Guards the refusals: a player count other than 4 or 8, a bad seed, and settings under which things do not fit. */
  it("refuses bad arguments and settings that do not fit", () => {
    for (const players of [0, 3, 5, 6, 7, 9, 12, 4.5, Number.NaN]) {
      assert.throws(() => generateMap(1, players, DEFAULT_RULESET), /players must be 4 or 8/);
    }
    assert.throws(() => generateMap(-1, 4, DEFAULT_RULESET), RangeError);
    assert.throws(() => parseSpaceId("hub"), /is not a space id/);
    assert.throws(
      () => generateMap(1, 4, resolveRuleset({ map_hold_spacing_hexes: 3 })),
      /too close to the capital/,
    );
    assert.throws(
      () => generateMap(1, 4, resolveRuleset({ map_town_distance_hexes: 2, map_towns_per_domain: 6, map_hold_spacing_hexes: 4, map_capital_radius_hexes: 0 })),
      /no room for every town/,
    );
  });

  /** Guards each map setting's lowest and highest value, which also bound how large a generated map can get. */
  it("accepts each map setting at its bounds and refuses one past them", () => {
    const bounds: readonly (readonly [keyof Ruleset, number, number])[] = [
      ["map_hold_spacing_hexes", 2, 30],
      ["map_capital_radius_hexes", 0, 20],
      ["map_outer_width_hexes", 1, 30],
      ["map_towns_per_domain", 0, 6],
      ["map_town_distance_hexes", 2, 10],
      ["map_outer_towns_per_domain", 0, 6],
      ["map_outer_town_min_steps", 1, 200],
      ["map_outer_town_max_steps", 1, 200],
      ["map_outward_pull", 0, 3],
      ["map_forest_percent", 0, 100],
      ["map_forest_min_hexes", 1, 200],
      ["map_forest_max_hexes", 1, 200],
      ["map_mountain_percent", 0, 100],
      ["map_range_min_length", 1, 80],
      ["map_range_max_length", 1, 80],
      ["map_range_hill_percent", 0, 100],
      ["map_hill_group_percent", 0, 100],
      ["map_hill_group_min_hexes", 1, 200],
      ["map_hill_group_max_hexes", 1, 200],
      ["map_lake_percent", 0, 100],
      ["map_lake_min_hexes", 1, 200],
      ["map_lake_max_hexes", 1, 200],
      ["map_rivers_per_1000_edge_hexes", 0, 100],
      ["map_river_min_length_percent", 1, 200],
      ["map_river_max_length_percent", 1, 200],
      ["map_river_width", 1, 3],
      ["map_bridge_max_hexes", 1, 10],
      ["map_bridge_detour_hexes", 0, 10],
      ["map_starting_scouts", 0, 10],
      ["map_starting_soldiers", 0, 10],
      ["map_fair_market_percent", 0, 1000],
      ["map_fair_town_percent", 0, 1000],
      ["map_fair_outer_percent", 0, 1000],
      ["map_fair_edge_percent", 0, 1000],
      ["map_stone_deposits", 0, 100],
      ["map_ore_deposits", 0, 100],
      ["map_gold_deposits", 0, 100],
      ["map_deposit_min_percent", 0, 100],
      ["map_timber_spots", 0, 20],
      ["map_start_timber_spots", 0, 20],
      ["map_fish_spots", 0, 20],
      ["map_start_fish_spots", 0, 20],
      ["map_worth_deposit", 0, 1000],
      ["map_worth_timber", 0, 1000],
      ["map_worth_fish", 0, 1000],
      ["map_worth_farm", 0, 1000],
      ["map_fair_worth_percent", 0, 1000],
      ["map_farm_room", 0, 20],
      ["map_candidates", 1, 1000],
      ["map_candidates_max", 1, 3000],
      ["build_range_hexes", 1, 10],
    ];
    assert.deepEqual(
      bounds.map(([key]) => key).sort(),
      Object.keys(DEFAULT_RULESET)
        .filter((key) => key.startsWith("map_") || key === "build_range_hexes")
        .sort(),
    );
    const rangeProblem = (key: keyof Ruleset, value: number): string | undefined => {
      try {
        parseRuleset({ ...DEFAULT_RULESET, [key]: value });
      } catch (error) {
        assert.ok(error instanceof RulesetError);
        return error.problems.find((problem) => problem.startsWith(`${key} must be a whole number`));
      }
      return undefined;
    };
    for (const [key, min, max] of bounds) {
      const refusal = `${key} must be a whole number from ${String(min)} to ${String(max)}`;
      assert.equal(rangeProblem(key, min), undefined);
      assert.equal(rangeProblem(key, max), undefined);
      assert.equal(rangeProblem(key, min - 1), refusal);
      assert.equal(rangeProblem(key, max + 1), refusal);
    }
  });

  /** Guards that each size of game has its own layout, that only the map settings differ, and that overrides win at every size. */
  it("has default settings for each size of game", () => {
    const shared = (config: Ruleset): [string, unknown][] =>
      Object.entries(config).filter(([key]) => !key.startsWith("map_"));
    assert.deepEqual(defaultRuleset(4), DEFAULT_RULESET);
    assert.notDeepEqual(defaultRuleset(8), DEFAULT_RULESET);
    for (const players of PLAYER_COUNTS) {
      assert.deepEqual(resolveRuleset({}, players), defaultRuleset(players));
      assert.deepEqual(shared(defaultRuleset(players)), shared(DEFAULT_RULESET));
      assert.equal(resolveRuleset({ map_outer_width_hexes: 3 }, players).map_outer_width_hexes, 3);
    }
  });

  /**
   * Guards the size the designer kept in tuning round 6 (#605): the outer ring reaches 11 hexes past the holds with 4
   * players and 16 with 8, and the holds stay 6 and 8 hexes from the market.
   */
  it("gives each size of game the map size the designer chose", () => {
    for (const [players, holds, outer, hexes] of [[4, 6, 11, 919], [8, 8, 16, 1801]] as const) {
      const map = generateMap(5, players, defaultRuleset(players));
      assert.ok(map.domains.every((domain) => fromCentre(domain.hold) === holds));
      assert.equal(map.radius, holds + outer);
      assert.equal(map.spaces.length, hexes);
    }
  });

  /** Guards that hill groups are painted around mountains, never over them: adding groups removes no mountain. */
  it("leaves mountains as they are under hill groups", () => {
    for (const seed of SEEDS) {
      const without = only(seed, { ...BARE, map_mountain_percent: 4 });
      const crowded = only(seed, { ...BARE, map_mountain_percent: 4, map_hill_group_percent: 80 });
      assert.ok(spacesOf(crowded, "hills").length > spacesOf(without, "hills").length);
      assert.deepEqual(spacesOf(crowded, "mountains"), spacesOf(without, "mountains"));
    }
  });

  /** Guards that river width is set for each size of game (designer, 2026-12-19): at most 2 with 4 players and 3 with 8. */
  it("makes rivers narrower on the smaller map", () => {
    assert.equal(defaultRuleset(4).map_river_width, 2);
    assert.equal(defaultRuleset(8).map_river_width, 3);
  });

  /**
   * Guards that features spread out. Of 8 lakes on a 4-player map, over 100 seeds, few touch: they make about 7.3
   * separate waters on average, against under 6 when each start is a single pick.
   */
  it("spreads features apart", () => {
    let waters = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const config = resolveRuleset({ ...NO_FEATURES, ...BARE, map_lake_percent: 12 }, 4);
      waters += groups(generateMap(seed, 4, config), "lake").length;
    }
    assert.ok(waters / 100 > 6.6, `${String(waters / 100)} waters on average`);
  });

  /** Guards that a stored ruleset of this version is read as it is, and any other is refused by its version. */
  it("refuses a ruleset stored by another version", () => {
    assert.deepEqual(parseStoredRuleset({ ...DEFAULT_RULESET }), DEFAULT_RULESET);
    for (const version of [9, 11, 12, DEFAULT_RULESET.version + 1]) {
      assert.throws(() => parseStoredRuleset({ ...DEFAULT_RULESET, version }), new RegExp(`version ${String(version)} is not supported`));
    }
    assert.throws(() => parseStoredRuleset({ ...DEFAULT_RULESET, extra: 1 }), /unknown setting "extra"/);
    assert.throws(() => parseStoredRuleset(null), RulesetError);
  });

  /** Guards the ranges of the map settings: no features at all is allowed, and a value past its range or a smallest size above the largest is refused. */
  it("validates the map settings", () => {
    assert.equal(resolveRuleset(NO_FEATURES).map_rivers_per_1000_edge_hexes, 0);
    assert.throws(() => resolveRuleset({ map_hold_spacing_hexes: 31 }), /map_hold_spacing_hexes must be a whole number from 2 to 30/);
    assert.throws(() => resolveRuleset({ map_lake_min_hexes: 11 }), /map_lake_min_hexes must be at most map_lake_max_hexes/);
    assert.equal(resolveRuleset({ map_lake_min_hexes: 10 }).map_lake_min_hexes, 10);
  });
});
