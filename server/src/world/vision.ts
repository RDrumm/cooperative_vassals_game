/** What a seat can see: the one vision rule, used by the view and by the delivery rule (`sightings.ts`). */
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";

export interface VisionSources {
  map: WorldMap;
  config: Pick<Ruleset, "vision_radius_hops" | "unit_vision_radius_hops">;
  units: readonly { seat: number; space: SpaceId }[];
}

/**
 * The seat's one combined vision (decision Q6 in #196): the spaces near its hold and near each of its own units.
 * Bearers, enemies and other seats' units add none.
 */
export function visionOf(sources: VisionSources, seat: number): Set<SpaceId> {
  const visible = new Set<SpaceId>();
  const see = (from: SpaceId, radius: number): void => {
    for (const space of sources.map.hopsWithin(from, radius).keys()) {
      visible.add(space);
    }
  };
  see(sources.map.holdForSeat(seat), sources.config.vision_radius_hops);
  for (const unit of sources.units) {
    if (unit.seat === seat) {
      see(unit.space, sources.config.unit_vision_radius_hops);
    }
  }
  return visible;
}
