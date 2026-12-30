/**
 * How long units and bearers take (design 2026-11-29, 2026-12-10): pure functions of the traveller's pace, the terrain
 * of the space being entered and the road on the edge. Its shortest path is the one with the least total travel time,
 * however many hops.
 */
import type { Edge, Ground, Road, SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";

type TerrainAndRoadConfig = Pick<Ruleset, "rough_terrain_time_percent" | "road_time_percent">;

/** How fast a traveller is: its own time for an open hop without a road, and the shared terrain and road numbers. */
export type Pace = TerrainAndRoadConfig & { seconds_per_hop: number };

export function unitPace(config: TerrainAndRoadConfig & Pick<Ruleset, "unit_seconds_per_hop">): Pace {
  const { unit_seconds_per_hop, rough_terrain_time_percent, road_time_percent } = config;
  return { seconds_per_hop: unit_seconds_per_hop, rough_terrain_time_percent, road_time_percent };
}

export function bearerPace(config: TerrainAndRoadConfig & Pick<Ruleset, "bearer_seconds_per_hop">): Pace {
  const { bearer_seconds_per_hop, rough_terrain_time_percent, road_time_percent } = config;
  return { seconds_per_hop: bearer_seconds_per_hop, rough_terrain_time_percent, road_time_percent };
}

export function builderPace(config: TerrainAndRoadConfig & Pick<Ruleset, "builder_seconds_per_hop">): Pace {
  const { builder_seconds_per_hop, rough_terrain_time_percent, road_time_percent } = config;
  return { seconds_per_hop: builder_seconds_per_hop, rough_terrain_time_percent, road_time_percent };
}

export function wagonPace(config: TerrainAndRoadConfig & Pick<Ruleset, "wagon_seconds_per_hop">): Pace {
  const { wagon_seconds_per_hop, rough_terrain_time_percent, road_time_percent } = config;
  return { seconds_per_hop: wagon_seconds_per_hop, rough_terrain_time_percent, road_time_percent };
}

/** A road condition a game has changed; the spaces are in the order the map lists the edge. */
export interface RoadCondition {
  from: SpaceId;
  to: SpaceId;
  condition: number;
}

/**
 * The conditions in force: the stored ones, and for every road into or out of a damaged space at most
 * `damagedCondition`: a worse road stays as it is. Damage only hides a stored condition, so it is back once both ends
 * are repaired.
 */
export function withDamage(
  map: WorldMap,
  stored: readonly RoadCondition[],
  damaged: ReadonlySet<SpaceId>,
  damagedCondition: number,
): RoadCondition[] {
  if (damaged.size === 0) {
    return [...stored];
  }
  const conditions = conditionsByEdge(stored);
  const slowed = map.roads
    .filter(({ from, to }) => damaged.has(from) || damaged.has(to))
    .map((edge) => {
      const condition = Math.min(withCondition(edge, conditions).road?.condition ?? 0, damagedCondition);
      return { from: edge.from, to: edge.to, condition };
    });
  return [...stored.filter(({ from, to }) => !damaged.has(from) && !damaged.has(to)), ...slowed];
}

/** The map's roads with a game's conditions applied. A condition for an edge without a road is ignored. */
export function currentEdges(map: WorldMap, changed: readonly RoadCondition[]): Edge[] {
  const conditions = conditionsByEdge(changed);
  return map.roads.map((edge) => withCondition(edge, conditions));
}

const conditionsByEdge = (changed: readonly RoadCondition[]): Map<string, number> =>
  new Map(changed.map((road) => [`${road.from} ${road.to}`, road.condition]));

function withCondition(edge: Edge, conditions: ReadonlyMap<string, number>): Edge {
  const condition = conditions.get(`${edge.from} ${edge.to}`);
  return edge.road === null || condition === undefined ? edge : { ...edge, road: { condition } };
}

/**
 * Game milliseconds for one hop, always at least 1. The base time is scaled by the rough-terrain percentage when the
 * space entered is rough, and by the road: from 100% at condition 0 (or no road) in a straight line down to
 * `road_time_percent` at condition 100.
 */
export function hopTimeMs(pace: Pace, entering: Ground, road: Road | null): number {
  const terrainPercent = entering === "rough" ? pace.rough_terrain_time_percent : 100;
  // The road percentage times 100, so the whole calculation stays in whole numbers until the one rounding.
  const roadBasisPoints = 10_000 - (100 - pace.road_time_percent) * (road?.condition ?? 0);
  // seconds * 1000 ms * (terrain / 100) * (road / 10000)
  return Math.max(1, Math.round((pace.seconds_per_hop * terrainPercent * roadBasisPoints) / 1000));
}

export interface Hop {
  to: SpaceId;
  durationMs: number;
}

interface Entry {
  total: number;
  /** The space's place in the map, which settles equal totals. */
  index: number;
  space: SpaceId;
}

const before = (a: Entry, b: Entry): boolean => a.total < b.total || (a.total === b.total && a.index < b.index);

/** A binary heap, smallest first. */
class Queue {
  private readonly entries: Entry[] = [];

  push(entry: Entry): void {
    let at = this.entries.length;
    this.entries.push(entry);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!before(entry, this.entries[parent] as Entry)) {
        break;
      }
      this.entries[at] = this.entries[parent] as Entry;
      at = parent;
    }
    this.entries[at] = entry;
  }

  pop(): Entry | undefined {
    const top = this.entries[0];
    const last = this.entries.pop();
    if (top === undefined || last === undefined || this.entries.length === 0) {
      return top;
    }
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= this.entries.length) {
        break;
      }
      if (child + 1 < this.entries.length && before(this.entries[child + 1] as Entry, this.entries[child] as Entry)) {
        child += 1;
      }
      if (!before(this.entries[child] as Entry, last)) {
        break;
      }
      this.entries[at] = this.entries[child] as Entry;
      at = child;
    }
    this.entries[at] = last;
    return top;
  }
}

/**
 * The search both path questions use: the least total time from `from` to each space, and the space before it on that
 * way. It visits spaces from the nearest outwards until `done` says to stop, or none are left.
 */
function search(
  pace: Pace,
  map: WorldMap,
  conditions: ReadonlyMap<string, number>,
  from: SpaceId,
  done: (nearest: Entry) => boolean,
): { best: Map<SpaceId, number>; previous: Map<SpaceId, SpaceId> } {
  const best = new Map<SpaceId, number>([[from, 0]]);
  const previous = new Map<SpaceId, SpaceId>();
  const queue = new Queue();
  queue.push({ total: 0, index: map.indexOf(from), space: from });
  for (let entry = queue.pop(); entry !== undefined && !done(entry); entry = queue.pop()) {
    const { total, space } = entry;
    if (total > (best.get(space) ?? Infinity)) {
      continue;
    }
    for (const { to, edge } of map.neighbours(space)) {
      if (!map.crossable(edge)) {
        continue;
      }
      const reached = total + hopTimeMs(pace, map.groundOf(to), withCondition(edge, conditions).road);
      if (reached < (best.get(to) ?? Infinity)) {
        best.set(to, reached);
        previous.set(to, space);
        queue.push({ total: reached, index: map.indexOf(to), space: to });
      }
    }
  }
  return { best, previous };
}

/**
 * Game milliseconds of the fastest way from `from` to each of `targets`, with roads as the map has them. A target that
 * is farther than `limitMs`, or that there is no way to, is left out.
 */
export function travelTimesMs(
  pace: Pace,
  map: WorldMap,
  from: SpaceId,
  targets: readonly SpaceId[],
  limitMs: number,
): Map<SpaceId, number> {
  const wanted = new Set(targets);
  const { best } = search(pace, map, new Map(), from, ({ total, space }) => {
    wanted.delete(space);
    return total > limitMs || wanted.size === 0;
  });
  return new Map(
    targets.flatMap((target): [SpaceId, number][] => {
      const total = best.get(target);
      return total === undefined || total > limitMs ? [] : [[target, total]];
    }),
  );
}

/**
 * The fastest path from one space to another under the road conditions, both ends included, and its first hop; null
 * when there is no hop to make. Equal times are settled by the order of the map's spaces, so the result never varies.
 */
export function fastestRoute(
  pace: Pace,
  map: WorldMap,
  changed: readonly RoadCondition[],
  from: SpaceId,
  destination: SpaceId,
): { path: SpaceId[]; first: Hop } | null {
  if (from === destination || !map.reachable(from, destination)) {
    return null;
  }
  const conditions = conditionsByEdge(changed);
  const time = (edge: Edge, into: SpaceId): number =>
    hopTimeMs(pace, map.groundOf(into), withCondition(edge, conditions).road);
  const { previous } = search(pace, map, conditions, from, (nearest) => nearest.space === destination);
  const path: SpaceId[] = [destination];
  for (let at = destination; at !== from; ) {
    at = previous.get(at) as SpaceId;
    path.unshift(at);
  }
  const to = path[1] as SpaceId;
  return { path, first: { to, durationMs: time(map.edgeBetween(from, to) as Edge, to) } };
}

/** Game milliseconds of the whole fastest way under the road conditions; 0 when there is no hop to make. */
export function routeTimeMs(
  pace: Pace,
  map: WorldMap,
  changed: readonly RoadCondition[],
  from: SpaceId,
  destination: SpaceId,
): number {
  const route = fastestRoute(pace, map, changed, from, destination);
  if (route === null) {
    return 0;
  }
  const conditions = conditionsByEdge(changed);
  return route.path.slice(1).reduce((total, into, index) => {
    const edge = map.edgeBetween(route.path[index] as SpaceId, into) as Edge;
    return total + hopTimeMs(pace, map.groundOf(into), withCondition(edge, conditions).road);
  }, 0);
}

/** The first hop of the fastest path and how long it takes, or null when there is no hop to make. */
export function nextHop(
  pace: Pace,
  map: WorldMap,
  changed: readonly RoadCondition[],
  from: SpaceId,
  destination: SpaceId,
): Hop | null {
  return fastestRoute(pace, map, changed, from, destination)?.first ?? null;
}
