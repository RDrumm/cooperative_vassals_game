/**
 * The map generator (design section 2, MH-05): a three-ring hex map for 4 or 8 players, fixed by the seed, the player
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
import { PLAYER_COUNTS_TEXT, isPlayerCount } from "./ruleset.ts";
import type { Ruleset } from "./ruleset.ts";
import type { UnitKind } from "./units.ts";

export const MAP_GENERATOR_VERSION = 4;

/** How many places are tried for each feature; more brings the rings closer to their percentages and spreads features. */
const PLACE_TRIES = 12;

/** A hex in axial coordinates. */
export interface Hex {
  q: number;
  r: number;
}

/**
 * Forest and Hills are rough; Mountains, River and Lake are impassable. The kinds of a group share their rules. Lake is
 * its own kind so that it can get rules of its own later (designer, 2026-12-18).
 */
export type MapTerrain = "open" | "forest" | "hills" | "mountains" | "river" | "lake";

/** Whether units can enter a hex of this terrain without a road. */
export function isPassable(terrain: MapTerrain): boolean {
  return terrain !== "mountains" && terrain !== "river" && terrain !== "lake";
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

/** What the terrain features are painted on: the map's size, the holds' ring and the capital, which stays open. */
interface Ground {
  hexes: readonly Hex[];
  radius: number;
  capital: number;
  holds: number;
}

function onGround(ground: Ground, hex: Hex): boolean {
  const distance = hexDistance(CENTRE, hex);
  return distance > ground.capital && distance <= ground.radius;
}

/** Hexes in the middle ring (from the capital to the holds, their own ring included) and in the outer ring. */
interface RingCount {
  middle: number;
  outer: number;
}

function countRings(ground: Ground, hexes: readonly Hex[]): RingCount {
  const middle = hexes.filter((hex) => hexDistance(CENTRE, hex) <= ground.holds).length;
  return { middle, outer: hexes.length - middle };
}

/** A size within a quarter of `size`, either way. */
function around(rng: Rng, size: number): number {
  const spread = Math.floor(size / 4);
  return size - spread + rng.nextInt(2 * spread + 1);
}

/** A clump of up to `size` joined free hexes grown from `start`, favouring hexes with more neighbours already in it. */
function clump(rng: Rng, isFree: (hex: Hex) => boolean, start: Hex, size: number): Hex[] {
  const members = new Map([[spaceId(start), start]]);
  const touching = new Map<string, { hex: Hex; weight: number }>();
  let added = start;
  while (members.size < size) {
    for (const next of neighbours(added)) {
      const id = spaceId(next);
      if (!members.has(id) && isFree(next)) {
        const count = neighbours(next).filter((each) => members.has(spaceId(each))).length;
        touching.set(id, { hex: next, weight: count * count });
      }
    }
    const total = [...touching.values()].reduce((sum, each) => sum + each.weight, 0);
    if (total === 0) {
      break;
    }
    let left = rng.nextInt(total);
    const [id, chosen] = [...touching].find(([, each]) => (left -= each.weight) < 0) as [string, { hex: Hex }];
    touching.delete(id);
    members.set(id, chosen.hex);
    added = chosen.hex;
  }
  return [...members.values()];
}

function turned(direction: number, by: number): number {
  return (direction + by + 6) % 6;
}

function stepFrom(hex: Hex, direction: number): Hex {
  const [q, r] = DIRECTIONS[direction] as readonly [number, number];
  return { q: hex.q + q, r: hex.r + r };
}

/**
 * A winding line of up to `length` hexes. Each step goes in `heading` or a sixth of a turn to either side, so the line
 * never doubles back. It ends early at the map edge or the capital.
 */
function line(rng: Rng, ground: Ground, start: Hex, heading: number, length: number): { hex: Hex; heading: number }[] {
  const steps = [{ hex: start, heading }];
  for (let at = start; steps.length < length; ) {
    const direction = turned(heading, pick(rng, [-1, 0, 0, 1]));
    at = stepFrom(at, direction);
    if (!onGround(ground, at)) {
      break;
    }
    steps.push({ hex: at, heading: direction });
  }
  return steps;
}

/**
 * The terrain. Rivers are drawn first, by number and length. Then lakes, mountain ranges with hills beside them, hill
 * groups of their own and forests each fill ground that is still free, until the terrain covers its percentage of the
 * middle and of the outer ring. `cleared` (holds, towns, starting units) and all of the capital stay open. Water may
 * pile up, and no seat is owed an even share (designer, 2026-12-18).
 */
function paintTerrain(
  rng: Rng,
  ground: Ground,
  cleared: ReadonlySet<string>,
  players: number,
  config: Ruleset,
): Record<string, MapTerrain> {
  const { hexes, radius } = ground;
  const terrain: Record<string, MapTerrain> = {};
  for (const hex of hexes) {
    terrain[spaceId(hex)] = "open";
  }
  const isFree = (hex: Hex): boolean =>
    onGround(ground, hex) && terrain[spaceId(hex)] === "open" && !cleared.has(spaceId(hex));
  const paint = (hex: Hex, kind: MapTerrain): void => {
    if (isFree(hex)) {
      terrain[spaceId(hex)] = kind;
    }
  };

  // Rivers come in from the map edge, spread round it, at a slant towards the middle. They may run in as far as the
  // capital's edge. One that reaches an earlier river flows into it and ends there, so that two never run side by side
  // as one wide river (designer, 2026-12-19).
  const edge = ring(radius);
  const earlier = new Set<string>();
  const first = rng.nextInt(edge.length);
  for (let count = 0; count < config.map_river_count; count += 1) {
    const share = Math.floor(edge.length / config.map_river_count);
    const source = edge[(first + count * share + rng.nextInt(Math.floor(share / 2) + 1)) % edge.length] as Hex;
    const inward = [0, 1, 2, 3, 4, 5].filter((direction) => hexDistance(CENTRE, stepFrom(source, direction)) < radius);
    const course = line(rng, ground, source, pick(rng, inward), around(rng, config.map_river_length));
    let width = 1 + rng.nextInt(config.map_river_width);
    let joined = false;
    const own: Hex[] = [];
    for (const { hex, heading } of course) {
      if (rng.nextInt(4) === 0) {
        width = Math.min(config.map_river_width, Math.max(1, width + pick(rng, [-1, 1])));
      }
      // Widths are drawn to the end of the course, so where rivers meet changes nothing else on the map.
      if (joined) {
        continue;
      }
      const across = [hex];
      if (width > 1) {
        across.push(stepFrom(hex, turned(heading, 2)));
      }
      if (width > 2) {
        across.push(stepFrom(hex, turned(heading, -2)));
      }
      const meeting = across.find(
        (each) => onGround(ground, each) && [each, ...neighbours(each)].some((next) => earlier.has(spaceId(next))),
      );
      joined = meeting !== undefined;
      own.push(...(meeting === undefined ? across : [hex, meeting]));
    }
    for (const hex of own.filter((each) => onGround(ground, each))) {
      paint(hex, "river");
      earlier.add(spaceId(hex));
    }
  }

  const land = countRings(ground, hexes.filter((hex) => onGround(ground, hex)));
  /** The hexes a terrain is to cover: its percentages, moved up or down together by this map's luck. */
  const target = (middlePercent: number, outerPercent: number): RingCount => {
    const luck = 100 - config.map_variety_percent + rng.nextInt(2 * config.map_variety_percent + 1);
    return {
      middle: Math.round((land.middle * middlePercent * luck) / 10_000),
      outer: Math.round((land.outer * outerPercent * luck) / 10_000),
    };
  };

  const starts: Hex[] = [];
  /**
   * Paints `count` features that together cover `left`. For each, a few are tried out in different places. Of those
   * that come closest to what each ring still needs, the one farthest from the earlier features is kept. So features
   * keep their natural shape and may lie across both rings, and they spread out.
   */
  const place = (kind: MapTerrain, left: RingCount, count: number, grow: (start: Hex, size: number) => Hex[]): void => {
    const wanted = { ...left };
    for (let remaining = count; remaining > 0; remaining -= 1) {
      const total = wanted.middle + wanted.outer;
      const free = hexes.filter(isFree);
      if (total <= 0 || free.length === 0) {
        return;
      }
      const share = Math.max(1, Math.round(total / remaining));
      const size = remaining === 1 ? total : Math.min(total, around(rng, share));
      const middle = Math.round((wanted.middle * size) / total);
      const tries = Array.from({ length: PLACE_TRIES }, () => {
        const start = pick(rng, free);
        const feature = grow(start, size);
        const rings = countRings(ground, feature);
        return {
          start,
          feature,
          rings,
          miss: Math.abs(rings.middle - middle) + Math.abs(rings.outer - (size - middle)),
          room: Math.min(radius * 2, ...starts.map((other) => hexDistance(other, start))),
        };
      });
      const closest = Math.min(...tries.map((each) => each.miss));
      const best = tries
        .filter((each) => each.miss <= closest + 1)
        .reduce((chosen, each) => (each.room > chosen.room ? each : chosen));
      best.feature.forEach((hex) => {
        paint(hex, kind);
      });
      starts.push(best.start);
      wanted.middle -= best.rings.middle;
      wanted.outer -= best.rings.outer;
    }
  };
  const grown = (start: Hex, size: number): Hex[] => clump(rng, isFree, start, size);
  const features = (perFourPlayers: number): number => Math.round((perFourPlayers * players) / 4);

  place(
    "lake",
    target(config.map_lake_middle_percent, config.map_lake_outer_percent),
    features(config.map_lakes_per_4_players),
    grown,
  );

  // A range runs on past water and other ground that is taken, and counts only the hexes it can have.
  place(
    "mountains",
    target(config.map_mountain_middle_percent, config.map_mountain_outer_percent),
    features(config.map_ranges_per_4_players),
    (start, size) =>
      line(rng, ground, start, rng.nextInt(6), size * 2)
        .map((step) => step.hex)
        .filter(isFree)
        .slice(0, size),
  );

  const hills = target(config.map_hill_middle_percent, config.map_hill_outer_percent);
  for (const hex of hexes.filter((each) => terrain[spaceId(each)] === "mountains")) {
    for (const next of neighbours(hex).filter(isFree)) {
      const ring = hexDistance(CENTRE, next) <= ground.holds ? "middle" : "outer";
      if (rng.nextInt(100) < config.map_range_hill_percent && hills[ring] > 0) {
        paint(next, "hills");
        hills[ring] -= 1;
      }
    }
  }
  place("hills", hills, features(config.map_hill_groups_per_4_players), grown);

  place(
    "forest",
    target(config.map_forest_middle_percent, config.map_forest_outer_percent),
    features(config.map_forests_per_4_players),
    grown,
  );
  return terrain;
}

/**
 * The map of `players` (4 or 8) for a seed (unsigned 32-bit). Throws a RangeError for a bad player count or seed, and
 * for settings under which the holds or towns do not fit.
 */
export function generateMap(seed: number, players: number, config: Ruleset): GameMap {
  if (!isPlayerCount(players)) {
    throw new RangeError(`players must be ${PLAYER_COUNTS_TEXT}`);
  }
  const rng = new Rng(seed);
  const capitalRadius = config.map_capital_radius_hexes;
  const holds = holdRing(players, config.map_hold_spacing_hexes);
  if (holds.radius <= capitalRadius + config.map_town_distance_hexes) {
    throw new RangeError("the holds are too close to the capital: raise the spacing or shrink the capital");
  }
  const radius = holds.radius + config.map_outer_width_hexes;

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
  // The ring road follows the outermost hexes of the capital, so every hold's road to the market crosses it.
  const rim = ring(capitalRadius);
  addRoad([...rim, ...rim.slice(0, 1)]);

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

    return { seat, hold: spaceId(hold), towns: towns.map(spaceId), units };
  });

  const cleared = new Set(
    domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.units.map((unit) => unit.space)]),
  );
  const ground: Ground = { hexes, radius, capital: capitalRadius, holds: holds.radius };
  const terrain = paintTerrain(rng, ground, cleared, players, config);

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
