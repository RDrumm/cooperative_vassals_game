/**
 * The fixed map, as data. Every game uses it; there is no other map yet. It is a small patch of same-size hexes
 * (design decision 2026-11-29): two spaces are joined by an edge exactly when their hexes share a side.
 *
 * Remove when: real map generation replaces the fixed map (Milestone 5).
 */

export const SPACES = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold", "c1", "C_hold"] as const;
export type SpaceId = (typeof SPACES)[number];

/** A hex in axial coordinates. */
export interface Hex {
  q: number;
  r: number;
}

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

/** Whether two hexes share a side (each hex has up to six such neighbours). */
export function sharesSide(a: Hex, b: Hex): boolean {
  const q = a.q - b.q;
  const r = a.r - b.r;
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === 1;
}

export type Terrain = "open" | "rough";

/** Placeholder terrain. Remove when: real map generation places terrain (Milestone 5). */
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
  length: number;
  road: Road | null;
}

/** Every edge is the same length on a hex grid; only bearers read it. */
const EDGE_LENGTH = 10;

/**
 * Each edge with the starting condition of its road, or null for no road. A game's later changes are stored per game
 * (table `road_conditions`). Placeholder roads. Remove when: real map generation places roads (Milestone 5).
 */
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
  length: EDGE_LENGTH,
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

/** A bearer's path: the cheapest by edge length. */
export function shortestPath(start: SpaceId, goal: SpaceId): SpaceId[] | null {
  return cheapestPath({ spaces: SPACES, edges: EDGES }, start, goal, (edge) => edge.length);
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
