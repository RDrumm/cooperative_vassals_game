/**
 * A game's map as the rules use it (#334): the generated map stored once in `game_maps`, indexed for movement, vision
 * and intel. Two spaces are neighbours exactly when their hexes share a side. `loadMap` keeps the maps it has read
 * (#341): the stored map is write-once, so a cached one never goes stale.
 */
import { createHash } from "node:crypto";
import type pg from "pg";
import type { DepositKind } from "./deposits.ts";
import { DIRECTIONS, canCross, groundUnder, hexDistance, isPassable, parseSpaceId, spaceId } from "./mapgen.ts";
import type { GameMap, Hex, MapTerrain } from "./mapgen.ts";

export type SpaceId = string;
export type Terrain = MapTerrain;
/** How slow a space is to enter or scout: every terrain but `open` counts as rough. */
export type Ground = "open" | "rough";

/** A road on an edge. `condition` is a whole percentage: 100 is undamaged, 0 gives no speed-up at all. Raid damage lowers it to the ruleset's `damaged_road_condition`. */
export interface Road {
  condition: number;
}

export interface Edge {
  from: SpaceId;
  to: SpaceId;
  road: Road | null;
}

export interface Neighbour {
  to: SpaceId;
  edge: Edge;
}

/**
 * What is stored. A generated map's ids are its hex coordinates. `hexes` gives the coordinates of a hand-made map
 * with other ids, which only tests make (`createGame`'s `map` option).
 */
export type StoredMap = GameMap & { hexes?: Record<SpaceId, Hex> };

/** Where the market, the capital, the holds and the towns are. */
export interface MapPlaces {
  market: SpaceId;
  capital: SpaceId[];
  holds: { seat: number; space: SpaceId }[];
  /** `seat` owns the town, null while unclaimed; only `reservedFor` may claim it (designer, 2026-12-20). */
  towns: { seat: number | null; space: SpaceId; reservedFor: number }[];
  /** Where the roads built to the map edge end (#402). */
  roadExits: GameMap["roadExits"];
}

export class WorldMap {
  /** Every space, in the map's order, which settles ties and orders lists. */
  readonly spaces: readonly SpaceId[];
  readonly terrain: Readonly<Record<SpaceId, Terrain>>;
  /**
   * A tag for `spaces`, `terrain` and `deposits`, which never change after creation: clients keep them and send the tag
   * back (`GET /games/:id/view?map=<version>`) so the server leaves them out. Same three, same tag.
   */
  readonly version: string;
  /** The kind of deposit on each space that has one (#395). */
  readonly deposits: Readonly<Record<SpaceId, DepositKind>>;
  /** The edges with a road, each in the order the map lists it, which `road_conditions` rows follow. */
  readonly roads: readonly Edge[];
  private readonly holds: readonly SpaceId[];
  /** The market, the capital and every seat's hold and towns, which every seated player sees (design.md, 2026-12-16). */
  readonly places: MapPlaces;
  private readonly order: ReadonlyMap<SpaceId, number>;
  private readonly hexOf: (space: SpaceId) => Hex;
  /** The space on each hex, by the hex's id. */
  private readonly at: ReadonlyMap<string, SpaceId>;
  private readonly roadsByEnds: Map<string, Edge>;
  /** Each space's neighbours, worked out when first asked for: map generation only visits part of a map. */
  private readonly adjacent = new Map<SpaceId, readonly Neighbour[]>();
  private readonly roaded: ReadonlySet<SpaceId>;
  private components: Map<SpaceId, number> | null = null;

  constructor(stored: StoredMap) {
    this.spaces = stored.spaces;
    this.terrain = Object.fromEntries(stored.spaces.map((space) => [space, stored.terrain[space] as Terrain]));
    this.deposits = stored.deposits;
    this.version = createHash("sha256")
      .update(
        JSON.stringify([
          this.spaces,
          this.spaces.map((space) => this.terrain[space]),
          this.spaces.map((space) => this.deposits[space] ?? null),
        ]),
      )
      .digest("hex")
      .slice(0, 16);
    this.holds = stored.domains.map((domain) => domain.hold);
    this.places = {
      market: stored.market,
      capital: [...stored.capital],
      holds: stored.domains.map((domain) => ({ seat: domain.seat, space: domain.hold })),
      towns: stored.domains.flatMap(({ seat, towns, outerTowns }) => [
        ...towns.map((space) => ({ seat, space, reservedFor: seat })),
        ...outerTowns.map((space) => ({ seat: null, space, reservedFor: seat })),
      ]),
      // A game stored before generator version 8 has no list, whatever the type says, and the client requires one.
      // Remove when: no game made before map generator version 8 is left (#402).
      roadExits: "roadExits" in stored ? stored.roadExits : [],
    };
    this.order = new Map(stored.spaces.map((space, index) => [space, index]));
    this.roads = stored.roads.map(({ from, to, condition }) => ({ from, to, road: { condition } }));
    this.roaded = new Set(this.roads.flatMap((edge) => [edge.from, edge.to]));

    this.hexOf = (space): Hex => stored.hexes?.[space] ?? parseSpaceId(space);
    this.at = new Map(stored.spaces.map((space) => [spaceId(this.hexOf(space)), space]));
    this.roadsByEnds = new Map();
    for (const edge of this.roads) {
      this.roadsByEnds.set(`${edge.from} ${edge.to}`, edge);
      this.roadsByEnds.set(`${edge.to} ${edge.from}`, edge);
    }
  }

  /** Steps between two spaces in a straight line, whatever lies between: what the building range counts. */
  distance(a: SpaceId, b: SpaceId): number {
    return hexDistance(this.hexOf(a), this.hexOf(b));
  }

  has(space: string): boolean {
    return this.order.has(space);
  }

  /** Whether `space` is an outer town reserved for `seat`, claimed or not (#505). */
  isOuterTownOf(space: string, seat: number): boolean {
    return this.places.towns.some((town) => town.space === space && town.reservedFor === seat && town.seat === null);
  }

  indexOf(space: SpaceId): number {
    const index = this.order.get(space);
    if (index === undefined) {
      throw new RangeError(`The map has no space "${space}"`);
    }
    return index;
  }

  holdForSeat(seat: number): SpaceId {
    const hold = this.holds[seat];
    if (hold === undefined) {
      throw new RangeError(`The map has no seat ${String(seat)}`);
    }
    return hold;
  }

  neighbours(space: SpaceId): readonly Neighbour[] {
    const known = this.adjacent.get(space);
    if (known !== undefined) {
      return known;
    }
    if (!this.order.has(space)) {
      return [];
    }
    const hex = this.hexOf(space);
    const found: Neighbour[] = [];
    for (const [q, r] of DIRECTIONS) {
      const to = this.at.get(spaceId({ q: hex.q + q, r: hex.r + r }));
      if (to !== undefined) {
        const [first, second] = this.indexOf(space) < this.indexOf(to) ? [space, to] : [to, space];
        found.push({ to, edge: this.roadsByEnds.get(`${space} ${to}`) ?? { from: first, to: second, road: null } });
      }
    }
    this.adjacent.set(space, found);
    return found;
  }

  /** The edge between two adjacent spaces, in either direction, or undefined if they are not adjacent. */
  edgeBetween(a: SpaceId, b: SpaceId): Edge | undefined {
    return this.neighbours(a).find((neighbour) => neighbour.to === b)?.edge;
  }

  /**
   * Whether a unit or bearer may cross an edge, either way: along a road, or between two passable spaces. So a step
   * into or out of Mountains, River or Lake always needs a road (designer, 2026-12-15).
   */
  crossable(edge: Edge): boolean {
    return canCross(edge.road !== null, this.terrain[edge.from] as Terrain, this.terrain[edge.to] as Terrain);
  }

  /** Whether any road ends in the space: what a raid can damage. */
  hasRoad(space: SpaceId): boolean {
    return this.roaded.has(space);
  }

  /** Whether a unit may be put in a space: passable ground, or Mountains, River or Lake with a road. */
  canStand(space: SpaceId): boolean {
    return this.passable(space) || this.roaded.has(space);
  }

  private passable(space: SpaceId): boolean {
    return isPassable(this.terrain[space] as Terrain);
  }

  /** Whether there is any way between two spaces. Road damage never changes the answer. */
  reachable(from: SpaceId, to: SpaceId): boolean {
    this.components ??= this.label();
    return this.components.get(from) === this.components.get(to);
  }

  private label(): Map<SpaceId, number> {
    const labels = new Map<SpaceId, number>();
    for (const [index, start] of this.spaces.entries()) {
      if (labels.has(start)) {
        continue;
      }
      labels.set(start, index);
      const queue = [start];
      for (let head = 0; head < queue.length; head += 1) {
        for (const { to, edge } of this.neighbours(queue[head] as SpaceId)) {
          if (!labels.has(to) && this.crossable(edge)) {
            labels.set(to, index);
            queue.push(to);
          }
        }
      }
    }
    return labels;
  }

  /** How slow a space is to enter; an impassable one is entered only along a road, as rough ground. */
  groundOf(space: SpaceId): Ground {
    return groundUnder(this.terrain[space] as Terrain);
  }

  /**
   * How slowly a space is scouted, or null when it cannot be: Mountains, River or Lake without a road. With one, they are
   * scouted like rough ground (designer, 2026-12-15).
   */
  scoutGround(space: SpaceId): Ground | null {
    return this.canStand(space) ? this.groundOf(space) : null;
  }

  /** The number of hops from `start` to each space within `radius` hops of it, whatever the terrain. */
  hopsWithin(start: SpaceId, radius: number): Map<SpaceId, number> {
    const distance = new Map<SpaceId, number>([[start, 0]]);
    const queue: SpaceId[] = [start];
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head] as SpaceId;
      const next = (distance.get(current) ?? 0) + 1;
      if (next > radius) {
        continue;
      }
      for (const { to } of this.neighbours(current)) {
        if (!distance.has(to)) {
          distance.set(to, next);
          queue.push(to);
        }
      }
    }
    return distance;
  }
}

/** Stores a new game's map; call inside the creation transaction. */
export async function saveMap(client: pg.PoolClient, gameId: string, map: StoredMap): Promise<void> {
  await client.query("INSERT INTO game_maps (game_id, map, generator_version) VALUES ($1, $2, $3)", [
    gameId,
    JSON.stringify(map),
    map.generatorVersion,
  ]);
}

/** Maps already read, by game id. The stored map is write-once (an UPDATE trigger enforces it), so none goes stale. */
export const MAP_CACHE_LIMIT = 64;
const mapCache = new Map<string, WorldMap>();

/** Forgets every cached map; a test that deletes a game's row and reuses its id calls this. */
export function clearMapCache(): void {
  mapCache.clear();
}

/** Reads a game's map, from the cache when it was read before. Every game has one, so a missing row is an error. */
export async function loadMap(db: pg.Pool | pg.PoolClient, gameId: string): Promise<WorldMap> {
  const cached = mapCache.get(gameId);
  if (cached !== undefined) {
    // Re-insert, so the least recently used map is always the first key.
    mapCache.delete(gameId);
    mapCache.set(gameId, cached);
    return cached;
  }
  const result = await db.query<{ map: StoredMap }>("SELECT map FROM game_maps WHERE game_id = $1", [gameId]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`Game ${gameId} has no map`);
  }
  const map = new WorldMap(row.map);
  mapCache.set(gameId, map);
  if (mapCache.size > MAP_CACHE_LIMIT) {
    mapCache.delete(mapCache.keys().next().value as string);
  }
  return map;
}
