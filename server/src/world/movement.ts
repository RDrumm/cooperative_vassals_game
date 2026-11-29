/**
 * How long units take (design 2026-11-29): pure functions of the ruleset, the terrain of the space being entered and
 * the road on the edge. A unit's shortest path is the one with the least total travel time, however many hops.
 */
import { EDGES, SPACES, TERRAIN, cheapestPath } from "./map.ts";
import type { Edge, Road, SpaceId, Terrain } from "./map.ts";
import type { Ruleset } from "./ruleset.ts";

export type MovementConfig = Pick<Ruleset, "unit_seconds_per_hop" | "rough_terrain_time_percent" | "road_time_percent">;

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
export function hopTimeMs(config: MovementConfig, entering: Terrain, road: Road | null): number {
  const terrainPercent = entering === "rough" ? config.rough_terrain_time_percent : 100;
  // The road percentage times 100, so the whole calculation stays in whole numbers until the one rounding.
  const roadBasisPoints = 10_000 - (100 - config.road_time_percent) * (road?.condition ?? 0);
  // seconds * 1000 ms * (terrain / 100) * (road / 10000)
  return Math.max(1, Math.round((config.unit_seconds_per_hop * terrainPercent * roadBasisPoints) / 1000));
}

/** The first hop of the fastest path over `edges` and how long it takes, or null when there is no hop to make. */
export function nextHop(
  config: MovementConfig,
  edges: readonly Edge[],
  from: SpaceId,
  destination: SpaceId,
): { to: SpaceId; durationMs: number } | null {
  const time = (edge: Edge, into: SpaceId): number => hopTimeMs(config, TERRAIN[into], edge.road);
  const to = cheapestPath({ spaces: SPACES, edges }, from, destination, time)?.[1];
  if (to === undefined) {
    return null;
  }
  const edge = edges.find(
    (candidate) => (candidate.from === from && candidate.to === to) || (candidate.to === from && candidate.from === to),
  ) as Edge;
  return { to, durationMs: time(edge, to) };
}
