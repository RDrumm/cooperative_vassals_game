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
