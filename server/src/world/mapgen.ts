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
import { WorldMap } from "./game-map.ts";
import { hopTimeMs, travelTimesMs, unitPace } from "./movement.ts";
import { Rng } from "./rng.ts";
import { PLAYER_COUNTS_TEXT, isPlayerCount } from "./ruleset.ts";
import type { Ruleset } from "./ruleset.ts";
import type { UnitKind } from "./units.ts";

export const MAP_GENERATOR_VERSION = 5;

/** How many places are tried for each feature's start; more spreads features more evenly. */
const SPREAD_TRIES = 3;

/** A river starts at most this wide, and is wider for at most `WIDE_STEPS` steps in a row (designer, 2026-12-19). */
const USUAL_RIVER_WIDTH = 2;
const WIDE_STEPS = 2;

/** The most features of one kind on a map; a bound on how long a map takes to make. */
const MAX_FEATURES = 200;

/**
 * What a step costs a road. A hex of water costs as much as the detour it is worth plus 1, so that a detour of exactly
 * that length wins the tie. All those ones together stay below a step: no road crosses so many hexes of water.
 */
const ROAD_STEP_COST = 50;

/** What each hex of a bridge past the longest allowed costs a road: more than any way around. */
const TOO_LONG_BRIDGE_COST = 500 * ROAD_STEP_COST;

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
  /** Towns farther out, unclaimed at the start, that only this seat may later claim (designer, 2026-12-20). */
  outerTowns: string[];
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

function isWater(terrain: MapTerrain | undefined): boolean {
  return terrain === "river" || terrain === "lake";
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.nextInt(items.length)] as T;
}

/** Where roads may run and how they cross water. */
interface RoadRules {
  isWater: (hex: Hex) => boolean;
  mayEnter: (hex: Hex) => boolean;
  /** The longest bridge, in hexes of water. */
  maxBridge: number;
  /** How many hexes longer a road gets to have one hex less of water. */
  detour: number;
}

/**
 * A road from `from` to the nearest hex `isEnd` accepts, both ends included and neither in water: the shortest one when
 * there is no water about.
 * It goes out of its way for a shorter bridge, up to `detour` hexes for each hex of water saved, and takes a bridge
 * longer than `maxBridge` only when there is no other way at all (designer, 2026-12-19). Ties are broken at random. It
 * never visits a hex twice.
 */
function roadPath(rng: Rng, from: Hex, isEnd: (hex: Hex) => boolean, rules: RoadRules): Hex[] {
  // A place on the road is a hex and the hexes of water in a row up to it.
  interface Place {
    hex: Hex;
    bridge: number;
    cost: number;
    before: Place[];
  }
  const start: Place = { hex: from, bridge: 0, cost: 0, before: [] };
  const places = new Map<string, Place>([[`${spaceId(from)} 0`, start]]);
  const byCost: Place[][] = [[start]];
  let end: Place | undefined;
  for (let cost = 0; end === undefined && cost < byCost.length; cost += 1) {
    for (const place of byCost[cost] ?? []) {
      if (place.cost !== cost) {
        continue;
      }
      if (isEnd(place.hex)) {
        end = place;
        break;
      }
      for (const hex of neighbours(place.hex).filter(rules.mayEnter)) {
        const water = rules.isWater(hex);
        const bridge = water ? Math.min(place.bridge + 1, rules.maxBridge) : 0;
        const tooLong = water && place.bridge === rules.maxBridge;
        const waterCost = water ? rules.detour * ROAD_STEP_COST + 1 : 0;
        const next = cost + ROAD_STEP_COST + waterCost + (tooLong ? TOO_LONG_BRIDGE_COST : 0);
        const key = `${spaceId(hex)} ${String(bridge)}`;
        const known = places.get(key);
        if (known === undefined || next < known.cost) {
          const found = known ?? { hex, bridge, cost: next, before: [] };
          found.cost = next;
          found.before = [place];
          places.set(key, found);
          (byCost[next] ??= []).push(found);
        } else if (next === known.cost) {
          known.before.push(place);
        }
      }
    }
  }
  if (end === undefined) {
    throw new RangeError("there is no way for a road");
  }
  const route = [end.hex];
  for (let at = end; at.before.length > 0; ) {
    at = pick(rng, at.before);
    route.unshift(at.hex);
  }
  // Stepping ashore and back starts a bridge afresh, so on a very wet map the cheapest way can double back over a hex.
  // That loop is cut out, and `shortenBridges` deals with the longer bridge it leaves.
  const direct: Hex[] = [];
  for (const hex of route) {
    const visited = direct.findIndex((each) => hexDistance(each, hex) === 0);
    direct.splice(visited === -1 ? direct.length : visited, Infinity, hex);
  }
  return direct;
}

/**
 * Turns water under roads into open ground until no bridge is longer than `maxBridge`. A bridge is water that roads
 * lead across without touching land, from one end to the farthest other end, also where roads meet or run on into each
 * other. Roads avoid long bridges themselves, so this is for the ring road, which has one course, and for rare leftovers.
 */
function shortenBridges(terrain: Record<string, MapTerrain>, roads: readonly MapRoad[], maxBridge: number): void {
  const joined = new Map<string, string[]>();
  for (const { from, to } of roads) {
    joined.set(from, [...(joined.get(from) ?? []), to]);
    joined.set(to, [...(joined.get(to) ?? []), from]);
  }
  /** The shortest way over water from `start` to the water farthest from it, cut off one hex past the limit. */
  const tooLong = (start: string): string[] | undefined => {
    const queue = [[start]];
    const seen = new Set([start]);
    for (const way of queue) {
      if (way.length > maxBridge) {
        return way;
      }
      for (const next of joined.get(way.at(-1) as string) ?? []) {
        if (isWater(terrain[next]) && !seen.has(next)) {
          seen.add(next);
          queue.push([...way, next]);
        }
      }
    }
    return undefined;
  };
  for (const id of joined.keys()) {
    while (isWater(terrain[id])) {
      const way = tooLong(id);
      if (way === undefined) {
        break;
      }
      terrain[way[Math.floor(way.length / 2)] as string] = "open";
    }
  }
}

/** What the terrain features are painted on: the map's size and the capital, which only rivers enter. */
interface Ground {
  hexes: readonly Hex[];
  radius: number;
  capital: number;
}

function onGround(ground: Ground, hex: Hex): boolean {
  const distance = hexDistance(CENTRE, hex);
  return distance > ground.capital && distance <= ground.radius;
}

/** Where a river can run: anywhere on the map but the market, the capital included (designer, 2026-12-19). */
function onRiverGround(ground: Ground, hex: Hex): boolean {
  const distance = hexDistance(CENTRE, hex);
  return distance > 0 && distance <= ground.radius;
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
 * never doubles back. It bends around the market and ends early where `isGround` says no.
 */
function line(
  rng: Rng,
  isGround: (hex: Hex) => boolean,
  start: Hex,
  heading: number,
  length: number,
): { hex: Hex; heading: number }[] {
  const steps = [{ hex: start, heading }];
  for (let at = start; steps.length < length; ) {
    const from = at;
    const turns = [-1, 0, 0, 1].filter((turn) => hexDistance(CENTRE, stepFrom(from, turned(heading, turn))) > 0);
    const direction = turned(heading, pick(rng, turns));
    at = stepFrom(at, direction);
    if (!isGround(at)) {
      break;
    }
    steps.push({ hex: at, heading: direction });
  }
  return steps;
}

/**
 * The terrain, painted in this order, each over what came before: forest clumps, mountain ranges with hills scattered
 * beside them, hill groups of their own (which leave mountains as they are), lakes, rivers. Everything else is open, and
 * only rivers enter the capital. Water may pile up, and no seat is owed an even share (designer, 2026-12-18).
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
    const spine = line(rng, (hex) => onGround(ground, hex), nextStart(), rng.nextInt(6), between(rng, ...range));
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

  // Rivers come in from the map edge, spread round it, at a slant towards the middle. They may run through the
  // capital, but bend around the market. One that reaches an earlier river flows into it and ends there, so that two never
  // run side by side as one wide river (designer, 2026-12-19).
  const edge = ring(radius);
  const rivers = Math.round((edge.length * config.map_rivers_per_1000_edge_hexes) / 1000);
  const mapWidth = 2 * radius + 1;
  const minLength = Math.round((mapWidth * config.map_river_min_length_percent) / 100);
  const maxLength = Math.round((mapWidth * config.map_river_max_length_percent) / 100);
  const earlier = new Set<string>();
  const first = rng.nextInt(edge.length);
  for (let count = 0; count < rivers; count += 1) {
    const share = Math.floor(edge.length / rivers);
    const source = edge[(first + count * share + rng.nextInt(Math.floor(share / 2) + 1)) % edge.length] as Hex;
    const inward = [0, 1, 2, 3, 4, 5].filter((direction) => hexDistance(CENTRE, stepFrom(source, direction)) < radius);
    const heading = pick(rng, inward);
    const length = between(rng, minLength, maxLength);
    const course = line(rng, (hex) => onRiverGround(ground, hex), source, heading, length);
    let width = 1 + rng.nextInt(Math.min(USUAL_RIVER_WIDTH, config.map_river_width));
    let wideSteps = 0;
    let joined = false;
    const own: Hex[] = [];
    for (const { hex, heading } of course) {
      if (rng.nextInt(4) === 0) {
        width = Math.min(config.map_river_width, Math.max(1, width + pick(rng, [-1, 1])));
      }
      wideSteps = width > USUAL_RIVER_WIDTH ? wideSteps + 1 : 0;
      if (wideSteps > WIDE_STEPS) {
        width = USUAL_RIVER_WIDTH;
        wideSteps = 0;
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
        (each) => onRiverGround(ground, each) && [each, ...neighbours(each)].some((next) => earlier.has(spaceId(next))),
      );
      joined = meeting !== undefined;
      own.push(...(meeting === undefined ? across : [hex, meeting]));
    }
    for (const hex of own.filter((each) => onRiverGround(ground, each))) {
      terrain[spaceId(hex)] = "river";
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

  // Holds and towns are put on open ground before the roads to them are laid.
  for (const hold of holdHexes) {
    terrain[spaceId(hold)] = "open";
  }
  const inWater = (hex: Hex): boolean => isWater(terrain[spaceId(hex)]);
  const at =
    (to: Hex) =>
    (hex: Hex): boolean =>
      hexDistance(hex, to) === 0;
  /** The hexes of each seat's main road, from its hold to the map edge, which its outer towns are joined to. */
  const mainRoads: Set<string>[] = [];
  const toMarket: RoadRules = {
    isWater: inWater,
    mayEnter: (hex) => hexDistance(CENTRE, hex) <= radius,
    maxBridge: config.map_bridge_max_hexes,
    detour: config.map_bridge_detour_hexes,
  };
  const outside: RoadRules = {
    ...toMarket,
    mayEnter: (hex) => hexDistance(CENTRE, hex) > capitalRadius && hexDistance(CENTRE, hex) <= radius,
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
      const town = pick(rng, free);
      towns.push(town);
      terrain[spaceId(town)] = "open";
    }

    // The edge road heads straight out: the same way round the edge ring as the hold is round its own, or to the nearest
    // dry hex from there, so that it does not end in water.
    const edgePosition = Math.round(((holdPositions[seat] as number) * radius) / holds.radius) % (6 * radius);
    const straightOut = edgeRingHexes[edgePosition] as Hex;
    const dry = edgeRingHexes.filter((hex) => !inWater(hex));
    const nearer = (best: Hex, hex: Hex): Hex =>
      hexDistance(hex, straightOut) < hexDistance(best, straightOut) ? hex : best;
    const exit = dry.length === 0 ? straightOut : dry.reduce(nearer);
    const toCapital = roadPath(rng, hold, at(CENTRE), toMarket);
    const toEdge = roadPath(rng, hold, at(exit), outside);
    mainRoads.push(new Set(toEdge.map(spaceId)));
    const routes = [toCapital, toEdge, ...towns.map((town) => roadPath(rng, hold, at(town), outside))];
    routes.forEach(addRoad);

    // Starting units stand next to the hold, each on a road, so none is ever walled in.
    const beside = [...new Set(routes.map((route) => spaceId(route[1] as Hex)))];
    const kinds: UnitKind[] = [
      ...Array<UnitKind>(config.map_starting_scouts).fill("scout"),
      ...Array<UnitKind>(config.map_starting_soldiers).fill("soldier"),
      ...Array<UnitKind>(config.map_starting_builders).fill("builder"),
    ];
    const units = kinds.map((kind, index) => ({ kind, space: beside[index % beside.length] as string }));

    const domain: Domain = { seat, hold: spaceId(hold), towns: towns.map(spaceId), outerTowns: [], units };
    for (const { space } of units) {
      terrain[space] = "open";
    }
    return domain;
  });
  // Outer towns come last: each is joined to its seat's main road, and must be within the travel time limits of its hold
  // on the finished map. A seat's stretch is what lies beyond the holds and is closer to its hold than to any other.
  const stretches = holdHexes.map((): Hex[] => []);
  for (const hex of hexes.filter((each) => hexDistance(CENTRE, each) > holds.radius)) {
    const distances = holdHexes.map((hold) => hexDistance(hold, hex));
    const nearest = Math.min(...distances);
    const seat = distances.indexOf(nearest);
    if (distances.lastIndexOf(nearest) === seat) {
      stretches[seat]?.push(hex);
    }
  }
  const spaces = hexes.map(spaceId);
  // Given to the trial maps below, which are then not left to work them out from the ids each time.
  const byId = Object.fromEntries(hexes.map((hex) => [spaceId(hex), hex]));
  const market = spaceId(CENTRE);
  const capital = hexes.filter((hex) => hexDistance(CENTRE, hex) <= capitalRadius).map(spaceId);
  const pace = unitPace(config);
  const shortest = config.map_outer_town_min_minutes * 60_000;
  const longest = config.map_outer_town_max_minutes * 60_000;
  // No hex is crossed faster than open ground along a road, so a hex this far from a hold is past the limit.
  const farthest = Math.floor(longest / hopTimeMs(pace, "open", { condition: 100 }));
  /**
   * Whether every outer town so far is within the limits, on the map as it would be finished now: a later road can
   * shorten an earlier town's way. `first` is the seat of the newest town, the likeliest to fail.
   */
  const townsInLimits = (first: Domain): boolean => {
    const finished = { ...terrain };
    shortenBridges(finished, [...roads.values()], config.map_bridge_max_hexes);
    const world = new WorldMap({
      generatorVersion: MAP_GENERATOR_VERSION,
      players,
      radius,
      market,
      capital,
      spaces,
      hexes: byId,
      terrain: finished,
      roads: [...roads.values()],
      domains,
    });
    return [first, ...domains.filter((domain) => domain !== first)].every(({ hold, outerTowns }) => {
      const times = travelTimesMs(pace, world, hold, outerTowns, longest);
      return outerTowns.every((town) => (times.get(town) ?? -1) >= shortest);
    });
  };
  const taken = domains.flatMap((domain) => domain.towns.map(parseSpaceId));
  for (const domain of domains) {
    const hold = parseSpaceId(domain.hold);
    const main = mainRoads[domain.seat] as Set<string>;
    // It joins on dry land, so that its bridge and the main road's never add up to a longer one.
    const joins = (hex: Hex): boolean => main.has(spaceId(hex)) && !inWater(hex);
    // Farther from its hold than the starting towns are.
    let free = (stretches[domain.seat] as Hex[]).filter(
      (hex) =>
        hexDistance(hold, hex) > config.map_town_distance_hexes &&
        hexDistance(hold, hex) <= farthest &&
        taken.every((town) => hexDistance(town, hex) > 1),
    );
    while (domain.outerTowns.length < config.map_outer_towns_per_domain) {
      if (free.length === 0) {
        throw new RangeError(
          "there is no room for every outer town: widen the outer ring, lower their count or widen their travel time limits",
        );
      }
      const town = pick(rng, free);
      const id = spaceId(town);
      const ground = terrain[id] as MapTerrain;
      const laid = roads.size;
      terrain[id] = "open";
      domain.outerTowns.push(id);
      addRoad(roadPath(rng, town, joins, outside));
      if (townsInLimits(domain)) {
        taken.push(town);
        free = free.filter((hex) => hexDistance(town, hex) > 1);
      } else {
        terrain[id] = ground;
        domain.outerTowns.pop();
        [...roads.keys()].slice(laid).forEach((key) => roads.delete(key));
        free = free.filter((hex) => hex !== town);
      }
    }
  }
  shortenBridges(terrain, [...roads.values()], config.map_bridge_max_hexes);

  return {
    generatorVersion: MAP_GENERATOR_VERSION,
    players,
    radius,
    market,
    capital,
    spaces,
    terrain,
    roads: [...roads.values()],
    domains,
  };
}
