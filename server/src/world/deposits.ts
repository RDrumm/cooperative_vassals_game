/**
 * Resource deposits, and the spaces around the towns that the map's resource rules count (#395). A deposit of stone, ore
 * or gold is one space of hills, on top of the terrain.
 */
import { DIRECTIONS, canCross, hexDistance, parseSpaceId, spaceId, suppliesOf } from "./mapgen.ts";
import type { GameMap, Hex, MapTerrain } from "./mapgen.ts";
import type { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export const DEPOSIT_KINDS = ["stone", "ore", "gold"] as const;
export type DepositKind = (typeof DEPOSIT_KINDS)[number];

/** The space ids a unit can get to from the market. */
export function reachableFrom(
  market: string,
  terrain: Readonly<Record<string, MapTerrain>>,
  roads: readonly { from: string; to: string }[],
): Set<string> {
  const joined = new Set(roads.flatMap(({ from, to }) => [`${from} ${to}`, `${to} ${from}`]));
  const seen = new Set([market]);
  const queue = [market];
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head] as string;
    const hex = parseSpaceId(at);
    for (const [q, r] of DIRECTIONS) {
      const next = spaceId({ q: hex.q + q, r: hex.r + r });
      const ground = terrain[next];
      if (ground === undefined || seen.has(next)) {
        continue;
      }
      if (canCross(joined.has(`${at} ${next}`), terrain[at] as MapTerrain, ground)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** A space a building could go on, and whose range it is in. */
export interface Plot {
  id: string;
  hex: Hex;
  terrain: MapTerrain;
  beside: (MapTerrain | undefined)[];
  onRoad: boolean;
  /** The seats with a hold, a town or a reserved outer town within the building range. */
  inRangeOf: number[];
  /** The one seat whose hold or town is closer than every other seat's, or -1. */
  owner: number;
}

/**
 * Every space a building could go on: not in the capital, no hold or town, and within reach of a unit. A road may share
 * its space with a building (designer, 2026-12-27). Reserved outer towns count as if claimed.
 */
export function plots(map: GameMap, range: number): Plot[] {
  const used = new Set([
    ...map.capital,
    ...map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]),
  ]);
  const onRoad = new Set(map.roads.flatMap(({ from, to }) => [from, to]));
  const reachable = reachableFrom(map.market, map.terrain, map.roads);
  const places = map.domains.map((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns].map(parseSpaceId));
  return map.spaces
    .filter((id) => !used.has(id) && reachable.has(id))
    .map((id) => {
      const hex = parseSpaceId(id);
      const nearest = places.map((own) => Math.min(...own.map((place) => hexDistance(place, hex))));
      const least = Math.min(...nearest);
      return {
        id,
        hex,
        terrain: map.terrain[id] as MapTerrain,
        beside: DIRECTIONS.map(([q, r]) => map.terrain[spaceId({ q: hex.q + q, r: hex.r + r })]),
        onRoad: onRoad.has(id),
        inRangeOf: nearest.flatMap((steps, seat) => (steps <= range ? [seat] : [])),
        owner: nearest.indexOf(least) === nearest.lastIndexOf(least) ? nearest.indexOf(least) : -1,
      };
    });
}

/** Whether a space is within `range` of one of `places`. */
export function inReach(plot: { hex: Hex }, places: readonly Hex[], range: number): boolean {
  return places.some((place) => hexDistance(place, plot.hex) <= range);
}

const DEPOSIT_COUNTS = {
  stone: "map_stone_deposits",
  ore: "map_ore_deposits",
  gold: "map_gold_deposits",
} as const;

/**
 * The deposits of a finished candidate, by space id. First come those the rules ask for, as far as the ground allows, then
 * each kind is filled up to its amount at random, `map_deposit_outer_percent` of the draws beyond the starting towns. So a
 * kind can end above a small amount, or below a large one when the hills run out. Each is in the building range of exactly
 * one player, and none is on a road.
 */
export function placeDeposits(
  rng: Rng,
  map: Omit<GameMap, "deposits">,
  holdRadius: number,
  config: Ruleset,
): Record<string, DepositKind> {
  const range = config.build_range_hexes;
  const hills = plots({ ...map, deposits: {} }, range).filter(
    (plot) => plot.terrain === "hills" && !plot.onRoad && plot.inRangeOf.length === 1,
  );
  const towns = map.domains.map((domain) => [...domain.towns, ...domain.outerTowns].map(parseSpaceId));
  const outer = map.domains.map((domain) => domain.outerTowns.map(parseSpaceId));
  const deposits = new Map<string, DepositKind>();
  const served = new Set<number>();
  const fits = (plot: Plot, kind: DepositKind): boolean =>
    !deposits.has(plot.id) && (kind !== "ore" || suppliesOf(plot.terrain, plot.beside).oreHills);
  const nearOuter = (plot: Plot, seat: number): boolean => inReach(plot, outer[seat] as Hex[], range);
  const put = (plot: Plot, kind: DepositKind): void => {
    deposits.set(plot.id, kind);
    plot.inRangeOf.filter((seat) => nearOuter(plot, seat)).forEach((seat) => served.add(seat));
  };
  const draw = <T>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;

  // Each kind near enough seats, those that still lack a deposit near an outer town first. Ore has the fewest places.
  for (const kind of ["ore", "gold", "stone"] as const) {
    const having = new Set<number>();
    while (having.size < Math.min(config.map_access_seats, map.players)) {
      const open = hills.filter(
        (plot) =>
          fits(plot, kind) &&
          plot.inRangeOf.some((seat) => !having.has(seat) && inReach(plot, towns[seat] as Hex[], range)),
      );
      if (open.length === 0) {
        break;
      }
      const lacking = open.filter((plot) => plot.inRangeOf.some((seat) => !served.has(seat) && nearOuter(plot, seat)));
      const atOuter = open.filter((plot) => plot.inRangeOf.some((seat) => nearOuter(plot, seat)));
      const plot = draw(lacking.length > 0 ? lacking : atOuter.length > 0 ? atOuter : open);
      put(plot, kind);
      plot.inRangeOf.forEach((seat) => having.add(seat));
    }
  }
  // One near an outer town of every seat, stone or ore, whichever there is less of so far.
  const count = (kind: DepositKind): number => [...deposits.values()].filter((each) => each === kind).length;
  map.domains.forEach((_, seat) => {
    if (served.has(seat)) {
      return;
    }
    const open = hills.filter(
      (plot) => !deposits.has(plot.id) && plot.inRangeOf.includes(seat) && nearOuter(plot, seat),
    );
    if (open.length === 0) {
      return;
    }
    const plot = draw(open);
    put(plot, fits(plot, "ore") && count("ore") < count("stone") ? "ore" : "stone");
  });
  // The outer ring, for these draws, starts past the starting towns (designer, 2026-12-28).
  const townRing = holdRadius + config.map_town_distance_hexes;
  const beyond = (plot: Plot): boolean => hexDistance({ q: 0, r: 0 }, plot.hex) > townRing;
  for (const kind of ["gold", "ore", "stone"] as const) {
    while (count(kind) < config[DEPOSIT_COUNTS[kind]]) {
      const open = hills.filter((plot) => fits(plot, kind));
      if (open.length === 0) {
        break;
      }
      const out = open.filter(beyond);
      const inner = open.filter((plot) => !beyond(plot));
      const wantOut = rng.nextInt(100) < config.map_deposit_outer_percent;
      put(draw((wantOut && out.length > 0) || inner.length === 0 ? out : inner), kind);
    }
  }
  return Object.fromEntries(map.spaces.flatMap((id) => (deposits.has(id) ? [[id, deposits.get(id) as DepositKind]] : [])));
}
