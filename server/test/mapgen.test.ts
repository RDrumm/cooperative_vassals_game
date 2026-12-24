/** Covers the map generator (#333, #346, #356, #358, #364): determinism, the three rings, holds, terrain shapes and amounts, roads, bridges, the ring road, towns, outer towns, starting units and the `map_*` settings. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sharesSide } from "./fixtures/map.ts";
import { WorldMap } from "../src/world/game-map.ts";
import { generateMap as pickedMap } from "../src/world/map-pick.ts";
import { buildMap, hexDistance, isPassable, isRough, neighbourIds, parseSpaceId, spaceId } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { fastestRoute, hopTimeMs, unitPace } from "../src/world/movement.ts";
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

/**
 * One candidate map, built but not judged: what these tests are about holds on every candidate, so also on the one a
 * game gets, and one is made far faster. What only a game's map promises is checked with `pickedMap`.
 */
const generateMap = (seed: number, players: number, config: Ruleset): GameMap => buildMap(seed, players, config).map;

const CENTRE = { q: 0, r: 0 };
const SEEDS = [0, 1, 2, 3, 42, 1234, 99_999, 4_294_967_295];

const fromCentre = (id: string): number => hexDistance(CENTRE, parseSpaceId(id));

const NO_FEATURES = {
  map_forest_percent: 0,
  map_mountain_percent: 0,
  map_hill_group_percent: 0,
  map_lake_percent: 0,
  map_rivers_per_1000_edge_hexes: 0,
};

/** An 8-player map with only the features `amounts` asks for. */
function only(seed: number, amounts: Partial<Ruleset>): GameMap {
  return generateMap(seed, 8, resolveRuleset({ ...NO_FEATURES, ...amounts }, 8));
}

/** Amounts that give an 8-player map of the default size exactly one feature of a kind. */
const ONE_FOREST = { map_forest_percent: 2 };
const ONE_RANGE = { map_mountain_percent: 1 };
const ONE_HILL_GROUP = { map_hill_group_percent: 1 };
const ONE_LAKE = { map_lake_percent: 1 };
const ONE_RIVER = { map_rivers_per_1000_edge_hexes: 10 };
/** Bridges long enough that no river is cut short under a road. */
const LONG_BRIDGES = { map_bridge_max_hexes: 10 };

/** The shortest and longest river of a default game of `players`, in hexes. */
function riverLengths(players: 4 | 8): [number, number] {
  const config = defaultRuleset(players);
  const width = 2 * generateMap(1, players, config).radius + 1;
  return [config.map_river_min_length_percent, config.map_river_max_length_percent].map((percent) =>
    Math.round((width * percent) / 100),
  ) as [number, number];
}

/** Nothing is cleared but the holds, so the terrain is the same whatever else a later step draws. */
const BARE = { map_towns_per_domain: 0, map_outer_towns_per_domain: 0, map_starting_scouts: 0, map_starting_soldiers: 0, map_starting_builders: 0 };

const spacesOf = (map: GameMap, kind: MapTerrain): string[] => map.spaces.filter((id) => map.terrain[id] === kind);

/** The joined groups of spaces of one kind of terrain. */
function groups(map: GameMap, kind: MapTerrain): string[][] {
  const left = new Set(spacesOf(map, kind));
  const found: string[][] = [];
  for (const start of left) {
    left.delete(start);
    const group = [start];
    for (let head = 0; head < group.length; head += 1) {
      for (const next of neighbourIds(map, group[head] as string)) {
        if (left.delete(next)) {
          group.push(next);
        }
      }
    }
    found.push(group);
  }
  return found;
}

/**
 * Whether the hexes of a kind make one line: joined, once the holds cleared out of it are put back, and stretched out,
 * since a walk that stays within a sixth of a turn of its heading gains at least one hex of distance every two steps.
 */
function isJoinedLine(map: GameMap, kind: MapTerrain): boolean {
  const hexes = spacesOf(map, kind);
  const terrain = { ...map.terrain };
  for (const domain of map.domains) {
    terrain[domain.hold] = kind;
  }
  const holding = groups({ ...map, terrain }, kind).filter((group) => group.some((id) => map.terrain[id] === kind));
  return holding.length === 1 && extent(hexes) >= Math.floor((hexes.length - 1) / 2);
}

/** The most hex steps between any two of the spaces. */
function extent(ids: readonly string[]): number {
  const hexes = ids.map(parseSpaceId);
  return Math.max(...hexes.flatMap((from) => hexes.map((to) => hexDistance(from, to))));
}

/** The spaces reachable from `start` along roads without entering a space `avoid` refuses. */
function byRoad(map: GameMap, start: string, avoid: (next: string, at: string) => boolean = () => false): Set<string> {
  const reached = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head] as string;
    for (const road of map.roads) {
      const next = road.from === at ? road.to : road.to === at ? road.from : undefined;
      if (next !== undefined && !reached.has(next) && !avoid(next, at)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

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

/** The game minutes of a unit's fastest way between two spaces of a finished map, hop by hop. */
function travelMinutes(map: GameMap, config: Ruleset, from: string, to: string): number {
  const world = new WorldMap(map);
  const pace = unitPace(config);
  const path = fastestRoute(pace, world, [], from, to)?.path ?? [];
  assert.ok(path.length > 1, `no way from ${from} to ${to}`);
  const hops = path.slice(1).map((space, index) => {
    const road = world.edgeBetween(path[index] as string, space)?.road ?? null;
    return hopTimeMs(pace, world.groundOf(space), road);
  });
  return hops.reduce((sum, ms) => sum + ms, 0) / 60_000;
}

/** How many of a map's river hexes lie in a spot of each width: the shortest of the three straight lines through it. */
function riverWidths(map: GameMap): Map<number, number> {
  const river = new Set(spacesOf(map, "river"));
  const run = (id: string, q: number, r: number): number => {
    const hex = parseSpaceId(id);
    let steps = 0;
    while (river.has(spaceId({ q: hex.q + q * (steps + 1), r: hex.r + r * (steps + 1) }))) {
      steps += 1;
    }
    return steps;
  };
  const widths = new Map<number, number>();
  for (const id of river) {
    const width = Math.min(
      ...([[1, 0], [0, 1], [1, -1]] as const).map(([q, r]) => 1 + run(id, q, r) + run(id, -q, -r)),
    );
    widths.set(width, (widths.get(width) ?? 0) + 1);
  }
  return widths;
}

const isWater = (map: GameMap, id: string): boolean => ["river", "lake"].includes(map.terrain[id] as string);

/**
 * The lengths of a map's bridges: for each stretch of water that roads lead across without touching land, the hexes of
 * water from one end to the other end farthest from it.
 */
function bridges(map: GameMap): number[] {
  const wet = new Set(map.roads.flatMap((road) => [road.from, road.to]).filter((id) => isWater(map, id)));
  const joined = new Map([...wet].map((id): [string, string[]] => [id, []]));
  for (const { from, to } of map.roads.filter((road) => wet.has(road.from) && wet.has(road.to))) {
    joined.get(from)?.push(to);
    joined.get(to)?.push(from);
  }
  const stepsFrom = (from: string): Map<string, number> => {
    const steps = new Map([[from, 1]]);
    for (const [id, count] of steps) {
      for (const next of (joined.get(id) ?? []).filter((each) => !steps.has(each))) {
        steps.set(next, count + 1);
      }
    }
    return steps;
  };
  const lengths: number[] = [];
  for (const start of wet) {
    const stretch = [...stepsFrom(start).keys()];
    stretch.forEach((id) => wet.delete(id));
    lengths.push(Math.max(...stretch.flatMap((id) => [...stepsFrom(id).values()])));
  }
  return lengths;
}

/** The share of the spaces at more than `from` and at most `to` steps from the centre whose terrain matches. */
function share(maps: readonly GameMap[], from: number, to: number, matches: (terrain: MapTerrain) => boolean): number {
  let total = 0;
  let found = 0;
  for (const map of maps) {
    for (const id of map.spaces) {
      const distance = fromCentre(id);
      if (distance > from && distance <= to) {
        total += 1;
        found += matches(map.terrain[id] as MapTerrain) ? 1 : 0;
      }
    }
  }
  return found / total;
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
   * another road goes on from that hex, which the roads alone cannot tell from a road passing through.
   */
  it("names where each road built to the map edge ends", () => {
    let goneOn = 0;
    for (const players of PLAYER_COUNTS) {
      for (const seed of [8, 3]) {
        const { map, mainRoads } = buildMap(seed, players, defaultRuleset(players));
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
      for (const seed of SEEDS) {
        const map = generateMap(seed, players, config);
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
      for (const seed of SEEDS) {
        const map = generateMap(seed, players, config);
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
   * Guards the ring road (designer, 2026-12-19): on every map an undamaged road joins each hex of the capital's rim to the
   * next one round, and a capital of only the market has none.
   */
  it("runs a complete ring road along the capital's rim", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const radius = config.map_capital_radius_hexes;
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, config);
        const rim = new Set(map.capital.filter((id) => fromCentre(id) === radius));
        assert.equal(rim.size, 6 * radius);
        const along = map.roads.filter((road) => rim.has(road.from) && rim.has(road.to));
        assert.equal(along.length, rim.size, `${String(players)} players, seed ${String(seed)}: the ring has a gap`);
        assert.ok(along.every((road) => road.condition === 100));
        const onRing = byRoad({ ...map, roads: along }, [...rim][0] as string);
        assert.equal(onRing.size, rim.size);
      }
      const bare = generateMap(1, players, resolveRuleset({ map_capital_radius_hexes: 0 }, players));
      assert.deepEqual(bare.capital, [bare.market]);
      assert.ok(bare.roads.every((road) => road.from !== road.to));
    }
  });

  /**
   * Guards that no bridge is longer than set (designer, 2026-12-19), on every map: river and lake count together, and so
   * do roads that meet on the water. Also on a map full of lakes, where roads find no way around, and at other limits.
   */
  it("never builds a bridge longer than set", () => {
    const flooded = { map_lake_percent: 60, map_rivers_per_1000_edge_hexes: 100 };
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds] of [
        [{}, 300],
        [{ map_bridge_max_hexes: 1 }, 50],
        [flooded, 50],
      ] as const) {
        const config = resolveRuleset(overrides, players);
        for (let seed = 0; seed < seeds; seed += 1) {
          const longest = Math.max(0, ...bridges(generateMap(seed, players, config)));
          assert.ok(
            longest <= config.map_bridge_max_hexes,
            `${String(players)} players, seed ${String(seed)}: a bridge of ${String(longest)}`,
          );
        }
      }
    }
    assert.equal(defaultRuleset(4).map_bridge_max_hexes, 3);
  });

  /**
   * Guards that the road to a town keeps out of the capital even where a bend through it would save water: on maps with
   * many rivers, and with roads that go far out of their way.
   */
  it("keeps town roads out of the capital", () => {
    const tempting = { map_rivers_per_1000_edge_hexes: 60, map_bridge_detour_hexes: 10 };
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, resolveRuleset(tempting, players));
        const capital = new Set(map.capital);
        for (const domain of map.domains) {
          const outside = byRoad(map, domain.hold, (id) => capital.has(id));
          assert.ok(domain.towns.every((town) => outside.has(town)), `${String(players)} players, seed ${String(seed)}`);
        }
      }
    }
  });

  /**
   * Guards that roads go out of their way for a shorter bridge (designer, 2026-12-19): over 100 seeds, bridges are much
   * shorter in all than when a road takes no detour, and no road ends in water.
   */
  it("bends roads to shorter crossings", () => {
    const water = (detour: number): number => {
      let total = 0;
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, 8, resolveRuleset({ map_bridge_detour_hexes: detour }, 8));
        total += bridges(map).reduce((sum, length) => sum + length, 0);
        const ends = map.roads.flatMap((road) => [road.from, road.to]);
        for (const id of new Set(ends.filter((each) => isWater(map, each)))) {
          assert.ok(ends.filter((each) => each === id).length > 1, `seed ${String(seed)}: a road ends in water at ${id}`);
        }
      }
      return total;
    };
    const [straight, bent] = [water(0), water(2)];
    assert.ok(bent < 0.85 * straight, `${String(bent)} hexes of bridge against ${String(straight)}`);
  });

  /**
   * Guards how far roads bend (designer, 2026-12-19): a road goes 2 hexes out of its way for each hex of water it saves,
   * and not one more, also when it saves several: not 5 hexes for 2 of water. So with a step counted as 100 and a hex of
   * water as 201 more (the 1 settles a tie for less water), no way over the whole map is cheaper than the road from each
   * hold to the market. Towns count as water there: they may have been when the road was laid. The
   * default 8-player maps of seeds 237 and 401 have a road that goes too far out of its way when a hex of water counts as 2.5 hexes of detour.
   */
  it("bends roads two hexes for each hex of water saved, and no more", () => {
    const cheapest = (
      from: string,
      to: string,
      nextTo: (id: string) => readonly string[],
      isWet: (id: string) => boolean,
    ): number => {
      const costs = new Map([[from, 0]]);
      const byCost: string[][] = [[from]];
      for (let cost = 0; cost < byCost.length; cost += 1) {
        for (const id of (byCost[cost] ?? []).filter((each) => costs.get(each) === cost)) {
          for (const next of nextTo(id)) {
            const total = cost + 100 + (isWet(next) ? 201 : 0);
            if (total < (costs.get(next) ?? Infinity)) {
              costs.set(next, total);
              (byCost[total] ??= []).push(next);
            }
          }
        }
      }
      return costs.get(to) ?? Infinity;
    };
    const seeds = Array.from({ length: 100 }, (_, seed) => seed);
    const bare = { ...BARE, ...LONG_BRIDGES };
    for (const [players, overrides, tried] of [[4, bare, seeds], [8, bare, seeds], [8, {}, [237, 401]]] as const) {
      for (const seed of tried) {
        const map = generateMap(seed, players, resolveRuleset(overrides, players));
        const joined = new Map(map.spaces.map((id): [string, string[]] => [id, []]));
        for (const { from, to } of map.roads) {
          joined.get(from)?.push(to);
          joined.get(to)?.push(from);
        }
        const dried = new Set(map.domains.flatMap(({ towns, outerTowns }) => [...towns, ...outerTowns]));
        for (const { hold } of map.domains) {
          const road = cheapest(hold, map.market, (id) => joined.get(id) ?? [], (id) => isWater(map, id));
          const best = cheapest(hold, map.market, (id) => neighbourIds(map, id), (id) => isWater(map, id) || dried.has(id));
          assert.ok(road <= best, `${String(players)} players, seed ${String(seed)}: the road from ${hold}`);
        }
      }
    }
  });

  /**
   * Guards that a road never doubles back, which would leave a dead-end stub: a road ends only at a hold, a town or the
   * map edge. On these flooded maps a road steps onto an island and back, to start its bridge afresh, and the loop is cut
   * out. The seeds are those of generator version 7; they keep the layout this was found on (round 1), whatever the
   * defaults are.
   */
  it("leaves no dead-end stubs of road", () => {
    const layout = { map_hold_spacing_hexes: 8, map_capital_radius_hexes: 1, map_outer_width_hexes: 8 };
    const flooded = { ...layout, map_lake_percent: 100, map_rivers_per_1000_edge_hexes: 100 };
    for (const [players, seeds] of [
      [4, [2277]],
      [8, [306, 376]],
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

  /** Guards the towns: two per domain (config), near their own hold, outside the capital and not on one another. */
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
        }
      }
    }
  });

  /**
   * Guards the outer towns (#345), at both sizes and with another count: every seat has that many, each beyond the
   * holds, closer to its own hold than to any other and farther from it than a starting town, and none is on or beside
   * another town.
   */
  it("spreads the outer towns, the same number in each seat's stretch of the outer ring", () => {
    assert.equal(DEFAULT_RULESET.map_outer_towns_per_domain, 2);
    for (const players of PLAYER_COUNTS) {
      for (const count of [2, 3]) {
        const config = resolveRuleset({ map_outer_towns_per_domain: count }, players);
        for (let seed = 0; seed < 100; seed += 1) {
          const map = generateMap(seed, players, config);
          const label = `${String(players)} players, seed ${String(seed)}`;
          const holds = map.domains.map((domain) => parseSpaceId(domain.hold));
          for (const domain of map.domains) {
            assert.equal(domain.outerTowns.length, count, label);
            for (const id of domain.outerTowns) {
              assert.ok(fromCentre(id) > hexDistance(CENTRE, holds[0] as typeof CENTRE), `${label}: ${id} is not beyond the holds`);
              const distances = holds.map((hold) => hexDistance(hold, parseSpaceId(id)));
              const own = distances[domain.seat] as number;
              assert.ok(own > config.map_town_distance_hexes, `${label}: ${id} is too near its hold`);
              assert.equal(distances.filter((distance) => distance <= own).length, 1, `${label}: ${id} is not in its stretch`);
            }
          }
          const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]);
          for (const id of map.domains.flatMap((domain) => domain.outerTowns)) {
            const beside = towns.filter((other) => hexDistance(parseSpaceId(id), parseSpaceId(other)) <= 1);
            assert.deepEqual(beside, [id], label);
          }
        }
      }
    }
    const none = generateMap(2, 4, resolveRuleset({ map_outer_towns_per_domain: 0 }));
    assert.ok(none.domains.every((domain) => domain.outerTowns.length === 0));
  });

  /**
   * Guards the roads to the outer towns (#345, designer 2026-12-20): each joins its own seat's main road (the road from
   * its hold to the map edge), never only a neighbour's, and with no water about by as few hexes as there can be.
   */
  it("joins each outer town to its own seat's main road by the fewest hexes", () => {
    const dry = { map_lake_percent: 0, map_rivers_per_1000_edge_hexes: 0, map_towns_per_domain: 0, map_capital_radius_hexes: 0 };
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, resolveRuleset(dry, players));
        const label = `${String(players)} players, seed ${String(seed)}`;
        // With no starting towns, ring road or water, the map without outer towns has only each hold's road to the market,
        // which stays within the hold ring, and its main road, which stays beyond it.
        const bare = generateMap(seed, players, resolveRuleset({ ...dry, map_outer_towns_per_domain: 0 }, players));
        for (const domain of map.domains) {
          const ring = fromCentre(domain.hold);
          const main = byRoad(bare, domain.hold, (id) => fromCentre(id) < ring);
          for (const town of domain.outerTowns) {
            // The hexes of road from the town to its main road, one step further each round.
            let reached = new Set([town]);
            let steps = 0;
            while (![...reached].some((id) => main.has(id))) {
              const further = map.roads.flatMap(({ from, to }) => [
                ...(reached.has(from) ? [to] : []),
                ...(reached.has(to) ? [from] : []),
              ]);
              assert.ok(further.some((id) => !reached.has(id)), `${label}: no road from ${town} to its main road`);
              reached = new Set([...reached, ...further]);
              steps += 1;
            }
            const fewest = Math.min(...[...main].map((id) => hexDistance(parseSpaceId(id), parseSpaceId(town))));
            assert.equal(steps, fewest, `${label}: the road from ${town}`);
          }
        }
      }
    }
  });

  /**
   * Guards that an outer town's road joins its seat's main road on dry land, so that two bridges never add up to one
   * longer than set: no such road ends on a main road's water. With no detour, a road takes the nearest place to join,
   * and on some of these maps that is water, which the last assertion checks. A road that only crosses a bridge of the
   * main road and goes on is not an end.
   */
  it("joins an outer town's road to the main road on dry land", () => {
    const wet = {
      map_lake_percent: 0,
      map_rivers_per_1000_edge_hexes: 20,
      map_towns_per_domain: 0,
      map_capital_radius_hexes: 0,
      map_bridge_detour_hexes: 0,
      map_outer_town_max_minutes: 1000,
    };
    let offered = 0;
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, resolveRuleset(wet, players));
        // Outer towns come last, so without them the map is the same but for their roads.
        const bare = generateMap(seed, players, resolveRuleset({ ...wet, map_outer_towns_per_domain: 0 }, players));
        const before = new Set(bare.roads.map(({ from, to }) => `${from} ${to}`));
        const added = map.roads.filter(({ from, to }) => !before.has(`${from} ${to}`));
        for (const domain of map.domains) {
          const ring = fromCentre(domain.hold);
          const main = [...byRoad(bare, domain.hold, (id) => fromCentre(id) < ring)];
          for (const id of main.filter((each) => isWater(map, each))) {
            const arriving = added.filter(({ from, to }) => from === id || to === id);
            assert.notEqual(arriving.length, 1, `${String(players)} players, seed ${String(seed)}: a road ends in water at ${id}`);
          }
          for (const town of domain.outerTowns) {
            const nearest = (ids: string[]): number =>
              Math.min(...ids.map((id) => hexDistance(parseSpaceId(id), parseSpaceId(town))));
            if (nearest(main.filter((id) => isWater(map, id))) < nearest(main.filter((id) => !isWater(map, id)))) {
              offered += 1;
            }
          }
        }
      }
    }
    assert.ok(offered > 0, "no map offers a wet place to join");
  });

  /**
   * Guards the travel time limits (#345, designer 2026-12-20): every seed from 1 to 500 builds at both sizes with the
   * defaults, and on the finished map a unit's fastest way from a hold to each of its outer towns takes no less than the
   * shortest and no more than the longest time set, also with other limits. Narrow limits may refuse a map, so they are
   * tried on seeds 9 to 58, which all build (seed 8 is refused with 4 players since #364).
   */
  it("keeps outer towns within the travel time limits of their hold", () => {
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds] of [
        [{}, 5],
        [{ map_outer_town_min_minutes: 45, map_outer_town_max_minutes: 75 }, 3],
      ] as const) {
        const config = resolveRuleset(overrides, players);
        for (let seed = 1; seed <= seeds; seed += 1) {
          const map = pickedMap(seed, players, config);
          for (const { hold, outerTowns } of map.domains) {
            for (const town of outerTowns) {
              const minutes = travelMinutes(map, config, hold, town);
              assert.ok(
                minutes >= config.map_outer_town_min_minutes && minutes <= config.map_outer_town_max_minutes,
                `${String(players)} players, seed ${String(seed)}: ${town} is ${String(minutes)} minutes away`,
              );
            }
          }
        }
      }
    }
    assert.deepEqual(
      [DEFAULT_RULESET.map_outer_town_min_minutes, DEFAULT_RULESET.map_outer_town_max_minutes],
      [30, 90],
    );
  });

  /** Guards that the travel time settings are followed, and that limits no place can meet are refused. */
  it("places outer towns by the travel time settings", () => {
    const towns = (overrides: Partial<Ruleset>): string[] =>
      generateMap(3, 8, resolveRuleset(overrides, 8)).domains.flatMap((domain) => domain.outerTowns);
    assert.notDeepEqual(towns({ map_outer_town_min_minutes: 60 }), towns({}));
    assert.notDeepEqual(towns({ map_outer_town_max_minutes: 45 }), towns({}));
    assert.throws(() => towns({ map_outer_town_min_minutes: 500, map_outer_town_max_minutes: 600 }), /travel time limits/);
    assert.throws(() => towns({ map_outer_town_min_minutes: 1, map_outer_town_max_minutes: 1 }), /travel time limits/);
    assert.throws(
      () => resolveRuleset({ map_outer_town_min_minutes: 91 }),
      /map_outer_town_min_minutes must be at most map_outer_town_max_minutes/,
    );
  });

  /**
   * Guards that outer towns' roads make the same crossings as other roads (#345): on default maps every one is reached by
   * road from the market without a bridge longer than set.
   */
  it("reaches every outer town across mountains and rivers", () => {
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, defaultRuleset(players));
        const reached = byRoad(map, map.market);
        const towns = map.domains.flatMap((domain) => domain.outerTowns);
        assert.ok(towns.every((town) => reached.has(town)), `${String(players)} players, seed ${String(seed)}`);
        assert.ok(Math.max(0, ...bridges(map)) <= 3);
      }
    }
  });

  /** Guards the refusal when the outer ring has no room for the outer towns asked for. */
  it("refuses outer towns that do not fit", () => {
    assert.throws(
      () => generateMap(1, 8, resolveRuleset({ map_outer_width_hexes: 1, map_outer_towns_per_domain: 6 }, 8)),
      /no room for every outer town/,
    );
  });

  /** Guards the starting units: a Scout, a Soldier and a Builder by default (config), beside the hold, on its roads. */
  it("starts each seat with its units beside the hold", () => {
    const map = generateMap(4, 8, defaultRuleset(8));
    for (const domain of map.domains) {
      assert.deepEqual(
        domain.units.map((unit) => unit.kind),
        ["scout", "soldier", "builder"],
      );
      for (const unit of domain.units) {
        assert.equal(hexDistance(parseSpaceId(unit.space), parseSpaceId(domain.hold)), 1);
        assert.ok(byRoad(map, domain.hold).has(unit.space));
      }
    }
    const more = generateMap(4, 4, resolveRuleset({ map_starting_scouts: 0, map_starting_soldiers: 6 }));
    assert.equal(more.domains[0]?.units.length, 7);
  });

  /**
   * Guards that every hold and town is on open ground, and that no hold, town or starting unit is walled in: each is joined
   * to the market by road, whatever it stands on. Over many seeds, also on a map crowded with every feature.
   */
  it("keeps holds and towns on open ground, and joins them and the units to the market by road", () => {
    const crowded = {
      map_forest_percent: 100,
      map_mountain_percent: 40,
      map_hill_group_percent: 40,
      map_lake_percent: 100,
      map_lake_max_hexes: 100,
      map_rivers_per_1000_edge_hexes: 100,
    };
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds] of [[{}, 100], [crowded, 5]] as const) {
        const config = resolveRuleset(overrides, players);
        for (let seed = 0; seed < seeds; seed += 1) {
          const map = generateMap(seed, players, config);
          const reached = byRoad(map, map.market);
          for (const domain of map.domains) {
            for (const id of [domain.hold, ...domain.towns, ...domain.outerTowns]) {
              assert.equal(map.terrain[id], "open", `${String(players)} players, seed ${String(seed)}: ${id}`);
            }
            for (const id of [domain.hold, ...domain.towns, ...domain.outerTowns, ...domain.units.map((unit) => unit.space)]) {
              assert.ok(reached.has(id), `${String(players)} players, seed ${String(seed)}: no road to ${id}`);
            }
          }
        }
      }
    }
  });

  /**
   * Guards that starting units and the roads beside a hold leave the ground as it is (designer, 2026-12-19): the terrain is
   * the same without any units, and over 100 seeds some units start on a bridge and some on rough ground.
   */
  it("does not change the ground under starting units", () => {
    const none = { map_starting_scouts: 0, map_starting_soldiers: 0, map_starting_builders: 0 };
    for (const players of PLAYER_COUNTS) {
      const under = new Set<MapTerrain>();
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, defaultRuleset(players));
        assert.deepEqual(map.terrain, generateMap(seed, players, resolveRuleset(none, players)).terrain);
        map.domains.forEach(({ units }) => {
          units.forEach((unit) => under.add(map.terrain[unit.space] as MapTerrain));
        });
      }
      assert.ok(under.has("river") && under.has("forest"), [...under].join(", "));
    }
  });

  /** Guards the terrain gradient: a capital that only rivers enter, then rough and impassable ground rarer at the holds than beyond, on default maps (which have lakes). */
  it("makes rough and impassable terrain more common farther out", () => {
    for (const players of PLAYER_COUNTS) {
      const maps = Array.from({ length: 30 }, (_, seed) => generateMap(seed, players, defaultRuleset(players)));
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

  /**
   * Guards rivers: joined lines from the map edge, no wider than set, on every map, and long on most. A few that soon
   * leave the map are short, which is kept (designer, 2026-12-18). They run through the capital on some maps but never
   * over the market (designer, 2026-12-19).
   */
  it("makes rivers long lines from the map edge, no wider than set", () => {
    const [shortest, longest] = riverLengths(8);
    let long = 0;
    let through = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: 1 });
      const hexes = spacesOf(map, "river");
      assert.ok(hexes.some((id) => fromCentre(id) === map.radius), `seed ${String(seed)}: no river at the map edge`);
      assert.ok(hexes.length <= longest);
      assert.ok(isJoinedLine(map, "river"), `seed ${String(seed)}: not one line`);
      assert.equal(map.terrain[map.market], "open");
      const inside = hexes.filter((id) => map.capital.includes(id));
      // More than clipping a corner of it.
      through += inside.length > map.capital.length ** 0.5 ? 1 : 0;
      const wide = only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: 3 });
      const widest = spacesOf(wide, "river");
      assert.equal(wide.terrain[wide.market], "open");
      assert.ok(widest.length <= 3 * hexes.length + 3, `seed ${String(seed)}: wider than three`);
      long += extent(hexes) >= shortest / 2 ? 1 : 0;
    }
    assert.ok(long / 300 > 0.85, `only ${String(long)} of 300 rivers are long`);
    assert.ok(through > 0, "no river runs through the capital");
  });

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
      ["map_outer_town_min_minutes", 1, 1000],
      ["map_outer_town_max_minutes", 1, 1000],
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
      ["map_starting_builders", 0, 10],
      ["map_fair_market_percent", 0, 1000],
      ["map_fair_town_percent", 0, 1000],
      ["map_fair_outer_percent", 0, 1000],
      ["map_fair_edge_percent", 0, 1000],
      ["map_near_minutes", 1, 1000],
      ["map_farm_room", 0, 20],
      ["map_access_seats", 0, 8],
      ["map_candidates", 1, 1000],
      ["map_candidates_max", 1, 3000],
    ];
    assert.deepEqual(
      bounds.map(([key]) => key).sort(),
      Object.keys(DEFAULT_RULESET).filter((key) => key.startsWith("map_")).sort(),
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

  /** Guards that hill groups are painted around mountains, never over them: adding groups removes no mountain. */
  it("leaves mountains as they are under hill groups", () => {
    for (const seed of SEEDS) {
      const without = only(seed, { ...BARE, map_mountain_percent: 4 });
      const crowded = only(seed, { ...BARE, map_mountain_percent: 4, map_hill_group_percent: 80 });
      assert.ok(spacesOf(crowded, "hills").length > spacesOf(without, "hills").length);
      assert.deepEqual(spacesOf(crowded, "mountains"), spacesOf(without, "mountains"));
    }
  });

  /**
   * Guards river widths: 1 or 2, and with a width of 3 also short stretches of 3 (designer, 2026-12-19). A seed gives the
   * same course at every width, so a 2-wide river never has more than twice the hexes of its course. Over these 100 seeds
   * 4.3% of river hexes are in a spot 3 wide with stretches of at most 2 steps, against 1.6% with 1 step and 7.2% with 3.
   */
  it("widens rivers to three hexes for short stretches", () => {
    const total = new Map<number, number>();
    for (let seed = 0; seed < 100; seed += 1) {
      const hexes = (width: number): number =>
        spacesOf(only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: width }), "river").length;
      const course = hexes(1);
      assert.ok(hexes(2) <= 2 * course, `seed ${String(seed)}: wider than two`);
      for (const [width, count] of riverWidths(only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES }))) {
        total.set(width, (total.get(width) ?? 0) + count);
      }
    }
    const share = (total.get(3) ?? 0) / [...total.values()].reduce((sum, count) => sum + count, 0);
    assert.ok(share > 0.03 && share < 0.055, `${String(share)} of the river hexes are three wide`);
  });

  /** Guards that river width is set for each size of game (designer, 2026-12-19): at most 2 with 4 players and 3 with 8. */
  it("makes rivers narrower on the smaller map", () => {
    assert.equal(defaultRuleset(4).map_river_width, 2);
    assert.equal(defaultRuleset(8).map_river_width, 3);
  });

  /**
   * Guards that a river ends where it meets another (designer, 2026-12-19), instead of running on beside it as one wider
   * river. Over 300 seeds about 20 river hexes are in a spot more than 3 wide, against about 140 when rivers run on.
   */
  it("ends a river where it meets another", () => {
    let wide = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, map_rivers_per_1000_edge_hexes: defaultRuleset(8).map_rivers_per_1000_edge_hexes });
      for (const [width, count] of riverWidths(map)) {
        wide += width > 3 ? count : 0;
      }
    }
    assert.ok(wide < 60, `${String(wide)} river hexes in a spot more than 3 wide`);
  });

  /**
   * Guards that a river which ends where it meets another is joined to it, with no gap. These rivers are long enough to
   * cross the map, so each ends at the map edge or another river. A line that reaches `depth` hexes in from the edge and
   * comes back ends at least `depth` hexes from its source, so joined water that deep which has no two edge hexes that far
   * apart belongs to a river that stopped short.
   */
  it("joins a river to the one it ends at", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({
        ...NO_FEATURES,
        ...BARE,
        ...LONG_BRIDGES,
        map_rivers_per_1000_edge_hexes: 33,
        map_river_width: 3,
        map_river_min_length_percent: 200,
        map_river_max_length_percent: 200,
      }, players);
      for (let seed = 0; seed < 300; seed += 1) {
        const map = generateMap(seed, players, config);
        // A hold clears the river under it, which is no gap.
        const terrain = { ...map.terrain };
        for (const domain of map.domains) {
          terrain[domain.hold] = "river";
        }
        for (const water of groups({ ...map, terrain }, "river")) {
          const fromEdge = water.map((id) => map.radius - fromCentre(id));
          const banks = water.filter((id) => fromCentre(id) === map.radius);
          // The side hexes of a wide river can lie one hex deeper than its line.
          const depth = Math.max(...fromEdge) - 1;
          const isHoldAlone = banks.length === 0 && water.every((id) => map.terrain[id] !== "river");
          assert.ok(
            isHoldAlone || (banks.length > 0 && extent(banks) >= depth),
            `${String(players)} players, seed ${String(seed)}: a river stops short near ${water.at(-1) ?? ""}`,
          );
        }
      }
    }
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
