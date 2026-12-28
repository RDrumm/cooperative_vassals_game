/**
 * The rules every map meets and the score the best of them is picked by (#394, `docs/map-generation-plan.md`). They
 * judge a finished candidate and know nothing of how it was built, so a new rule is one more entry in `MAP_RULES`.
 * Only integer arithmetic is used, so the same candidate is judged the same everywhere.
 */
import { DEPOSIT_KINDS, READING, plots, inReach } from "./deposits.ts";
import type { Plot } from "./deposits.ts";
import { HexGrid, TravelTimes } from "./map-grid.ts";
import { DIRECTIONS, TOWN_STEPS, canCross, groundUnder, hexDistance, parseSpaceId, suppliesOf } from "./mapgen.ts";
import type { BuiltMap, Hex, MapTerrain } from "./mapgen.ts";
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
  /** For each deposit kind, how many seats have one near. */
  kindSeats: number[];
  /** Whether a deposit is near one of the seat's outer towns. */
  outerDeposit: boolean[];
  /** How many kinds of deposit are near any seat's outer towns. */
  outerKinds: number;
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
  const range = config.map_near_hexes;
  const free = plots(map, range);
  const found = (map.deposits ?? []).flatMap((deposit) =>
    free.filter((plot) => plot.id === deposit.space).map((plot) => ({ ...plot, kind: deposit.kind })),
  );
  const kindSeats = DEPOSIT_KINDS.map(() => 0);
  const outerKinds = new Set<string>();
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
    kindSeats,
    outerDeposit: [],
    outerKinds: 0,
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
    const starting = domain.towns.map(parseSpaceId);
    const outer = domain.outerTowns.map(parseSpaceId);
    const all: Hex[] = [...starting, ...outer, ...(READING.hold ? [parseSpaceId(domain.hold)] : [])];
    const mine = (plot: Plot): boolean => !READING.closer || plot.owner === seat;
    const some = (places: readonly Hex[], wanted: (plot: Plot) => boolean): boolean =>
      free.some((plot) => inReach(plot, places, range) && mine(plot) && wanted(plot));
    const supplies = (plot: Plot): ReturnType<typeof suppliesOf> => suppliesOf(plot.terrain, plot.beside);
    measures.farmRoom.push(free.filter((plot) => inReach(plot, starting, 1) && supplies(plot).farm).length);
    measures.outerHills.push(some(outer, (plot) => supplies(plot).hills));
    measures.forest.push(some(all, (plot) => supplies(plot).forest));
    measures.oreHills.push(some(all, (plot) => supplies(plot).oreHills));
    DEPOSIT_KINDS.forEach((kind, at) => {
      const has = found.some((each) => each.kind === kind && inReach(each, all, range));
      kindSeats[at] = (kindSeats[at] as number) + (has ? 1 : 0);
    });
    const atOuter = found.filter((each) => inReach(each, outer, range));
    atOuter.forEach((each) => outerKinds.add(each.kind));
    measures.outerDeposit.push(atOuter.length > 0);
  });
  measures.outerKinds = outerKinds.size;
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
  ...DEPOSIT_KINDS.map((kind, at): MapRule => ({
    name: `deposits: ${kind}`,
    met: (measures, config) =>
      (measures.kindSeats[at] as number) >= Math.min(config.map_access_seats, measures.farmRoom.length),
  })),
  {
    name: "deposit near outer towns",
    met: (measures, config) => config.map_outer_towns_per_domain === 0 || measures.outerDeposit.every(Boolean),
  },
  {
    name: "outer deposits of two kinds",
    met: (measures, config) => config.map_outer_towns_per_domain === 0 || measures.outerKinds > 1,
  },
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
