/**
 * A small hand-made 9-space map for tests of the rules (designer, 2026-12-14: tests may keep small maps as fixtures
 * that no game route can select). `createGame` takes `FIXTURE_MAP` as its `map` option. The lookups here are kept
 * apart from the server's, so tests can compare the two.
 */
import { WorldMap } from "../../src/world/game-map.ts";
import type { StoredMap } from "../../src/world/game-map.ts";
import type { Hex, MapTerrain } from "../../src/world/mapgen.ts";

/** Whether two hexes share a side (each hex has up to six such neighbours). */
export function sharesSide(a: Hex, b: Hex): boolean {
  const q = a.q - b.q;
  const r = a.r - b.r;
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === 1;
}

export const SPACES = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold", "c1", "C_hold"] as const;
export type SpaceId = (typeof SPACES)[number];

/** Where each space sits on the hex grid. */
export const HEXES: Readonly<Record<SpaceId, Hex>> = {
  A_hold: { q: -3, r: 0 },
  a1: { q: -2, r: 0 },
  a2: { q: -1, r: 0 },
  hub: { q: 0, r: 0 },
  b2: { q: 1, r: -1 },
  b1: { q: 2, r: -2 },
  B_hold: { q: 3, r: -3 },
  c1: { q: 0, r: 1 },
  C_hold: { q: 0, r: 2 },
};

/** "rough" stands for Forest here. */
export type Terrain = "open" | "rough";

export const TERRAIN: Readonly<Record<SpaceId, Terrain>> = {
  A_hold: "open",
  a1: "open",
  a2: "rough",
  hub: "open",
  b2: "open",
  b1: "open",
  B_hold: "open",
  c1: "rough",
  C_hold: "open",
};

/** A road on an edge. `condition` is a whole percentage: 100 is undamaged, 0 gives no speed-up at all. */
export interface Road {
  condition: number;
}

export interface Edge {
  from: SpaceId;
  to: SpaceId;
  road: Road | null;
}

/** Each edge with the starting condition of its road, or null for no road. */
const EDGE_ROADS: readonly (readonly [SpaceId, SpaceId, number | null])[] = [
  ["A_hold", "a1", 100],
  ["a1", "a2", 100],
  ["a2", "hub", 100],
  ["hub", "b2", 100],
  ["b2", "b1", 100],
  ["b1", "B_hold", 100],
  ["hub", "c1", 50],
  ["c1", "C_hold", null],
];

export const EDGES: readonly Edge[] = EDGE_ROADS.map(([from, to, condition]) => ({
  from,
  to,
  road: condition === null ? null : { condition },
}));

/** Seat i's hold. */
export const SEAT_HOLDS: readonly SpaceId[] = ["A_hold", "B_hold", "C_hold"];

/** Returns the hold space of seat `index`, or throws for a seat the map does not have. */
export function holdForSeat(index: number): SpaceId {
  const hold = SEAT_HOLDS[index];
  if (hold === undefined) {
    throw new RangeError(`The fixed map has no seat ${String(index)}`);
  }
  return hold;
}

/** The edge between two adjacent spaces, in either direction, or undefined if they are not adjacent. */
export function edgeBetween(a: SpaceId, b: SpaceId): Edge | undefined {
  return EDGES.find((edge) => (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a));
}

/** A graph of spaces joined by two-way edges. */
export interface Graph<S extends string, E extends { from: S; to: S }> {
  spaces: readonly S[];
  edges: readonly E[];
}

/**
 * The path with the smallest total cost from one space to another, both ends included; `cost` is what crossing an
 * edge into the space `into` costs and must be positive. Equal costs are settled by the order spaces and edges are
 * listed in, so the result never varies. Returns null if the spaces are not connected.
 */
export function cheapestPath<S extends string, E extends { from: S; to: S }>(
  graph: Graph<S, E>,
  start: S,
  goal: S,
  cost: (edge: E, into: S) => number,
): S[] | null {
  const best = new Map<S, number>([[start, 0]]);
  const previous = new Map<S, S>();
  const done = new Set<S>();
  for (;;) {
    let current: S | undefined;
    for (const space of graph.spaces) {
      const total = best.get(space);
      if (total !== undefined && !done.has(space) && (current === undefined || total < (best.get(current) ?? Infinity))) {
        current = space;
      }
    }
    if (current === undefined) {
      return null;
    }
    if (current === goal) {
      break;
    }
    done.add(current);
    const reached = best.get(current) ?? 0;
    for (const edge of graph.edges) {
      const next = edge.from === current ? edge.to : edge.to === current ? edge.from : undefined;
      if (next === undefined) {
        continue;
      }
      const total = reached + cost(edge, next);
      if (total < (best.get(next) ?? Infinity)) {
        best.set(next, total);
        previous.set(next, current);
      }
    }
  }
  const path: S[] = [goal];
  for (let at = goal; at !== start; ) {
    const before = previous.get(at);
    if (before === undefined) {
      return null;
    }
    path.unshift(before);
    at = before;
  }
  return path;
}

/** The number of hops (edges) from `start` to every space it can reach, `start` itself being 0. */
export function hopDistances(start: SpaceId): Map<SpaceId, number> {
  const distance = new Map<SpaceId, number>([[start, 0]]);
  const queue: SpaceId[] = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head] as SpaceId;
    const next = (distance.get(current) ?? 0) + 1;
    for (const edge of EDGES) {
      const neighbour = edge.from === current ? edge.to : edge.to === current ? edge.from : undefined;
      if (neighbour !== undefined && !distance.has(neighbour)) {
        distance.set(neighbour, next);
        queue.push(neighbour);
      }
    }
  }
  return distance;
}

/** The fixture as a game stores it. */
export const FIXTURE_MAP: StoredMap = {
  generatorVersion: 0,
  players: SEAT_HOLDS.length,
  radius: 3,
  market: "hub",
  capital: ["hub"],
  spaces: [...SPACES],
  terrain: Object.fromEntries(SPACES.map((space) => [space, TERRAIN[space] === "rough" ? "forest" : "open"])),
  roads: EDGES.flatMap(({ from, to, road }) => (road === null ? [] : [{ from, to, condition: road.condition }])),
  roadExits: [],
  deposits: {},
  domains: SEAT_HOLDS.map((hold, seat) => ({ seat, hold, towns: [], outerTowns: [], units: [] })),
  hexes: { ...HEXES },
};

/** The fixture as the rules use it, for tests of pure functions. */
export const FIXTURE_WORLD = new WorldMap(FIXTURE_MAP);

/** A hand-made map of the named hexes, listed in that order, with seat i's hold at `holds[i]`. */
export function storedMapOf(
  hexes: Readonly<Record<string, Hex>>,
  terrain: Readonly<Record<string, MapTerrain>> = {},
  roads: readonly (readonly [string, string, number])[] = [],
  holds: readonly string[] = [],
): StoredMap {
  const spaces = Object.keys(hexes);
  return {
    ...FIXTURE_MAP,
    players: holds.length,
    spaces,
    hexes: { ...hexes },
    terrain: Object.fromEntries(spaces.map((space) => [space, terrain[space] ?? "open"])),
    roads: roads.map(([from, to, condition]) => ({ from, to, condition })),
    domains: holds.map((hold, seat) => ({ seat, hold, towns: [], outerTowns: [], units: [] })),
  };
}

/** The same, as the rules use it, for path tests. */
export function worldOf(...parts: Parameters<typeof storedMapOf>): WorldMap {
  return new WorldMap(storedMapOf(...parts));
}

/**
 * The fixture with every space named by its hex, as a generated map names them ("-3,0"), and with two towns for the
 * first seat and an unclaimed outer town for the second, so the golden view the client tests read has the ids and places the client expects (#335).
 */
function hexIdMap(): StoredMap {
  const id = (space: string): string => {
    const hex = HEXES[space as SpaceId];
    return `${String(hex.q)},${String(hex.r)}`;
  };
  return {
    generatorVersion: FIXTURE_MAP.generatorVersion,
    players: FIXTURE_MAP.players,
    radius: FIXTURE_MAP.radius,
    market: id(FIXTURE_MAP.market),
    capital: FIXTURE_MAP.capital.map(id),
    spaces: FIXTURE_MAP.spaces.map(id),
    terrain: Object.fromEntries(FIXTURE_MAP.spaces.map((space) => [id(space), FIXTURE_MAP.terrain[space] as MapTerrain])),
    roads: FIXTURE_MAP.roads.map((road) => ({ ...road, from: id(road.from), to: id(road.to) })),
    domains: FIXTURE_MAP.domains.map((domain) => ({
      ...domain,
      hold: id(domain.hold),
      towns: domain.seat === 0 ? [id("a1"), id("a2")] : [],
      outerTowns: domain.seat === 1 ? [id("b1")] : [],
    })),
    // One exit, on the map's first road, so the golden views carry the field.
    // One of each kind, for the golden view's client tests (#395).
    deposits: Object.fromEntries(
      (["stone", "ore", "gold"] as const).map((kind, at) => [id(FIXTURE_MAP.spaces[at + 2] as string), kind]),
    ),
    roadExits: FIXTURE_MAP.roads.slice(0, 1).map((road) => ({ space: id(road.to), from: id(road.from) })),
  };
}

/** The same, as the rules use it, for the golden contract files. */
export const HEX_ID_WORLD = new WorldMap(hexIdMap());

/** The map with `towns[seat]` as each seat's towns: a game on it has one Builder for each (#530). */
export function withTowns(map: StoredMap, towns: readonly (readonly string[])[]): StoredMap {
  return { ...map, domains: map.domains.map((domain) => ({ ...domain, towns: [...(towns[domain.seat] ?? [])] })) };
}
