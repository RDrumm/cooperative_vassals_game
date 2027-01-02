/** What the map generator's test files share (#405): one candidate map per seed, and what is measured on it. */
import assert from "node:assert/strict";
import { buildMap, hexDistance, neighbourIds, parseSpaceId } from "../../src/world/mapgen.ts";
import type { Domain, GameMap, MapTerrain } from "../../src/world/mapgen.ts";
import { defaultRuleset, resolveRuleset } from "../../src/world/ruleset.ts";
import type { Ruleset } from "../../src/world/ruleset.ts";

/**
 * One candidate map, built but not judged (the edge limit that ends a candidate early is lifted, and changes nothing else): what these tests are about holds on every candidate, so also on the one a
 * game gets, and one is made far faster. What only a game's map promises is checked with `pickedMap`.
 */
export const generateMap = (seed: number, players: number, config: Ruleset): GameMap => buildMap(seed, players, { ...config, map_fair_edge_percent: 1000 }).map;

export const CENTRE = { q: 0, r: 0 };

/**
 * The candidates of seeds 0 up to `seeds` that could be built, each with its seed. Under settings that crowd the map a
 * candidate may have no room for its towns (they are kept apart, #445, and off the main roads, #446), and a game tries
 * another. Fails when fewer than `least` percent of the seeds build.
 */
export function builtMaps(seeds: number, players: number, config: Ruleset, least: number): [number, GameMap][] {
  return built(seeds, least, (seed) => generateMap(seed, players, config));
}

/** As `builtMaps`, for whatever `make` builds from a seed. */
export function built<T>(seeds: number, least: number, make: (seed: number) => T): [number, T][] {
  const maps = Array.from({ length: seeds }, (_, seed) => seed).flatMap((seed): [number, T][] => {
    try {
      return [[seed, make(seed)]];
    } catch (error) {
      if (!(error instanceof RangeError && error.message.startsWith("there is no room"))) {
        throw error;
      }
      return [];
    }
  });
  assert.ok(maps.length * 100 >= seeds * least, `only ${String(maps.length)} of ${String(seeds)} candidates built`);
  return maps;
}

export const SEEDS = [0, 1, 2, 3, 42, 1234, 99_999, 4_294_967_295];

export const fromCentre = (id: string): number => hexDistance(CENTRE, parseSpaceId(id));

/** The places a player builds around from the start. */
export const homesOf = (domain: Domain): string[] => [domain.hold, ...domain.towns];

/** The spaces a unit gets to from `places` in at most `steps` steps, worked out apart from the generator. */
export function walked(map: GameMap, places: readonly string[], steps: number): Set<string> {
  const blocked = (id: string): boolean => ["mountains", "river", "lake"].includes(map.terrain[id] as string);
  const roads = new Set(map.roads.flatMap(({ from, to }) => [`${from} ${to}`, `${to} ${from}`]));
  const seen = new Set(places);
  for (let step = 0; step < steps; step += 1) {
    for (const at of [...seen]) {
      for (const next of neighbourIds(map, at)) {
        if (roads.has(`${at} ${next}`) || (!blocked(at) && !blocked(next))) {
          seen.add(next);
        }
      }
    }
  }
  return seen;
}

/** The marked spaces a player may build on: within 3 spaces, in a straight line, of their hold or a town of theirs. */
export function marksOf(map: GameMap, domain: Domain): string[] {
  const places = [...homesOf(domain), ...domain.outerTowns].map(parseSpaceId);
  return Object.keys(map.deposits).filter((id) =>
    places.some((place) => hexDistance(place, parseSpaceId(id)) <= 3),
  );
}

/** Checks that every marked space lies where its building may go, for exactly one player, who can walk there. */
export function assertMarkedSpaces(map: GameMap, label: string): void {
  const used = new Set([
    ...map.capital,
    ...map.roads.flatMap((road) => [road.from, road.to]),
    ...map.domains.flatMap((domain) => [...homesOf(domain), ...domain.outerTowns]),
  ]);
  const ground = { stone: ["hills"], ore: ["hills"], gold: ["hills"], timber: ["forest"], fish: ["river", "lake"] };
  const homes = map.domains.flatMap(homesOf).map(parseSpaceId);
  const owners = map.domains.map((domain) => {
    const places = [...homesOf(domain), ...domain.outerTowns];
    return { marks: new Set(marksOf(map, domain)), three: walked(map, places, 3), two: walked(map, places, 2) };
  });
  for (const [id, kind] of Object.entries(map.deposits)) {
    const at = `${label}: ${kind} at ${id}`;
    const beside = neighbourIds(map, id);
    assert.ok(ground[kind].includes(map.terrain[id] as string), `${at} is on ${String(map.terrain[id])}`);
    assert.ok(kind !== "ore" || beside.some((next) => map.terrain[next] === "mountains"), `${at} has no mountain`);
    assert.ok(!used.has(id), `${at} is on a road, a place or the capital`);
    const own = owners.filter(({ marks }) => marks.has(id));
    assert.equal(own.length, 1, `${at}: players who could build there`);
    // Fish are taken from a space beside the water, which is a step less away.
    const reached = own.some(({ three, two }) =>
      kind === "fish"
        ? beside.some((next) => two.has(next) && !["mountains", "river", "lake"].includes(map.terrain[next] as string))
        : three.has(id),
    );
    assert.ok(reached, `${at} cannot be walked to`);
    if (kind === "stone" || kind === "ore" || kind === "gold") {
      const hex = parseSpaceId(id);
      assert.ok(homes.every((home) => hexDistance(home, hex) > 3), `${at} is in reach from the start`);
    }
  }
}

export const NO_FEATURES = {
  map_forest_percent: 0,
  map_mountain_percent: 0,
  map_hill_group_percent: 0,
  map_lake_percent: 0,
  map_rivers_per_1000_edge_hexes: 0,
};

/** No marked spaces, so that no ground is added for them. */
export const NO_MARKS = {
  map_stone_deposits: 0,
  map_ore_deposits: 0,
  map_gold_deposits: 0,
  map_timber_spots: 0,
  map_start_timber_spots: 0,
  map_fish_spots: 0,
  map_start_fish_spots: 0,
};

/** The outer ring of the maps of `only`. Fixed, because the amounts below give one feature on a map of this size only. */
const FEATURE_MAP = { map_outer_width_hexes: 10 };

/** An 8-player map with only the features `amounts` asks for, of the same size whatever the default is (#605). */
export function only(seed: number, amounts: Partial<Ruleset>): GameMap {
  return generateMap(seed, 8, resolveRuleset({ ...FEATURE_MAP, ...NO_FEATURES, ...NO_MARKS, ...amounts }, 8));
}

/** Amounts that give a map of `only` exactly one feature of a kind. */
export const ONE_FOREST = { map_forest_percent: 2 };

export const ONE_HILL_GROUP = { map_hill_group_percent: 1 };

export const ONE_LAKE = { map_lake_percent: 1 };

export const ONE_RIVER = { map_rivers_per_1000_edge_hexes: 10 };

/** Bridges long enough that no river is cut short under a road. */
export const LONG_BRIDGES = { map_bridge_max_hexes: 10 };

/** The shortest and longest river on a map of `only`, in hexes. */
export function riverLengths(): [number, number] {
  const config = defaultRuleset(8);
  const width = 2 * only(1, {}).radius + 1;
  return [config.map_river_min_length_percent, config.map_river_max_length_percent].map((percent) =>
    Math.round((width * percent) / 100),
  ) as [number, number];
}

/** Nothing is cleared but the holds, so the terrain is the same whatever else a later step draws. */
export const BARE = { map_towns_per_domain: 0, map_outer_towns_per_domain: 0, map_starting_scouts: 0, map_starting_soldiers: 0 };

export const spacesOf = (map: GameMap, kind: MapTerrain): string[] => map.spaces.filter((id) => map.terrain[id] === kind);

/** The joined groups of spaces of one kind of terrain. */
export function groups(map: GameMap, kind: MapTerrain): string[][] {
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
export function isJoinedLine(map: GameMap, kind: MapTerrain): boolean {
  const hexes = spacesOf(map, kind);
  const terrain = { ...map.terrain };
  for (const domain of map.domains) {
    terrain[domain.hold] = kind;
  }
  const holding = groups({ ...map, terrain }, kind).filter((group) => group.some((id) => map.terrain[id] === kind));
  return holding.length === 1 && extent(hexes) >= Math.floor((hexes.length - 1) / 2);
}

/** The most hex steps between any two of the spaces. */
export function extent(ids: readonly string[]): number {
  const hexes = ids.map(parseSpaceId);
  return Math.max(...hexes.flatMap((from) => hexes.map((to) => hexDistance(from, to))));
}

/** The spaces reachable from `start` along roads without entering a space `avoid` refuses. */
export function byRoad(map: GameMap, start: string, avoid: (next: string, at: string) => boolean = () => false): Set<string> {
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

export const isWater = (map: GameMap, id: string): boolean => ["river", "lake"].includes(map.terrain[id] as string);

/**
 * The lengths of a map's bridges: for each stretch of water that roads lead across without touching land, the hexes of
 * water from one end to the other end farthest from it.
 */
export function bridges(map: GameMap): number[] {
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
export function share(maps: readonly GameMap[], from: number, to: number, matches: (terrain: MapTerrain) => boolean): number {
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
