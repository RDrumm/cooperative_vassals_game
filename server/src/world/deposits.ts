/**
 * Resource deposits and the spaces a player could build on (#395). A deposit of stone, ore or gold is one space of
 * hills, on top of the terrain.
 *
 * PROVISIONAL: the measuring stage of #395. `GameMap.deposits` is not yet a space -> kind list sent with the terrain,
 * and `READING` and `PLACEMENT` only exist to measure the other readings of the rules; both go before the pull request.
 */
import { DIRECTIONS, canCross, hexDistance, parseSpaceId, suppliesOf } from "./mapgen.ts";
import type { GameMap, Hex, MapTerrain } from "./mapgen.ts";
import type { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export const DEPOSIT_KINDS = ["stone", "ore", "gold"] as const;
export type DepositKind = (typeof DEPOSIT_KINDS)[number];

export interface Deposit {
  space: string;
  kind: DepositKind;
}

export const READING = {
  /** The hold counts for "near", as the towns do. */
  hold: false,
  /** Only spaces closer to the seat than to any other count. */
  closer: false,
  /** A space with a road counts, as a building may stand on one. */
  roads: false,
  /** A space no unit can get to counts too. */
  unreachable: false,
};

export const PLACEMENT = { helps: true };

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
      const next = `${String(hex.q + q)},${String(hex.r + r)}`;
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
  /** The seats with a hold, a town or a reserved outer town within range. */
  inRangeOf: number[];
  /** The one seat that is closer than every other, or -1. */
  owner: number;
}

/** Every space a building could go on: not in the capital, no hold, town or road, and within reach of a unit. */
export function plots(map: GameMap, range: number): Plot[] {
  const used = new Set([
    ...map.capital,
    ...map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]),
    ...(READING.roads ? [] : map.roads.flatMap(({ from, to }) => [from, to])),
  ]);
  const reachable = reachableFrom(map.market, map.terrain, map.roads);
  const places = map.domains.map((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns].map(parseSpaceId));
  return map.spaces
    .filter((id) => !used.has(id) && (READING.unreachable || reachable.has(id)))
    .map((id) => {
      const hex = parseSpaceId(id);
      const nearest = places.map((own) => Math.min(...own.map((place) => hexDistance(place, hex))));
      const least = Math.min(...nearest);
      return {
        id,
        hex,
        terrain: map.terrain[id] as MapTerrain,
        beside: DIRECTIONS.map(([q, r]) => map.terrain[`${String(hex.q + q)},${String(hex.r + r)}`]),
        inRangeOf: nearest.flatMap((steps, seat) => (steps <= range ? [seat] : [])),
        owner: nearest.indexOf(least) === nearest.lastIndexOf(least) ? nearest.indexOf(least) : -1,
      };
    });
}

/** Whether a space is within range of one of `places`. */
export function inReach(plot: { hex: Hex }, places: readonly Hex[], range: number): boolean {
  return places.some((place) => hexDistance(place, plot.hex) <= range);
}

const DEPOSIT_COUNTS = {
  stone: "map_stone_deposits",
  ore: "map_ore_deposits",
  gold: "map_gold_deposits",
} as const;

/**
 * The deposits of a finished candidate: first what the rules ask for, as far as the ground allows, then the rest of each
 * kind at random, `map_deposit_outer_percent` of them beyond the holds. None is where two players could build.
 */
export function placeDeposits(rng: Rng, map: GameMap, holdRadius: number, config: Ruleset): Deposit[] {
  const range = config.map_near_hexes;
  // No deposit on a road, also under the reading in which a road space counts for farms and forest.
  const onRoad = new Set(map.roads.flatMap(({ from, to }) => [from, to]));
  const hills = plots(map, range).filter(
    (plot) => plot.terrain === "hills" && plot.inRangeOf.length <= 1 && !onRoad.has(plot.id),
  );
  const towns = map.domains.map((domain) => [...domain.towns, ...domain.outerTowns].map(parseSpaceId));
  const outer = map.domains.map((domain) => domain.outerTowns.map(parseSpaceId));
  const holds = map.domains.map((domain) => parseSpaceId(domain.hold));
  const taken = new Set<string>();
  const deposits: Deposit[] = [];
  const served = new Set<number>();
  const fits = (plot: Plot, kind: DepositKind): boolean =>
    !taken.has(plot.id) && (kind !== "ore" || suppliesOf(plot.terrain, plot.beside).oreHills);
  const nearOuter = (plot: Plot, seat: number): boolean => inReach(plot, outer[seat] as Hex[], range);
  const near = (plot: Plot, seat: number): boolean =>
    inReach(plot, towns[seat] as Hex[], range) || (READING.hold && inReach(plot, [holds[seat] as Hex], range));
  const put = (plot: Plot, kind: DepositKind): void => {
    taken.add(plot.id);
    deposits.push({ space: plot.id, kind });
    plot.inRangeOf.filter((seat) => nearOuter(plot, seat)).forEach((seat) => served.add(seat));
  };
  const draw = <T>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;

  // Each kind near enough seats, those that still lack one near an outer town first.
  for (const kind of ["ore", "gold", "stone"] as const) {
    const having = new Set<number>();
    while (having.size < Math.min(config.map_access_seats, map.players)) {
      const open = hills.filter(
        (plot) => fits(plot, kind) && plot.inRangeOf.some((seat) => !having.has(seat) && near(plot, seat)),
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
  // One near an outer town of every seat, of the kind there is least of so far.
  const count = (kind: DepositKind): number => deposits.filter((each) => each.kind === kind).length;
  map.domains.forEach((_, seat) => {
    if (served.has(seat)) {
      return;
    }
    const open = hills.filter((plot) => !taken.has(plot.id) && plot.inRangeOf.includes(seat) && nearOuter(plot, seat));
    if (open.length === 0) {
      return;
    }
    const plot = draw(open);
    const kind = fits(plot, "ore") && count("ore") < count("stone") ? "ore" : "stone";
    put(plot, kind);
  });
  const beyond = (plot: Plot): boolean => hexDistance({ q: 0, r: 0 }, plot.hex) > holdRadius;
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
  return deposits;
}
