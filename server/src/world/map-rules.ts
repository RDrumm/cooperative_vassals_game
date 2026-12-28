/**
 * The rules every map meets and the score the best of them is picked by (#394, `docs/map-generation-plan.md`). They
 * judge a finished candidate and know nothing of how it was built, so a new rule is one more entry in `MAP_RULES`.
 * Only integer arithmetic is used, so the same candidate is judged the same everywhere.
 */
import { HexGrid, TravelTimes } from "./map-grid.ts";
import { DIRECTIONS, TOWN_STEPS, canCross, groundUnder, hexDistance, parseSpaceId, suppliesOf } from "./mapgen.ts";
import type { BuiltMap, MapTerrain, Supplies } from "./mapgen.ts";
import { hopTimeMs, unitPace } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";

/** What the rules look at, one entry for each seat. Times are game milliseconds; a town time is the sum of the towns'. */
export interface MapMeasures {
  market: number[];
  towns: number[];
  outer: number[];
  /** From the map edge to the hold along the main road. */
  edge: number[];
  /** The trip from the hold to each outer town. */
  outerTrips: number[][];
  /** Steps from the seat's towns to the nearest other town, of any seat; Infinity where there is none. */
  townGap: number[];
  /** How many of the seat's towns are on a main road, of any seat. */
  townsOnMainRoad: number[];
  /** Free open hexes near the starting towns. */
  farmRoom: number[];
  /** Whether a free hex of each kind is near one of the seat's outer towns. */
  outerHills: boolean[];
  /** Whether a free hex of each kind is near any of the seat's towns. */
  forest: boolean[];
  oreHills: boolean[];
}

export function measureMap({ map, mainRoads, marketRoads }: BuiltMap, config: Ruleset): MapMeasures {
  const hexes = map.spaces.map(parseSpaceId);
  const grid = new HexGrid(map.radius, hexes, map.spaces, DIRECTIONS);
  const pace = unitPace(config);
  const times = new TravelTimes(
    grid,
    (rough, road) => hopTimeMs(pace, rough ? "rough" : "open", road ? { condition: 100 } : null),
    canCross,
  );
  map.spaces.forEach((id, at) => {
    const terrain = map.terrain[id] as MapTerrain;
    times.terrain[at] = terrain;
    times.rough[at] = groundUnder(terrain) === "rough" ? 1 : 0;
  });
  const onRoad = new Set<string>();
  for (const { from, to } of map.roads) {
    times.addRoad(from, to);
    onRoad.add(from).add(to);
  }
  // A road, a hold or a town takes a hex's place.
  const used = new Set([
    ...onRoad,
    ...map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]),
  ]);
  /** The free hexes a unit can get from to `town` in time, by number, with what each supplies. */
  const near = (town: string): [number, Supplies][] => {
    const reached = times.from(grid.numberOf(town), config.map_near_minutes * 60_000, true);
    return [...reached].flatMap((ms, at): [number, Supplies][] => {
      const id = map.spaces[at] as string;
      if (ms === Infinity || used.has(id)) {
        return [];
      }
      const beside = [...grid.around.subarray(6 * at, 6 * at + 6)].map((next) => map.terrain[map.spaces[next] ?? ""]);
      return [[at, suppliesOf(map.terrain[id] as MapTerrain, beside)]];
    });
  };
  const measures: MapMeasures = {
    market: [],
    towns: [],
    outer: [],
    edge: [],
    outerTrips: [],
    townGap: [],
    townsOnMainRoad: [],
    farmRoom: [],
    outerHills: [],
    forest: [],
    oreHills: [],
  };
  const allTowns = map.domains.flatMap((domain, seat) =>
    [...domain.towns, ...domain.outerTowns].map((id) => ({ seat, hex: parseSpaceId(id) })),
  );
  const onMainRoad = new Set([...mainRoads, ...marketRoads].flat());
  map.domains.forEach((domain, seat) => {
    const fromHold = times.from(grid.numberOf(domain.hold));
    const to = (id: string): number => fromHold[grid.numberOf(id)] as number;
    const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
    const outerTrips = domain.outerTowns.map(to);
    measures.market.push(to(map.market));
    measures.towns.push(sum(domain.towns.map(to)));
    measures.outer.push(sum(outerTrips));
    measures.outerTrips.push(outerTrips);
    // A town is left out by its place in the list, so that two on one hex are 0 steps apart.
    const gaps = allTowns.flatMap((town, at) =>
      town.seat === seat
        ? allTowns.filter((_, other) => other !== at).map((other) => hexDistance(town.hex, other.hex))
        : [],
    );
    measures.townGap.push(Math.min(...gaps));
    measures.townsOnMainRoad.push([...domain.towns, ...domain.outerTowns].filter((id) => onMainRoad.has(id)).length);
    const road = mainRoads[seat] as string[];
    measures.edge.push(
      sum(
        road
          .slice(0, -1)
          .map((id) => hopTimeMs(pace, groundUnder(map.terrain[id] as MapTerrain), { condition: 100 })),
      ),
    );
    const starting = domain.towns.flatMap(near);
    const outer = domain.outerTowns.flatMap(near);
    const all = [...starting, ...outer];
    measures.farmRoom.push(new Set(starting.filter(([, supplies]) => supplies.farm).map(([at]) => at)).size);
    measures.outerHills.push(outer.some(([, supplies]) => supplies.hills));
    measures.forest.push(all.some(([, supplies]) => supplies.forest));
    measures.oreHills.push(all.some(([, supplies]) => supplies.oreHills));
  });
  return measures;
}

/** The travel times that are compared between seats, each with the setting that limits it. */
const TRAVEL_LIMITS = [
  ["market", "map_fair_market_percent"],
  ["towns", "map_fair_town_percent"],
  ["outer", "map_fair_outer_percent"],
  ["edge", "map_fair_edge_percent"],
] as const;

export interface MapRule {
  name: string;
  met: (measures: MapMeasures, config: Ruleset) => boolean;
}

/** Whether the slowest seat's trip is at most `percent` longer than the fastest's. */
function within(times: readonly number[], percent: number): boolean {
  const least = Math.min(...times);
  return (Math.max(...times) - least) * 100 <= least * percent;
}

const enough = (seats: readonly boolean[], wanted: number): boolean =>
  seats.filter(Boolean).length >= Math.min(wanted, seats.length);

export const MAP_RULES: readonly MapRule[] = [
  ...TRAVEL_LIMITS.map(([measure, setting]): MapRule => ({
    name: `even trips: ${measure}`,
    met: (measures, config) => within(measures[measure], config[setting]),
  })),
  {
    name: "outer town travel times",
    met: (measures, config) =>
      measures.outerTrips
        .flat()
        .every(
          (ms) => ms >= config.map_outer_town_min_minutes * 60_000 && ms <= config.map_outer_town_max_minutes * 60_000,
        ),
  },
  {
    name: "towns apart",
    met: (measures) => measures.townGap.every((steps) => steps >= TOWN_STEPS),
  },
  {
    name: "towns off main roads",
    met: (measures) => measures.townsOnMainRoad.every((towns) => towns === 0),
  },
  {
    name: "farm room",
    met: (measures, config) =>
      config.map_towns_per_domain === 0 || measures.farmRoom.every((room) => room >= config.map_farm_room),
  },
  {
    name: "hills near outer towns",
    met: (measures, config) => config.map_outer_towns_per_domain === 0 || measures.outerHills.every(Boolean),
  },
  { name: "seats near forest", met: (measures, config) => enough(measures.forest, config.map_access_seats) },
  { name: "seats near ore hills", met: (measures, config) => enough(measures.oreHills, config.map_access_seats) },
];

/** The names of the rules a candidate breaks; none when it may be a game's map. */
export function brokenRules(measures: MapMeasures, config: Ruleset): string[] {
  return MAP_RULES.filter((rule) => !rule.met(measures, config)).map((rule) => rule.name);
}

/**
 * How uneven a map's trips are; lower is better. For each travel limit, how far the slowest seat is behind the fastest
 * in thousandths, as a share of what the limit allows.
 */
export function unevenness(measures: MapMeasures, config: Ruleset): number {
  return TRAVEL_LIMITS.reduce((score, [measure, setting]) => {
    const least = Math.min(...measures[measure]);
    const behind = least === 0 ? 0 : Math.floor(((Math.max(...measures[measure]) - least) * 100_000) / least);
    return score + Math.floor(behind / Math.max(1, config[setting]));
  }, 0);
}
