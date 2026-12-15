/**
 * The map generator (design section 2, MH-05): a three-ring hex map for 4 to 12 players, fixed by the seed, the player
 * count and the `map_*` settings of the ruleset. `createGame` (`game.ts`) stores its result for each game.
 *
 * The map is a hexagon around the centre hex (0, 0), where the market is. The capital is every hex within its radius.
 * Holds sit on one hex ring, so all are equally far from the centre and about `map_hold_spacing_hexes` from their two
 * neighbours. The outer ring is what lies beyond the holds. Everything is plain data that survives JSON.
 *
 * Determinism: only integer arithmetic (and rounding of its quotients) and the seeded `Rng` are used, and random
 * numbers are drawn in a fixed order. Bump `MAP_GENERATOR_VERSION` when a change alters the map a seed gives.
 */
import { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";
import type { UnitKind } from "./units.ts";

export const MAP_GENERATOR_VERSION = 1;

/** A hex in axial coordinates. */
export interface Hex {
  q: number;
  r: number;
}
export const MIN_MAP_PLAYERS = 4;
export const MAX_MAP_PLAYERS = 12;

/** Forest and Hills are rough; Mountains and River are impassable. The two of a kind differ only in look. */
export type MapTerrain = "open" | "forest" | "hills" | "mountains" | "river";

/** Whether units can enter a hex of this terrain without a road. */
export function isPassable(terrain: MapTerrain): boolean {
  return terrain !== "mountains" && terrain !== "river";
}

export function isRough(terrain: MapTerrain): boolean {
  return terrain === "forest" || terrain === "hills";
}

/** A road between two neighbouring spaces; it makes both passable whatever their terrain. */
export interface MapRoad {
  from: string;
  to: string;
  /** A whole percentage; generated roads are undamaged (100). */
  condition: number;
}

export interface Domain {
  seat: number;
  hold: string;
  towns: string[];
  units: { kind: UnitKind; space: string }[];
}

export interface GameMap {
  generatorVersion: number;
  players: number;
  /** Hex steps from the centre to the map edge. */
  radius: number;
  market: string;
  /** The King's land, a safe zone: nothing hostile spawns there and its roads are never damaged. */
  capital: string[];
  /** Every space, in a fixed order. Spaces are joined exactly when their hexes share a side (`neighbourIds`). */
  spaces: string[];
  terrain: Record<string, MapTerrain>;
  roads: MapRoad[];
  /** One per seat, in seat order, going round the middle ring. */
  domains: Domain[];
}

const DIRECTIONS: readonly (readonly [number, number])[] = [
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
  [1, 0],
  [0, 1],
];

export function spaceId(hex: Hex): string {
  return `${String(hex.q)},${String(hex.r)}`;
}

export function parseSpaceId(id: string): Hex {
  const match = /^(-?\d+),(-?\d+)$/.exec(id);
  if (match === null) {
    throw new RangeError(`"${id}" is not a space id`);
  }
  return { q: Number(match[1]), r: Number(match[2]) };
}

/** The number of hex steps between two hexes. */
export function hexDistance(a: Hex, b: Hex): number {
  const q = a.q - b.q;
  const r = a.r - b.r;
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

const CENTRE: Hex = { q: 0, r: 0 };

function neighbours(hex: Hex): Hex[] {
  return DIRECTIONS.map(([q, r]) => ({ q: hex.q + q, r: hex.r + r }));
}

/** The ids of the spaces of a map that share a side with `id`. */
export function neighbourIds(map: GameMap, id: string): string[] {
  return neighbours(parseSpaceId(id))
    .filter((hex) => hexDistance(CENTRE, hex) <= map.radius)
    .map(spaceId);
}

/** The hexes exactly `radius` steps from the centre, going round in order; 6 * radius of them. */
function ring(radius: number): Hex[] {
  const hexes: Hex[] = [];
  let at: Hex = { q: radius, r: 0 };
  for (const [q, r] of DIRECTIONS) {
    for (let step = 0; step < radius; step += 1) {
      hexes.push(at);
      at = { q: at.q + q, r: at.r + r };
    }
  }
  return hexes;
}

interface HoldRing {
  radius: number;
  /** Positions on the ring at which seat 0 can start, all giving the same spacing. */
  offsets: number[];
}

/** Where on a ring of `radius` seat `seat` of `players` sits when seat 0 is at `offset`. */
function ringPosition(radius: number, players: number, offset: number, seat: number): number {
  return (offset + Math.round((seat * 6 * radius) / players)) % (6 * radius);
}

/**
 * The hex ring whose evenly spread holds come closest to `spacing` steps between neighbours: the smallest worst miss,
 * then the smallest average miss, then the smallest ring.
 */
function holdRing(players: number, spacing: number): HoldRing {
  let best: (HoldRing & { worst: number; total: number }) | null = null;
  // At twice the radius whose ring is `players * spacing` long, holds are far past the wanted spacing.
  const largest = Math.ceil((players * spacing) / 3) + 1;
  for (let radius = 1; radius <= largest; radius += 1) {
    const hexes = ring(radius);
    for (let offset = 0; offset < radius; offset += 1) {
      const holds = Array.from(
        { length: players },
        (_, seat) => hexes[ringPosition(radius, players, offset, seat)] as Hex,
      );
      const misses = holds.map((hold, seat) =>
        Math.abs(hexDistance(hold, holds[(seat + 1) % players] as Hex) - spacing),
      );
      const worst = Math.max(...misses);
      const total = misses.reduce((sum, miss) => sum + miss, 0);
      if (best === null || worst < best.worst || (worst === best.worst && total < best.total)) {
        best = { radius, offsets: [offset], worst, total };
      } else if (worst === best.worst && total === best.total && radius === best.radius) {
        best.offsets.push(offset);
      }
    }
  }
  return best as HoldRing;
}

/** Terrain odds, in percent, `distance` steps from the centre: none in the capital, then straight lines up. */
function oddsAt(distance: number, capital: number, holds: number, edge: number, atHolds: number, atEdge: number): number {
  if (distance <= capital) {
    return 0;
  }
  if (distance <= holds) {
    return Math.floor((atHolds * (distance - capital)) / (holds - capital));
  }
  return atHolds + Math.floor(((atEdge - atHolds) * (distance - holds)) / (edge - holds));
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.nextInt(items.length)] as T;
}

/** One of the shortest hex paths from `from` to `to`, both ends included. */
function path(rng: Rng, from: Hex, to: Hex): Hex[] {
  const hexes = [from];
  for (let at = from; hexDistance(at, to) > 0; ) {
    const remaining = hexDistance(at, to);
    at = pick(
      rng,
      neighbours(at).filter((next) => hexDistance(next, to) < remaining),
    );
    hexes.push(at);
  }
  return hexes;
}

/**
 * The map of `players` (4 to 12) for a seed (unsigned 32-bit). Throws a RangeError for a bad player count or seed, and
 * for settings under which the holds or towns do not fit.
 */
export function generateMap(seed: number, players: number, config: Ruleset): GameMap {
  if (!Number.isInteger(players) || players < MIN_MAP_PLAYERS || players > MAX_MAP_PLAYERS) {
    throw new RangeError(
      `players must be a whole number from ${String(MIN_MAP_PLAYERS)} to ${String(MAX_MAP_PLAYERS)}`,
    );
  }
  const rng = new Rng(seed);
  const capitalRadius =
    config.map_capital_radius_base_hexes + Math.floor(players / config.map_capital_radius_players_per_hex);
  const outerWidth = config.map_outer_width_base_hexes + Math.floor(players / config.map_outer_width_players_per_hex);
  const holds = holdRing(players, config.map_hold_spacing_hexes);
  if (holds.radius <= capitalRadius + config.map_town_distance_hexes) {
    throw new RangeError("the holds are too close to the capital: raise the spacing or shrink the capital");
  }
  const radius = holds.radius + outerWidth;

  // Turning the whole ring by a sixth is a shift of `holds.radius` positions, which changes no distance.
  const offset = pick(rng, holds.offsets) + rng.nextInt(6) * holds.radius;
  const holdRingHexes = ring(holds.radius);
  const holdPositions = Array.from({ length: players }, (_, seat) =>
    ringPosition(holds.radius, players, offset, seat),
  );
  const holdHexes = holdPositions.map((position) => holdRingHexes[position] as Hex);

  const hexes: Hex[] = [];
  for (let q = -radius; q <= radius; q += 1) {
    for (let r = Math.max(-radius, -radius - q); r <= Math.min(radius, radius - q); r += 1) {
      hexes.push({ q, r });
    }
  }
  const terrain: Record<string, MapTerrain> = {};
  for (const hex of hexes) {
    const distance = hexDistance(CENTRE, hex);
    const odds = (atHolds: number, atEdge: number): number =>
      oddsAt(distance, capitalRadius, holds.radius, radius, atHolds, atEdge);
    const impassable = odds(config.map_impassable_percent_at_holds, config.map_impassable_percent_at_edge);
    const rough = odds(config.map_rough_percent_at_holds, config.map_rough_percent_at_edge);
    const roll = rng.nextInt(100);
    let kind: MapTerrain = "open";
    if (roll < impassable) {
      kind = pick(rng, ["mountains", "river"] as const);
    } else if (roll < impassable + rough) {
      kind = pick(rng, ["forest", "hills"] as const);
    }
    terrain[spaceId(hex)] = kind;
  }

  const roads = new Map<string, MapRoad>();
  const addRoad = (route: readonly Hex[]): void => {
    for (let at = 1; at < route.length; at += 1) {
      const from = spaceId(route[at - 1] as Hex);
      const to = spaceId(route[at] as Hex);
      if (!roads.has(`${to} ${from}`)) {
        roads.set(`${from} ${to}`, { from, to, condition: 100 });
      }
    }
  };
  const edgeRingHexes = ring(radius);
  const domains: Domain[] = holdHexes.map((hold, seat) => {
    const candidates = hexes.filter(
      (hex) =>
        hexDistance(hold, hex) === config.map_town_distance_hexes &&
        hexDistance(CENTRE, hex) > capitalRadius &&
        holdHexes.every((other, index) => index === seat || hexDistance(other, hex) > config.map_town_distance_hexes),
    );
    const towns: Hex[] = [];
    while (towns.length < config.map_towns_per_domain) {
      const free = candidates.filter((hex) => towns.every((town) => hexDistance(town, hex) > 1));
      if (free.length === 0) {
        throw new RangeError("there is no room for every town: raise the spacing or lower the town count");
      }
      towns.push(pick(rng, free));
    }

    // The edge road heads straight out: the same way round the edge ring as the hold is round its own.
    const edgePosition = Math.round(((holdPositions[seat] as number) * radius) / holds.radius) % (6 * radius);
    const routes = [
      path(rng, hold, CENTRE),
      path(rng, hold, edgeRingHexes[edgePosition] as Hex),
      ...towns.map((town) => path(rng, hold, town)),
    ];
    routes.forEach(addRoad);

    // Starting units stand next to the hold, each on a road, so none is ever walled in.
    const beside = [...new Set(routes.map((route) => spaceId(route[1] as Hex)))];
    const kinds: UnitKind[] = [
      ...Array<UnitKind>(config.map_starting_scouts).fill("scout"),
      ...Array<UnitKind>(config.map_starting_soldiers).fill("soldier"),
      ...Array<UnitKind>(config.map_starting_builders).fill("builder"),
    ];
    const units = kinds.map((kind, index) => ({ kind, space: beside[index % beside.length] as string }));

    const domain = { seat, hold: spaceId(hold), towns: towns.map(spaceId), units };
    for (const space of [domain.hold, ...domain.towns, ...units.map((unit) => unit.space)]) {
      terrain[space] = "open";
    }
    return domain;
  });

  return {
    generatorVersion: MAP_GENERATOR_VERSION,
    players,
    radius,
    market: spaceId(CENTRE),
    capital: hexes.filter((hex) => hexDistance(CENTRE, hex) <= capitalRadius).map(spaceId),
    spaces: hexes.map(spaceId),
    terrain,
    roads: [...roads.values()],
    domains,
  };
}
