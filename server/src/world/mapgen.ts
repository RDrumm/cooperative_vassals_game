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

export const MAP_GENERATOR_VERSION = 3;

/** How many places are tried for each feature's start; more spreads features more evenly. */
const SPREAD_TRIES = 3;

/** The most features of one kind on a map; a bound on how long a map takes to make. */
const MAX_FEATURES = 200;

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

/** What the terrain features are painted on: the map's size and the capital, which stays open. */
interface Ground {
  hexes: readonly Hex[];
  radius: number;
  capital: number;
}

function onGround(ground: Ground, hex: Hex): boolean {
  const distance = hexDistance(CENTRE, hex);
  return distance > ground.capital && distance <= ground.radius;
}

/**
 * Where a feature starts: a hex picked with odds that rise with its distance beyond the capital to the power `pull`,
 * so that rough and impassable ground is more common farther out on average, though not on every map (designer,
 * 2026-12-18). With a pull of 0 every hex has the same odds. Of `SPREAD_TRIES` picks, the one farthest from the earlier
 * features' starts is taken, so that features spread out.
 */
function featureStart(rng: Rng, ground: Ground, pull: number, earlier: readonly Hex[]): Hex {
  const weight = (hex: Hex): number =>
    onGround(ground, hex) ? (hexDistance(CENTRE, hex) - ground.capital) ** pull : 0;
  const total = ground.hexes.reduce((sum, hex) => sum + weight(hex), 0);
  const draw = (): Hex => {
    let left = rng.nextInt(total);
    return ground.hexes.find((hex) => (left -= weight(hex)) < 0) as Hex;
  };
  const room = (hex: Hex): number => Math.min(ground.radius * 2, ...earlier.map((other) => hexDistance(other, hex)));
  let best = draw();
  for (let attempt = 1; attempt < SPREAD_TRIES; attempt += 1) {
    const next = draw();
    if (room(next) > room(best)) {
      best = next;
    }
  }
  return best;
}

/** A whole number from `min` to `max`, each as likely. */
function between(rng: Rng, min: number, max: number): number {
  return min + rng.nextInt(max - min + 1);
}

/**
 * How many features of `min` to `max` hexes together cover `percent` of `land` hexes, before they overlap. So a larger
 * map gets more of them by itself (designer, 2026-12-19).
 */
function featureCount(kind: string, land: number, percent: number, min: number, max: number): number {
  const count = Math.round((land * percent) / (50 * (min + max)));
  if (count > MAX_FEATURES) {
    throw new RangeError(
      `${String(count)} ${kind} are too many (at most ${String(MAX_FEATURES)}): make them larger or lower their percentage`,
    );
  }
  return count;
}

/** A clump of up to `size` joined hexes grown from `start`, favouring hexes with more neighbours already in it. */
function clump(rng: Rng, ground: Ground, start: Hex, size: number): Hex[] {
  const members = new Map([[spaceId(start), start]]);
  const touching = new Map<string, { hex: Hex; weight: number }>();
  let added = start;
  while (members.size < size) {
    for (const next of neighbours(added)) {
      const id = spaceId(next);
      if (!members.has(id) && onGround(ground, next)) {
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
 * The terrain, painted in this order, each over what came before: forest clumps, mountain ranges with hills scattered
 * beside them, hill groups of their own (which leave mountains as they are), lakes, rivers. Everything else, and all of
 * the capital, is open. Water may pile up, and no seat is owed an even share (designer, 2026-12-18).
 */
function paintTerrain(
  rng: Rng,
  hexes: readonly Hex[],
  radius: number,
  capital: number,
  config: Ruleset,
): Record<string, MapTerrain> {
  const ground: Ground = { hexes, radius, capital };
  const terrain: Record<string, MapTerrain> = {};
  for (const hex of hexes) {
    terrain[spaceId(hex)] = "open";
  }
  const paint = (hex: Hex, kind: MapTerrain): void => {
    if (onGround(ground, hex)) {
      terrain[spaceId(hex)] = kind;
    }
  };
  const starts: Hex[] = [];
  const nextStart = (): Hex => {
    const start = featureStart(rng, ground, config.map_outward_pull, starts);
    starts.push(start);
    return start;
  };

  const land = hexes.filter((hex) => onGround(ground, hex)).length;
  const forest = [config.map_forest_min_hexes, config.map_forest_max_hexes] as const;
  const range = [config.map_range_min_length, config.map_range_max_length] as const;
  const hills = [config.map_hill_group_min_hexes, config.map_hill_group_max_hexes] as const;
  const lake = [config.map_lake_min_hexes, config.map_lake_max_hexes] as const;
  const forests = featureCount("forests", land, config.map_forest_percent, ...forest);
  const ranges = featureCount("mountain ranges", land, config.map_mountain_percent, ...range);
  const hillGroups = featureCount("hill groups", land, config.map_hill_group_percent, ...hills);
  const lakes = featureCount("lakes", land, config.map_lake_percent, ...lake);

  for (let count = 0; count < forests; count += 1) {
    clump(rng, ground, nextStart(), between(rng, ...forest)).forEach((hex) => {
      paint(hex, "forest");
    });
  }
  for (let count = 0; count < ranges; count += 1) {
    const spine = line(rng, ground, nextStart(), rng.nextInt(6), between(rng, ...range));
    for (const { hex } of spine) {
      for (const next of neighbours(hex)) {
        if (rng.nextInt(100) < config.map_range_hill_percent && terrain[spaceId(next)] !== "mountains") {
          paint(next, "hills");
        }
      }
      paint(hex, "mountains");
    }
  }
  for (let count = 0; count < hillGroups; count += 1) {
    for (const hex of clump(rng, ground, nextStart(), between(rng, ...hills))) {
      if (terrain[spaceId(hex)] !== "mountains") {
        paint(hex, "hills");
      }
    }
  }
  for (let count = 0; count < lakes; count += 1) {
    clump(rng, ground, nextStart(), between(rng, ...lake)).forEach((hex) => {
      paint(hex, "lake");
    });
  }

  // Rivers come in from the map edge, spread round it, at a slant towards the middle. They may run in as far as the
  // capital's edge. One that reaches an earlier river flows into it and ends there, so that two never run side by side
  // as one wide river (designer, 2026-12-19).
  const edge = ring(radius);
  const rivers = Math.round((edge.length * config.map_rivers_per_1000_edge_hexes) / 1000);
  const mapWidth = 2 * radius + 1;
  const minLength = Math.max(1, Math.round((mapWidth * config.map_river_min_length_percent) / 100));
  const maxLength = Math.max(minLength, Math.round((mapWidth * config.map_river_max_length_percent) / 100));
  const earlier = new Set<string>();
  const first = rng.nextInt(edge.length);
  for (let count = 0; count < rivers; count += 1) {
    const share = Math.floor(edge.length / rivers);
    const source = edge[(first + count * share + rng.nextInt(Math.floor(share / 2) + 1)) % edge.length] as Hex;
    const inward = [0, 1, 2, 3, 4, 5].filter((direction) => hexDistance(CENTRE, stepFrom(source, direction)) < radius);
    const course = line(rng, ground, source, pick(rng, inward), between(rng, minLength, maxLength));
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
  const terrain = paintTerrain(rng, hexes, radius, capitalRadius, config);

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
