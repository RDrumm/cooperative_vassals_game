/** The fixed milestone-1 map, as data. Every game uses it; there is no other map yet. */

export const SPACES = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold", "c1", "C_hold"] as const;
export type SpaceId = (typeof SPACES)[number];

export interface Edge {
  from: SpaceId;
  to: SpaceId;
  length: number;
}

const EDGE_LENGTH = 10;

const EDGE_PAIRS: readonly (readonly [SpaceId, SpaceId])[] = [
  ["A_hold", "a1"],
  ["a1", "a2"],
  ["a2", "hub"],
  ["hub", "b2"],
  ["b2", "b1"],
  ["b1", "B_hold"],
  ["hub", "c1"],
  ["c1", "C_hold"],
];

export const EDGES: readonly Edge[] = EDGE_PAIRS.map(([from, to]) => ({ from, to, length: EDGE_LENGTH }));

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

/**
 * The cheapest path from one space to another, both ends included, by edge length. Ties go to the path that visits
 * the earlier-listed neighbours first, so the result never varies. Returns null if the spaces are not connected.
 */
export function shortestPath(start: SpaceId, goal: SpaceId): SpaceId[] | null {
  const best = new Map<SpaceId, number>([[start, 0]]);
  const previous = new Map<SpaceId, SpaceId>();
  const done = new Set<SpaceId>();
  for (;;) {
    let current: SpaceId | undefined;
    for (const space of SPACES) {
      const cost = best.get(space);
      if (cost !== undefined && !done.has(space) && (current === undefined || cost < (best.get(current) ?? Infinity))) {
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
    const cost = best.get(current) ?? 0;
    for (const edge of EDGES) {
      const next = edge.from === current ? edge.to : edge.to === current ? edge.from : undefined;
      if (next !== undefined && cost + edge.length < (best.get(next) ?? Infinity)) {
        best.set(next, cost + edge.length);
        previous.set(next, current);
      }
    }
  }
  const path: SpaceId[] = [goal];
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
