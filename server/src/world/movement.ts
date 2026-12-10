/**
 * How long units and bearers take (design 2026-11-29, 2026-12-10): pure functions of the traveller's pace, the terrain
 * of the space being entered and the road on the edge. Its shortest path is the one with the least total travel time,
 * however many hops.
 */
import { EDGES, SPACES, TERRAIN, cheapestPath } from "./map.ts";
import type { Edge, Road, SpaceId, Terrain } from "./map.ts";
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

/** A road condition a game has changed; the spaces are in the order the map lists the edge. */
export interface RoadCondition {
  from: SpaceId;
  to: SpaceId;
  condition: number;
}

/** The map's edges with a game's road conditions applied. A condition for an edge without a road is ignored. */
export function currentEdges(changed: readonly RoadCondition[]): Edge[] {
  return EDGES.map((edge) => {
    const override = changed.find((road) => road.from === edge.from && road.to === edge.to);
    return edge.road === null || override === undefined ? edge : { ...edge, road: { condition: override.condition } };
  });
}

/**
 * Game milliseconds for one hop, always at least 1. The base time is scaled by the rough-terrain percentage when the
 * space entered is rough, and by the road: from 100% at condition 0 (or no road) in a straight line down to
 * `road_time_percent` at condition 100.
 */
export function hopTimeMs(pace: Pace, entering: Terrain, road: Road | null): number {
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

/** The fastest path over `edges`, both ends included, and its first hop; null when there is no hop to make. */
export function fastestRoute(
  pace: Pace,
  edges: readonly Edge[],
  from: SpaceId,
  destination: SpaceId,
): { path: SpaceId[]; first: Hop } | null {
  const time = (edge: Edge, into: SpaceId): number => hopTimeMs(pace, TERRAIN[into], edge.road);
  const path = cheapestPath({ spaces: SPACES, edges }, from, destination, time);
  const to = path?.[1];
  if (path === null || to === undefined) {
    return null;
  }
  const edge = edges.find(
    (candidate) => (candidate.from === from && candidate.to === to) || (candidate.to === from && candidate.from === to),
  ) as Edge;
  return { path, first: { to, durationMs: time(edge, to) } };
}

/** The first hop of the fastest path over `edges` and how long it takes, or null when there is no hop to make. */
export function nextHop(pace: Pace, edges: readonly Edge[], from: SpaceId, destination: SpaceId): Hop | null {
  return fastestRoute(pace, edges, from, destination)?.first ?? null;
}
