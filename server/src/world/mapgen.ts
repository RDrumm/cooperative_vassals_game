/**
 * The map generator (design section 2, MH-05): a three-ring hex map for 4 or 8 players, fixed by the seed, the player
 * count and the `map_*` settings of the ruleset. `buildMap` makes one candidate map, choosing towns so that the seats
 * compare evenly; `generateMap` (`map-pick.ts`) makes many and keeps the best one that meets the rules
 * (`map-rules.ts`), which is what `createGame` (`game.ts`) stores for each game.
 *
 * The map is a hexagon around the centre hex (0, 0), where the market is. The capital is every hex within its radius.
 * Holds sit on one hex ring, so all are equally far from the centre and about `map_hold_spacing_hexes` from their two
 * neighbours. The outer ring is what lies beyond the holds. Everything is plain data that survives JSON.
 *
 * Determinism: only integer arithmetic (and rounding of its quotients) and the seeded `Rng` are used, and random
 * numbers are drawn in a fixed order. Bump `MAP_GENERATOR_VERSION` when a change alters the map a seed gives.
 */
import { mendHills, placeDeposits, reachableFrom } from "./deposits.ts";
import type { DepositKind } from "./deposits.ts";
import { HexGrid, TravelTimes } from "./map-grid.ts";
import { hopTimeMs, unitPace } from "./movement.ts";
import { Rng } from "./rng.ts";
import { PLAYER_COUNTS_TEXT, isPlayerCount } from "./ruleset.ts";
import type { Ruleset } from "./ruleset.ts";
import type { UnitKind } from "./units.ts";

export const MAP_GENERATOR_VERSION = 11;

/** How many places are tried for each feature's start; more spreads features more evenly. */
const SPREAD_TRIES = 3;

/** A river starts at most this wide, and is wider for at most `WIDE_STEPS` steps in a row (designer, 2026-12-19). */
const USUAL_RIVER_WIDTH = 2;
const WIDE_STEPS = 2;

/** The fewest steps between any two towns, so that at least 2 hexes lie between them (designer, 2026-12-26, #445). */
export const TOWN_STEPS = 3;
/** How many random sets of towns are drawn for a seat to choose between. */
const TOWN_SETS = 500;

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

/** How slow a hex of this terrain is to enter: every terrain but `open` counts as rough, when a road lets units in. */
export function groundUnder(terrain: MapTerrain): "open" | "rough" {
  return terrain === "open" ? "open" : "rough";
}

/** Whether a hop between two neighbouring hexes can be made: along a road, or between two passable ones. */
export function canCross(road: boolean, from: MapTerrain, to: MapTerrain): boolean {
  return road || (isPassable(from) && isPassable(to));
}

/** A road between two neighbouring spaces; it makes both passable whatever their terrain. */
export interface MapRoad {
  from: string;
  to: string;
  /** A whole percentage; generated roads are undamaged (100). */
  condition: number;
}

/** Where a road built to the map edge ends: its last hex, and the hex it comes from. */
export interface RoadExit {
  space: string;
  from: string;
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
  /**
   * Each seat's main road at the map edge, in seat order (#402). Other roads may run on from that hex, so the roads
   * alone do not tell an exit from a road passing through.
   */
  roadExits: RoadExit[];
  /** The kind of deposit on each space that has one, in the order of `spaces` (#395). Every player sees them. */
  deposits: Record<string, DepositKind>;
  /** One per seat, in seat order, going round the middle ring. */
  domains: Domain[];
}

export const DIRECTIONS: readonly (readonly [number, number])[] = [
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
  grid: HexGrid;
  /** By the hex's number in the grid, as are the ends of a road. */
  isWater: (at: number) => boolean;
  mayEnter: (hex: Hex) => boolean;
  /** The longest bridge, in hexes of water. */
  maxBridge: number;
  /** How many hexes longer a road gets to have one hex less of water. */
  detour: number;
}

/** A hex on a road's way and the hexes of water in a row up to it, with the cheapest ways to it. */
interface Place {
  at: number;
  bridge: number;
  cost: number;
  before: Place[];
}

/**
 * Searches for the cheapest ways a road could run from any of `sources`, cheapest places first, until `visit` says one
 * is the end it wanted. It returns that place, or undefined when the whole map has been searched.
 */
function searchRoads(sources: readonly number[], rules: RoadRules, visit: (place: Place) => boolean): Place | undefined {
  const { grid } = rules;
  /** How many places one hex can be. */
  const bridges = rules.maxBridge + 1;
  const start: Place[] = sources.map((at) => ({ at, bridge: 0, cost: 0, before: [] }));
  const places = new Map<number, Place>(start.map((place) => [place.at * bridges, place]));
  const byCost: Place[][] = [start];
  for (let cost = 0; cost < byCost.length; cost += 1) {
    for (const place of byCost[cost] ?? []) {
      if (place.cost !== cost) {
        continue;
      }
      if (visit(place)) {
        return place;
      }
      for (let way = 6 * place.at; way < 6 * place.at + 6; way += 1) {
        const at = grid.around[way] as number;
        if (at < 0 || !rules.mayEnter(grid.hexes[at] as Hex)) {
          continue;
        }
        const water = rules.isWater(at);
        const bridge = water ? Math.min(place.bridge + 1, rules.maxBridge) : 0;
        const tooLong = water && place.bridge === rules.maxBridge;
        const waterCost = water ? rules.detour * ROAD_STEP_COST + 1 : 0;
        const next = cost + ROAD_STEP_COST + waterCost + (tooLong ? TOO_LONG_BRIDGE_COST : 0);
        const key = at * bridges + bridge;
        const known = places.get(key);
        if (known === undefined || next < known.cost) {
          const found = known ?? { at, bridge, cost: next, before: [] };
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
  return undefined;
}

/** One of the cheapest ways to `end`, ties broken at random. It never visits a hex twice. */
function traceRoad(rng: Rng, end: Place, grid: HexGrid): Hex[] {
  const route = [grid.hexes[end.at] as Hex];
  for (let place = end; place.before.length > 0; ) {
    place = pick(rng, place.before);
    route.unshift(grid.hexes[place.at] as Hex);
  }
  // Stepping ashore and back starts a bridge afresh, so on a very wet map the cheapest way can double back over a hex.
  // That loop is cut out, and `shortenBridges` deals with the longer bridge it leaves.
  return withoutLoops(route);
}

function withoutLoops(route: readonly Hex[]): Hex[] {
  const direct: Hex[] = [];
  for (const hex of route) {
    const visited = direct.findIndex((each) => hexDistance(each, hex) === 0);
    direct.splice(visited === -1 ? direct.length : visited, Infinity, hex);
  }
  return direct;
}

/**
 * A road from `from` to the nearest hex `isEnd` accepts, both ends included and neither in water: the shortest one when
 * there is no water about.
 * It goes out of its way for a shorter bridge, up to `detour` hexes for each hex of water saved, and takes a bridge
 * longer than `maxBridge` only when there is no other way at all (designer, 2026-12-19). Ties are broken at random. It
 * never visits a hex twice.
 */
function roadPath(rng: Rng, from: Hex, isEnd: (at: number) => boolean, rules: RoadRules): Hex[] {
  const end = searchRoads([rules.grid.of(from)], rules, (place) => isEnd(place.at));
  if (end === undefined) {
    throw new RangeError("there is no way for a road");
  }
  return traceRoad(rng, end, rules.grid);
}

/**
 * The same roads from the nearest of `sources` to any hex asked for, searched once for all of them. The end is taken to
 * be dry, as a town's hex is, and to be none of the sources, as no town is on a main road. Returns null where no road can
 * go.
 */
function roadsFrom(
  rng: Rng,
  sources: readonly number[],
  targets: readonly number[],
  rules: RoadRules,
): (to: number) => Hex[] | null {
  const { grid } = rules;
  /** For each hex, its cheapest places, whatever the water behind them. */
  const cheapest = new Map<number, Place[]>();
  /** The targets no road is beside yet; once there are none, the search stops past the cost it was at. */
  const wanted = new Set(targets);
  let last = Infinity;
  searchRoads(sources, rules, (place) => {
    if (place.cost > last) {
      return true;
    }
    for (let way = 6 * place.at; way < 6 * place.at + 6; way += 1) {
      wanted.delete(grid.around[way] as number);
    }
    if (wanted.size === 0 && last === Infinity) {
      last = place.cost;
    }
    const known = cheapest.get(place.at);
    if (known === undefined) {
      cheapest.set(place.at, [place]);
    } else if (known[0]?.cost === place.cost) {
      known.push(place);
    }
    return false;
  });
  return (to) => {
    const beside = [...grid.around.subarray(6 * to, 6 * to + 6)].flatMap((at) => cheapest.get(at) ?? []);
    if (beside.length === 0) {
      return null;
    }
    const least = Math.min(...beside.map((place) => place.cost));
    const last = pick(rng, beside.filter((place) => place.cost === least));
    return withoutLoops([...traceRoad(rng, last, grid), grid.hexes[to] as Hex]);
  };
}

/**
 * Turns water under roads into open ground until no bridge is longer than `maxBridge`. A bridge is water that roads
 * lead across without touching land, from one end to the farthest other end, also where roads meet or run on into each
 * other. Roads avoid long bridges themselves, so this is for the ring road, which has one course, and for rare leftovers.
 * It returns the hexes it opened with the water they were, so that a trial can put them back.
 */
function shortenBridges(
  terrain: Record<string, MapTerrain>,
  roads: readonly MapRoad[],
  maxBridge: number,
): [string, MapTerrain][] {
  const joined = new Map<string, string[]>();
  const join = (from: string, to: string): void => {
    const known = joined.get(from);
    if (known === undefined) {
      joined.set(from, [to]);
    } else {
      known.push(to);
    }
  };
  for (const { from, to } of roads) {
    join(from, to);
    join(to, from);
  }
  const opened: [string, MapTerrain][] = [];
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
      const middle = way[Math.floor(way.length / 2)] as string;
      opened.push([middle, terrain[middle] as MapTerrain]);
      terrain[middle] = "open";
    }
  }
  return opened;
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

/** The odds of each hex as a feature's start: its distance beyond the capital to the power `pull`. */
interface Odds {
  weights: readonly number[];
  total: number;
}

function startOdds(ground: Ground, pull: number): Odds {
  const weights = ground.hexes.map((hex) =>
    onGround(ground, hex) ? (hexDistance(CENTRE, hex) - ground.capital) ** pull : 0,
  );
  return { weights, total: weights.reduce((sum, weight) => sum + weight, 0) };
}

/**
 * Where a feature starts: a hex picked with odds that rise with its distance beyond the capital to the power `pull`,
 * so that rough and impassable ground is more common farther out on average, though not on every map (designer,
 * 2026-12-18). With a pull of 0 every hex has the same odds. Of `SPREAD_TRIES` picks, the one farthest from the earlier
 * features' starts is taken, so that features spread out.
 */
function featureStart(rng: Rng, ground: Ground, { weights, total }: Odds, earlier: readonly Hex[]): Hex {
  const draw = (): Hex => {
    let left = rng.nextInt(total);
    let index = 0;
    while ((left -= weights[index] as number) >= 0) {
      index += 1;
    }
    return ground.hexes[index] as Hex;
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
  const odds = startOdds(ground, config.map_outward_pull);
  const nextStart = (): Hex => {
    const start = featureStart(rng, ground, odds, starts);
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

/** What a free hex can supply to a town near it: open ground farms, forest logs, hills stone, hills by mountains ore. */
export interface Supplies {
  farm: boolean;
  forest: boolean;
  hills: boolean;
  oreHills: boolean;
}

export function suppliesOf(terrain: MapTerrain, beside: readonly (MapTerrain | undefined)[]): Supplies {
  return {
    farm: terrain === "open",
    forest: terrain === "forest",
    hills: terrain === "hills",
    oreHills: terrain === "hills" && beside.includes("mountains"),
  };
}

/** A hex a seat's town could go on. */
interface Site {
  hex: Hex;
  at: number;
  /** The road to it, from the hold or from the main road. */
  road: Hex[];
  /** Game milliseconds from the hold to it along the roads. */
  time: number;
  /** The open hexes next to it that a building could go on, by number. */
  farms: number[];
  /** The hills within the building range that a deposit could go on, by number. */
  hillSpots: number[];
  /** The spaces within the building range, by number. */
  near: Set<number>;
  forest: boolean;
  oreHills: boolean;
}

/** Sites for all of a seat's towns of one kind, with what choosing between them looks at. */
interface TownSet {
  sites: Site[];
  /** The sum of the sites' times; as every set has the same number of sites, it compares like their average. */
  time: number;
  forest: boolean;
  oreHills: boolean;
}

/** Random sets of `count` sites, every two of them `TOWN_STEPS` or more apart. */
function townSets(rng: Rng, sites: readonly Site[], count: number): TownSet[] {
  const sets: TownSet[] = [];
  for (let draw = 0; draw < (count === 0 ? 1 : TOWN_SETS); draw += 1) {
    const chosen: Site[] = [];
    // A site too near one already chosen is drawn again; a few misses end the set.
    for (let tries = 0; chosen.length < count && sites.length > 0 && tries < 8 * count; tries += 1) {
      const site = pick(rng, sites);
      if (chosen.every((each) => hexDistance(each.hex, site.hex) >= TOWN_STEPS)) {
        chosen.push(site);
      }
    }
    if (chosen.length === count) {
      sets.push({
        sites: chosen,
        time: chosen.reduce((sum, site) => sum + site.time, 0),
        forest: chosen.some((site) => site.forest),
        oreHills: chosen.some((site) => site.oreHills),
      });
    }
  }
  return sets;
}

/**
 * A band of times that holds a set of every seat, its least and most. It is drawn at random from all the bands whose
 * most is at most half of `limit` (percent) over their least, by the set that opens them, so that towns lie as near or
 * far as the sites do. Where there is none, the narrowest band is taken, by how many percent it spans.
 */
function evenBand(rng: Rng, sets: readonly (readonly TownSet[])[], limit: number): [number, number] {
  const all = sets.flatMap((own, seat) => own.map((set) => [set.time, seat] as const)).sort((a, b) => a[0] - b[0]);
  const held = sets.map(() => 0);
  let missing = sets.length;
  let narrowest: [number, number] = [1, Infinity];
  const wideEnough: [number, number][] = [];
  let to = 0;
  for (const [low, lowSeat] of all) {
    for (; missing > 0 && to < all.length; to += 1) {
      const [, seat] = all[to] as (typeof all)[number];
      missing -= held[seat] === 0 ? 1 : 0;
      held[seat] = (held[seat] as number) + 1;
    }
    if (missing > 0) {
      break;
    }
    const [high] = all[to - 1] as (typeof all)[number];
    if (high * narrowest[0] < narrowest[1] * low) {
      narrowest = [low, high];
    }
    const top = Math.floor((low * (200 + limit)) / 200);
    if (high <= top) {
      wideEnough.push([low, top]);
    }
    held[lowSeat] = (held[lowSeat] as number) - 1;
    missing += held[lowSeat] === 0 ? 1 : 0;
  }
  return wideEnough.length === 0 ? narrowest : pick(rng, wideEnough);
}

/**
 * One set of towns for each seat, so that the seats' trips to them are as even as `limit` (percent) asks. The sets are
 * drawn at random from one band of times (`evenBand`). A set with a site too near a town already placed is left alone,
 * and while too few seats have forest or ore hills near a town, a set that brings them is taken first.
 */
function chooseTowns(
  rng: Rng,
  sets: readonly (readonly TownSet[])[],
  limit: number,
  taken: Hex[],
  needs: { forest: Set<number>; oreHills: Set<number>; seats: number },
  refusal: string,
  score: (set: TownSet, chosen: readonly Site[][]) => number = () => 0,
): Site[][] {
  if (sets.some((own) => own.length === 0)) {
    throw new RangeError(refusal);
  }
  const [low, top] = evenBand(rng, sets, limit);
  const done: Site[][] = [];
  return sets.map((own, seat) => {
    const free = own.filter((set) =>
      set.sites.every((site) => taken.every((town) => hexDistance(town, site.hex) >= TOWN_STEPS)),
    );
    if (free.length === 0) {
      throw new RangeError(refusal);
    }
    // How far a set is outside the band.
    const off = (set: TownSet): number => Math.max(0, low - set.time, set.time - top);
    const nearest = Math.min(...free.map(off));
    let best = free.filter((set) => off(set) === nearest);
    const scores = best.map((set) => score(set, done));
    const highest = Math.max(...scores);
    best = best.filter((_, at) => scores[at] === highest);
    for (const kind of ["forest", "oreHills"] as const) {
      const bringing = best.filter((set) => set[kind]);
      if (needs[kind].size < needs.seats && !needs[kind].has(seat) && bringing.length > 0) {
        best = bringing;
      }
    }
    const chosen = pick(rng, best);
    taken.push(...chosen.sites.map((site) => site.hex));
    for (const kind of ["forest", "oreHills"] as const) {
      if (chosen[kind]) {
        needs[kind].add(seat);
      }
    }
    done.push(chosen.sites);
    return chosen.sites;
  });
}

/**
 * A candidate map and each seat's main road, which the rules measure. It runs from the capital through the hold to the
 * map edge, and is kept here in two parts, each starting at the hold.
 */
export interface BuiltMap {
  map: GameMap;
  /** From each hold to the map edge. */
  mainRoads: string[][];
  /** From each hold to the market. */
  marketRoads: string[][];
}

/** Prototype only: how much `mendHills` changed. */
export const mendCount = { hexes: 0, maps: 0 };

/** Terrain on which no map could have even trips. */
export class UnevenTerrain extends RangeError {}

/**
 * One candidate map of `players` (4 or 8) for a seed (unsigned 32-bit). Its towns are chosen for even trips, but nothing
 * says the map meets the rules. Throws a RangeError for a bad player count or seed, and for settings under which the
 * holds or towns do not fit.
 */
export function buildMap(seed: number, players: number, config: Ruleset): BuiltMap {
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
  const spaces = hexes.map(spaceId);
  const grid = new HexGrid(radius, hexes, spaces, DIRECTIONS);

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

  // Holds are put on open ground before any road to them is laid.
  for (const hold of holdHexes) {
    terrain[spaceId(hold)] = "open";
  }
  const wet = (at: number): boolean => isWater(terrain[spaces[at] as string]);
  const inWater = (hex: Hex): boolean => wet(grid.of(hex));
  const at = (to: Hex): ((hex: number) => boolean) => {
    const end = grid.of(to);
    return (hex) => hex === end;
  };
  const toMarket: RoadRules = {
    grid,
    isWater: wet,
    mayEnter: (hex) => hexDistance(CENTRE, hex) <= radius,
    maxBridge: config.map_bridge_max_hexes,
    detour: config.map_bridge_detour_hexes,
  };
  const outside: RoadRules = {
    ...toMarket,
    mayEnter: (hex) => hexDistance(CENTRE, hex) > capitalRadius && hexDistance(CENTRE, hex) <= radius,
  };
  const pace = unitPace(config);
  const times = new TravelTimes(
    grid,
    (rough, road) => hopTimeMs(pace, rough ? "rough" : "open", road ? { condition: 100 } : null),
    canCross,
  );
  /** The hexes with a road, as of the last `survey`. */
  let onRoad = new Set<string>();
  let reachable = new Set<string>();
  /** Loads the search with the map as it is now. */
  const survey = (): void => {
    spaces.forEach((id, index) => {
      const ground = terrain[id] as MapTerrain;
      times.terrain[index] = ground;
      times.rough[index] = groundUnder(ground) === "rough" ? 1 : 0;
    });
    times.clearRoads();
    onRoad = new Set();
    roads.forEach(({ from, to }) => {
      times.addRoad(from, to);
      onRoad.add(from).add(to);
    });
    reachable = reachableFrom(spaceId(CENTRE), terrain, [...roads.values()]);
  };
  /** Game milliseconds along a road from its first hex to its last, which is a hold or a town and so open. */
  const roadTime = (road: readonly Hex[], endsAtTown: boolean): number =>
    road.slice(1).reduce((sum, hex, index) => {
      const open = endsAtTown && index === road.length - 2;
      const ground = open ? "open" : groundUnder(terrain[spaceId(hex)] as MapTerrain);
      return sum + hopTimeMs(pace, ground, { condition: 100 });
    }, 0);

  const edgeRingHexes = ring(radius);
  const fromHolds = holdHexes.map((hold, seat) => {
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
    addRoad(toCapital);
    addRoad(toEdge);
    return { toCapital, toEdge };
  });

  if (!process.env.NO_EARLY) {
    survey();
    const uneven = (trips: readonly number[], percent: number): boolean =>
      (Math.max(...trips) - Math.min(...trips)) * 100 > Math.min(...trips) * percent;
    const centre = grid.of(CENTRE);
    const market = holdHexes.map((hold) => times.from(grid.of(hold))[centre] as number);
    // As `measureMap` counts them: from the map edge to the hold, without the last hex.
    const edge = fromHolds.map(({ toEdge }) => roadTime([...toEdge].reverse(), true));
    if (uneven(market, config.map_fair_market_percent) || uneven(edge, config.map_fair_edge_percent)) {
      throw new UnevenTerrain("the holds' roads are too uneven");
    }
  }
  // No town goes on a main road, of any seat (#446). All of them are laid by now.
  const onMainRoad = new Set(
    fromHolds.flatMap(({ toCapital, toEdge }) => [...toCapital, ...toEdge].map((hex) => grid.of(hex))),
  );
  const taken: Hex[] = [];
  const held = new Set([...holdHexes.map((hold) => grid.of(hold))]);
  const range = config.build_range_hexes;
  /** The hexes within the building range of some places: steps of travel, along `extra` as well as the roads so far. */
  const nearTo = (places: readonly number[], extra: readonly number[] = []): Set<number> => {
    const seen = new Set(places);
    let edge = [...places];
    for (let step = 0; step < range; step += 1) {
      const reached: number[] = [];
      for (const from of edge) {
        // A town makes its own hex open.
        const ground = step === 0 ? "open" : (terrain[spaces[from] as string] as MapTerrain);
        for (let way = 6 * from; way < 6 * from + 6; way += 1) {
          const next = grid.around[way] as number;
          if (next < 0 || seen.has(next)) {
            continue;
          }
          const onExtra = extra.some(
            (each, index) =>
              (each === from && (extra[index + 1] === next || extra[index - 1] === next)),
          );
          const a = spaces[from] as string;
          const b = spaces[next] as string;
          const road = onExtra || roads.has(`${a} ${b}`) || roads.has(`${b} ${a}`);
          if (canCross(road, ground, terrain[b] as MapTerrain)) {
            seen.add(next);
            reached.push(next);
          }
        }
      }
      edge = reached;
    }
    return seen;
  };
  /** What could supply a town on a site: the spaces within range of it that a building could go on. */
  const siteAt = (hex: Hex, road: Hex[], time: number): Site => {
    const site: Site = {
      hex,
      at: grid.of(hex),
      road,
      time,
      farms: [],
      hillSpots: [],
      near: nearTo(
        [grid.of(hex)],
        road.map((each) => grid.of(each)),
      ),
      forest: false,
      oreHills: false,
    };
    // The town's own road is laid after it is chosen. A building may share a space with a road, a deposit may not.
    const own = new Set(road.map((each) => grid.of(each)));
    site.near.forEach((index) => {
      const each = hexes[index] as Hex;
      const steps = hexDistance(hex, each);
      const id = spaces[index] as string;
      if (
        steps === 0 ||
        hexDistance(CENTRE, each) <= capitalRadius ||
        held.has(index) ||
        // A space only the town's own road opens up is left out, which is rare.
        !reachable.has(id)
      ) {
        return;
      }
      const beside = [...grid.around.subarray(6 * index, 6 * index + 6)].map((next) => terrain[spaces[next] ?? ""]);
      const supplies = suppliesOf(terrain[id] as MapTerrain, beside);
      if (supplies.farm && steps === 1) {
        site.farms.push(index);
      }
      site.forest ||= supplies.forest;
      if (supplies.hills && !onRoad.has(id) && !own.has(index)) {
        site.hillSpots.push(index);
        site.oreHills ||= supplies.oreHills;
      }
    });
    return site;
  };
  /** The sets that pass `wanted`, or all of them when none does, for the rules to judge. */
  const preferring = (sets: TownSet[], wanted: (set: TownSet) => boolean): TownSet[] => {
    const passing = sets.filter(wanted);
    return passing.length === 0 ? sets : passing;
  };
  const needs = { forest: new Set<number>(), oreHills: new Set<number>(), seats: config.map_access_seats };

  // Starting towns: a fixed number of hexes from their hold, with room for farms near them.
  survey();
  const startSets = holdHexes.map((hold, seat) => {
    const places = hexes.filter(
      (hex) =>
        hexDistance(hold, hex) === config.map_town_distance_hexes &&
        hexDistance(CENTRE, hex) > capitalRadius &&
        !onMainRoad.has(grid.of(hex)) &&
        holdHexes.every((other, index) => index === seat || hexDistance(other, hex) > config.map_town_distance_hexes),
    );
    const roadTo = roadsFrom(
      rng,
      [grid.of(hold)],
      places.map((hex) => grid.of(hex)),
      outside,
    );
    const sites = places.flatMap((hex) => {
      const road = roadTo(grid.of(hex));
      return road === null ? [] : [siteAt(hex, road, roadTime(road, true))];
    });
    return preferring(
      townSets(rng, sites, config.map_towns_per_domain),
      (set) => new Set(set.sites.flatMap((site) => site.farms)).size >= config.map_farm_room,
    );
  });
  const towns = chooseTowns(
    rng,
    startSets,
    config.map_fair_town_percent,
    taken,
    needs,
    "there is no room for every town: raise the spacing or lower the town count",
  );
  const domains: Domain[] = holdHexes.map((hold, seat) => {
    const own = towns[seat] as Site[];
    own.forEach((town) => {
      terrain[spaceId(town.hex)] = "open";
      addRoad(town.road);
    });
    const { toCapital, toEdge } = fromHolds[seat] as (typeof fromHolds)[number];
    const routes = [toCapital, toEdge, ...own.map((town) => town.road)];

    // Starting units stand next to the hold, each on a road, so none is ever walled in. The road does not change the
    // ground there, so a unit may start on a bridge (designer, 2026-12-19).
    const beside = [...new Set(routes.map((route) => spaceId(route[1] as Hex)))];
    const kinds: UnitKind[] = [
      ...Array<UnitKind>(config.map_starting_scouts).fill("scout"),
      ...Array<UnitKind>(config.map_starting_soldiers).fill("soldier"),
      ...Array<UnitKind>(config.map_starting_builders).fill("builder"),
    ];
    const units = kinds.map((kind, index) => ({ kind, space: beside[index % beside.length] as string }));

    return { seat, hold: spaceId(hold), towns: own.map((town) => spaceId(town.hex)), outerTowns: [], units };
  });

  // Outer towns come last: each is joined to its seat's main road, and lies within the travel time limits of its hold.
  // A seat's stretch is what lies beyond the holds and is closer to its hold than to any other.
  const stretches = holdHexes.map((): Hex[] => []);
  for (const hex of hexes.filter((each) => hexDistance(CENTRE, each) > holds.radius)) {
    const distances = holdHexes.map((hold) => hexDistance(hold, hex));
    const nearest = Math.min(...distances);
    const seat = distances.indexOf(nearest);
    if (distances.lastIndexOf(nearest) === seat) {
      stretches[seat]?.push(hex);
    }
  }
  const market = spaceId(CENTRE);
  const capital = hexes.filter((hex) => hexDistance(CENTRE, hex) <= capitalRadius).map(spaceId);
  const shortest = config.map_outer_town_min_minutes * 60_000;
  const longest = config.map_outer_town_max_minutes * 60_000;
  // No hex is crossed faster than open ground along a road, so a hex this far from a hold is past the limit.
  const farthest = Math.floor(longest / hopTimeMs(pace, "open", { condition: 100 }));
  survey();
  // Every road laid so far can shorten the way to an outer town, not only the main road it joins.
  const reach = holdHexes.map((hold) => Float64Array.from(times.from(grid.of(hold))));
  /** The hexes each seat may build on from the start, in a straight line from its hold and starting towns. */
  const nearStart = holdHexes.map((hold, seat) => {
    const homes = [hold, ...(towns[seat] as Site[]).map((town) => town.hex)];
    return new Set(
      hexes.flatMap((hex, index) => (homes.some((home) => hexDistance(home, hex) <= range) ? [index] : [])),
    );
  });
  /** Whether no other seat's hold or starting town is within range of a hex. */
  const aloneBeforeOuter = (index: number, seat: number): boolean =>
    nearStart.every((near, other) => other === seat || !near.has(index));
  /** Whether a hex is out of building range of the seat's own hold and starting towns. */
  const pastStart = (index: number, seat: number): boolean => !(nearStart[seat] as Set<number>).has(index);
  /** A site's hills that no hold or starting town reaches, worked out once for each site. */
  const hillsOf = new Map<Site, number[]>();
  const ownHills = (site: Site, seat: number): number[] => {
    let spots = hillsOf.get(site);
    if (spots === undefined) {
      spots = site.hillSpots.filter((spot) => pastStart(spot, seat) && aloneBeforeOuter(spot, seat));
      hillsOf.set(site, spots);
    }
    return spots;
  };
  /** How many deposits each seat should have hills for near its outer towns. */
  const wantedHills = Math.ceil(
    (config.map_stone_deposits + config.map_ore_deposits + config.map_gold_deposits) / players,
  );
  /** With this set, how many hills the seats so far have to themselves near outer towns, up to what each needs. */
  const hillScore = (set: TownSet, chosen: readonly Site[][]): number => {
    const outerOf = [...chosen, set.sites];
    let sum = 0;
    outerOf.forEach((own, mine) => {
      const seen = new Set<number>();
      for (const site of own) {
        for (const spot of ownHills(site, mine)) {
          if (seen.size === wantedHills) {
            break;
          }
          const hex = hexes[spot] as Hex;
          const shared = outerOf.some(
            (others, other) => other !== mine && others.some((town) => hexDistance(town.hex, hex) <= range),
          );
          if (!shared) {
            seen.add(spot);
          }
        }
      }
      sum += seen.size;
    });
    return sum;
  };
  const outerSets = holdHexes.map((hold, seat) => {
    const main = (fromHolds[seat] as (typeof fromHolds)[number]).toEdge;
    // It joins on dry land, so that its bridge and the main road's never add up to a longer one.
    const joins = main.map((hex) => grid.of(hex)).filter((index) => !wet(index));
    const places = (stretches[seat] as Hex[]).filter(
      // Farther from its hold than the starting towns are.
      (hex) =>
        hexDistance(hold, hex) > config.map_town_distance_hexes &&
        hexDistance(hold, hex) <= farthest &&
        !onMainRoad.has(grid.of(hex)) &&
        taken.every((town) => hexDistance(town, hex) >= TOWN_STEPS),
    );
    // Nor does it pass over water the main road crosses, which would join it there.
    const wetMain = new Set(main.filter(inWater).map((hex) => grid.of(hex)));
    const roadTo = roadsFrom(
      rng,
      joins,
      places.map((hex) => grid.of(hex)),
      { ...outside, mayEnter: (hex) => outside.mayEnter(hex) && !wetMain.has(grid.of(hex)) },
    );
    const sites = places.flatMap((hex) => {
      const road = roadTo(grid.of(hex));
      if (road === null) {
        return [];
      }
      const fromHold = reach[seat] as Float64Array;
      // From whichever hex of the new road before the town is soonest reached.
      const time = Math.min(
        ...road.slice(0, -1).map((each, index) => (fromHold[grid.of(each)] as number) + roadTime(road.slice(index), true)),
      );
      return time < shortest || time > longest ? [] : [siteAt(hex, road, time)];
    });
    return preferring(townSets(rng, sites, config.map_outer_towns_per_domain), (set) =>
      set.sites.some((site) => site.hillSpots.some((spot) => aloneBeforeOuter(spot, seat))),
    );
  });
  chooseTowns(
    rng,
    outerSets,
    config.map_fair_outer_percent,
    taken,
    needs,
    "there is no room for every outer town: widen the outer ring, lower their count or widen their travel time limits",
    hillScore,
  ).forEach((own, seat) => {
    own.forEach((town) => {
      terrain[spaceId(town.hex)] = "open";
      addRoad(town.road);
      domains[seat]?.outerTowns.push(spaceId(town.hex));
    });
  });
  shortenBridges(terrain, [...roads.values()], config.map_bridge_max_hexes);

  const map: Omit<GameMap, "deposits"> = {
    generatorVersion: MAP_GENERATOR_VERSION,
    players,
    radius,
    market,
    capital,
    spaces,
    terrain,
    roads: [...roads.values()],
    roadExits: fromHolds.map(({ toEdge }) => ({
      space: spaceId(toEdge.at(-1) as Hex),
      from: spaceId(toEdge.at(-2) as Hex),
    })),
    domains,
  };
  if (!process.env.NO_MEND) {
    mendCount.hexes += mendHills(rng, map, config);
    mendCount.maps += 1;
  }
  return {
    map: { ...map, deposits: placeDeposits(rng, map, config) },
    mainRoads: fromHolds.map(({ toEdge }) => toEdge.map(spaceId)),
    marketRoads: fromHolds.map(({ toCapital }) => toCapital.map(spaceId)),
  };
}
