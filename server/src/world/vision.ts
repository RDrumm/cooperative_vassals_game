/** What a seat can see: the one vision rule, used by the view and by the delivery rule (`sightings.ts`). */
import type pg from "pg";
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";

export interface VisionSources {
  map: WorldMap;
  config: Pick<Ruleset, "vision_radius_hops" | "unit_vision_radius_hops">;
  units: readonly { seat: number; space: SpaceId }[];
  /** The owned towns: an unclaimed outer town gives nobody vision. */
  townOwners: readonly { seat: number; space: SpaceId }[];
  /** Sites and buildings; only a finished one gives vision. */
  buildings: readonly { seat: number; space: SpaceId; built: boolean }[];
}

/**
 * The seat's one combined vision (decision Q6 in #196): the spaces near its hold and near each of its own units, and the
 * space of each of its own towns and finished buildings (#587; a fishery's is the water it stands on, not its bank).
 * Bearers, enemies, build sites and other seats' things add none.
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
  for (const town of sources.townOwners) {
    if (town.seat === seat) {
      visible.add(town.space);
    }
  }
  for (const building of sources.buildings) {
    if (building.seat === seat && building.built) {
      visible.add(building.space);
    }
  }
  return visible;
}

/** The stored things that give vision, as `visionOf` takes them, for one seat or for all. */
export async function loadVisionSources(
  client: pg.PoolClient,
  gameId: string,
  config: VisionSources["config"],
  map: WorldMap,
  seat: number | null = null,
): Promise<VisionSources> {
  const rows = async <T extends pg.QueryResultRow>(columns: string, table: string): Promise<T[]> => {
    const found = await client.query<T>(
      `SELECT ${columns} FROM ${table} WHERE game_id = $1 AND ($2::integer IS NULL OR seat = $2)`,
      [gameId, seat],
    );
    return found.rows;
  };
  return {
    map,
    config,
    units: await rows<VisionSources["units"][number]>("seat, space", "units"),
    townOwners: await rows<VisionSources["townOwners"][number]>("seat, space", "towns"),
    buildings: await rows<VisionSources["buildings"][number]>("seat, space, built", "buildings"),
  };
}
