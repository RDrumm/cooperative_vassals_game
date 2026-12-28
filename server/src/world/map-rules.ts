/**
 * The rules every map meets and the score the best of them is picked by (#394 and #395, `docs/architecture.md`). They
 * judge a finished candidate and know nothing of how it was built, so a new rule is one more entry in `MAP_RULES`.
 * Only integer arithmetic is used, so the same candidate is judged the same everywhere.
 */
import { DEPOSIT_KINDS, DEPOSIT_WORTH, ENOUGH_PERCENT, EVEN_PERCENT, SPOTS_AT_START, SPOT_WORTH, plots, stepsOn, terrainWorth } from "./deposits.ts";
import { HexGrid, TravelTimes } from "./map-grid.ts";
import { DIRECTIONS, TOWN_STEPS, canCross, groundUnder, hexDistance, parseSpaceId } from "./mapgen.ts";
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
  /** Open spaces next to the starting towns that a farm could go on. */
  farmRoom: number[];
  /** Whether a forest the seat could build on is near one of its towns. */
  forest: boolean[];
  /** For each deposit kind, in `DEPOSIT_KINDS` order, how many seats have one near their towns. */
  kindSeats: number[];
  /** Whether a deposit is near one of the seat's outer towns. */
  outerDeposit: boolean[];
  /** How many kinds of deposit are near any seat's outer towns. */
  outerKinds: number;
  /** What each seat can collect in all: its deposits and its farm, fishery and forest spaces, weighted. */
  worth: number[];
  /** Timber spots in reach of each seat's hold and starting towns. */
  startTimber: number[];
  /** How many deposits the map has. */
  deposits: number;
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
  const range = config.build_range_hexes;
  const free = plots(map, range);
  const stepsFrom = stepsOn(map);
  const places = map.domains.map((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns].map(parseSpaceId));
  const starts = map.domains.map((domain) => [domain.hold, ...domain.towns].map(parseSpaceId));
  const inRange = (own: readonly (readonly Hex[])[], hex: Hex): number[] =>
    own.flatMap((each, seat) => (each.some((place) => hexDistance(place, hex) <= range) ? [seat] : []));
  const found = Object.entries(map.deposits).map(([id, kind]) => {
    const hex = parseSpaceId(id);
    return { id, kind, inRangeOf: inRange(places, hex), fromStart: inRange(starts, hex) };
  });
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
    forest: [],
    kindSeats,
    outerDeposit: [],
    outerKinds: 0,
    startTimber: map.domains.map(
      (_, seat) => found.filter((each) => each.kind === "timber" && each.fromStart.includes(seat)).length,
    ),
    deposits: found.filter((each) => each.kind !== "timber" && each.kind !== "fish").length,
    worth: terrainWorth(map, free).map(
      (worth, seat) =>
        found
          .filter((each) => each.inRangeOf.includes(seat))
          .reduce((sum, each) => sum + (each.kind === "timber" || each.kind === "fish" ? SPOT_WORTH : DEPOSIT_WORTH), worth),
    ),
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
    const besideStarting = stepsFrom(domain.towns, 1);
    const outer = stepsFrom(domain.outerTowns, range);
    const all = stepsFrom([...domain.towns, ...domain.outerTowns], range);
    measures.farmRoom.push(free.filter((plot) => plot.terrain === "open" && besideStarting.has(plot.id)).length);
    measures.forest.push(
      free.some((plot) => plot.terrain === "forest" && plot.owner === seat && all.has(plot.id)),
    );
    DEPOSIT_KINDS.forEach((kind, at) => {
      const has = found.some((each) => each.kind === kind && all.has(each.id));
      kindSeats[at] = (kindSeats[at] as number) + (has ? 1 : 0);
    });
    const atOuter = found.filter((each) => outer.has(each.id));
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

export const MAP_RULES: readonly MapRule[] = [
  // Trips to the market are not limited, only preferred even by the score (designer, 2026-12-28).
  ...TRAVEL_LIMITS.filter(([measure]) => measure !== "market").map(([measure, setting]): MapRule => ({
    name: `even trips: ${measure}`,
    met: (measures, config) => within(measures[measure], config[setting]),
  })),
  { name: "timber at the start", met: (measures) => measures.startTimber.every((spots) => spots >= SPOTS_AT_START) },
  {
    name: "enough deposits",
    met: (measures, config) =>
      measures.deposits * 100 >=
      ENOUGH_PERCENT * (config.map_stone_deposits + config.map_ore_deposits + config.map_gold_deposits),
  },
  { name: "even resources", met: (measures) => within(measures.worth, EVEN_PERCENT) },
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
