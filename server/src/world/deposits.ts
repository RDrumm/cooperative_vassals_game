/**
 * Resource deposits, and the spaces around the towns that the map's resource rules count (#395). A deposit of stone, ore
 * or gold is one space of hills, on top of the terrain.
 */
import { DIRECTIONS, canCross, hexDistance, parseSpaceId, spaceId, suppliesOf } from "./mapgen.ts";
import type { GameMap, Hex, MapTerrain } from "./mapgen.ts";
import type { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export const DEPOSIT_KINDS = ["stone", "ore", "gold"] as const;
export type RockKind = (typeof DEPOSIT_KINDS)[number];
/** What a marked space holds: a deposit on hills, or timber, the only forest a lumber camp can go on. */
export type DepositKind = RockKind | "timber";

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

/**
 * How many steps of travel each space is from the nearest of some places, for the spaces within `range` steps. A step
 * onto or off mountains, a river or a lake needs a road, as it does for units (designer, 2026-12-28).
 */
export type StepsFrom = (places: readonly string[], range: number) => Map<string, number>;

export function stepsOn(map: Pick<GameMap, "terrain" | "roads">): StepsFrom {
  const joined = new Set(map.roads.flatMap(({ from, to }) => [`${from} ${to}`, `${to} ${from}`]));
  return (places, range) => {
    const steps = new Map(places.map((id) => [id, 0]));
    let edge = [...places];
    for (let step = 1; step <= range; step += 1) {
      const reached: string[] = [];
      for (const at of edge) {
        const hex = parseSpaceId(at);
        for (const [q, r] of DIRECTIONS) {
          const next = spaceId({ q: hex.q + q, r: hex.r + r });
          const ground = map.terrain[next];
          if (
            ground !== undefined &&
            !steps.has(next) &&
            canCross(joined.has(`${at} ${next}`), map.terrain[at] as MapTerrain, ground)
          ) {
            steps.set(next, step);
            reached.push(next);
          }
        }
      }
      edge = reached;
    }
    return steps;
  };
}

/** A space a building could go on, and whose range it is in. */
export interface Plot {
  id: string;
  hex: Hex;
  terrain: MapTerrain;
  beside: (MapTerrain | undefined)[];
  onRoad: boolean;
  /** The seats that may build here: with a hold, a town or a reserved outer town within the range in a straight line. */
  inRangeOf: number[];
  /** The seats that get here from a hold or town of theirs in as many steps of travel as the building range. */
  walkedBy: number[];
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
  const stepsFrom = stepsOn(map);
  const own = map.domains.map((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]);
  const places = own.map((ids) => ids.map(parseSpaceId));
  const walks = own.map((ids) => stepsFrom(ids, range));
  return map.spaces
    .filter((id) => !used.has(id) && reachable.has(id))
    .map((id) => {
      const hex = parseSpaceId(id);
      const nearest = places.map((mine) => Math.min(...mine.map((place) => hexDistance(place, hex))));
      const least = Math.min(...nearest);
      return {
        id,
        hex,
        terrain: map.terrain[id] as MapTerrain,
        beside: DIRECTIONS.map(([q, r]) => map.terrain[spaceId({ q: hex.q + q, r: hex.r + r })]),
        onRoad: onRoad.has(id),
        inRangeOf: nearest.flatMap((steps, seat) => (steps <= range ? [seat] : [])),
        walkedBy: walks.flatMap((steps, seat) => (steps.has(id) ? [seat] : [])),
        owner: nearest.indexOf(least) === nearest.lastIndexOf(least) ? nearest.indexOf(least) : -1,
      };
    });
}

const DEPOSIT_COUNTS = {
  stone: "map_stone_deposits",
  ore: "map_ore_deposits",
  gold: "map_gold_deposits",
} as const;

/**
 * Turns open ground or forest into hills where a seat has too few of its own near its outer towns to hold its share of
 * the deposits, beside mountains or other hills where it can. Roads, and the spaces next to a town, stay as they are.
 * Hills are as passable as what they replace, so no way across the map opens or closes. Returns how many it changed.
 */
export function mendHills(rng: Rng, map: Omit<GameMap, "deposits">, config: Ruleset): number {
  const range = config.build_range_hexes;
  const amount = config.map_stone_deposits + config.map_ore_deposits + config.map_gold_deposits;
  const wanted = Math.ceil(amount / map.players);
  const homes = map.domains.flatMap((domain) => [domain.hold, ...domain.towns]).map(parseSpaceId);
  const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]).map(parseSpaceId);
  const free = plots({ ...map, deposits: {} }, range).filter(
    (plot) =>
      !plot.onRoad &&
      plot.inRangeOf.length === 1 &&
      plot.walkedBy.length === 1 &&
      homes.every((home) => hexDistance(home, plot.hex) > range),
  );
  let changed = 0;
  map.domains.forEach((_, seat) => {
    const own = free.filter((plot) => plot.inRangeOf[0] === seat);
    let hills = own.filter((plot) => plot.terrain === "hills").length;
    let open = own.filter(
      (plot) => plot.terrain !== "hills" && towns.every((town) => hexDistance(town, plot.hex) > 1),
    );
    while (hills < wanted && open.length > 0) {
      const beside = (kind: MapTerrain): Plot[] =>
        open.filter((plot) =>
          DIRECTIONS.some(([q, r]) => map.terrain[spaceId({ q: plot.hex.q + q, r: plot.hex.r + r })] === kind),
        );
      const choices = [beside("mountains"), beside("hills"), open].find((each) => each.length > 0) as Plot[];
      const plot = choices[rng.nextInt(choices.length)] as Plot;
      map.terrain[plot.id] = "hills";
      open = open.filter((each) => each !== plot);
      hills += 1;
      changed += 1;
    }
  });
  return changed;
}

/** What a deposit and a farm, fishery or forest space count for in a seat's total, and how far totals may differ. */
export const DEPOSIT_WORTH = 100;
export const SPACE_WORTH = 5;
export const TIMBER_WORTH = 25;
/** How many timber spots each seat gets, and how many of them in reach of its hold and starting towns. */
export const TIMBER_SPOTS = 4;
export const TIMBER_AT_START = 2;
export const EVEN_PERCENT = 25;
/** The least share of its deposit amounts a map must have. */
export const ENOUGH_PERCENT = 85;

/** For each seat, the farm and fishery spaces it could build on near its hold and towns; a space counts once. */
export function terrainWorth(map: Omit<GameMap, "deposits">, all: readonly Plot[]): number[] {
  const stepsFrom = stepsOn(map);
  return map.domains.map((domain, seat) => {
    const besideTowns = stepsFrom([...domain.towns, ...domain.outerTowns], 1);
    const usable = all.filter((plot) => {
      if (plot.owner !== seat || !plot.walkedBy.includes(seat) || plot.terrain === "hills") {
        return false;
      }
      const bank = plot.beside.some((ground) => ground === "river" || ground === "lake");
      const land = plot.terrain === "open" || plot.terrain === "forest";
      return (land && bank) || (plot.terrain === "open" && besideTowns.has(plot.id));
    });
    return usable.length * SPACE_WORTH;
  });
}

/**
 * The deposits of a finished candidate, by space id. Every one is near an outer town and out of reach of every hold and
 * starting town. Each goes to the seat with the least in reach so far, so that the totals stay even; where a seat has no
 * hills left, the others stop once they would be too far ahead of it. So a map can end below its amounts.
 */
export function placeDeposits(
  rng: Rng,
  map: Omit<GameMap, "deposits">,
  config: Ruleset,
): Record<string, DepositKind> {
  const range = config.build_range_hexes;
  const all = plots({ ...map, deposits: {} }, range);
  const homes = map.domains.flatMap((domain) => [domain.hold, ...domain.towns]).map(parseSpaceId);
  const hills = all.filter(
    (plot) =>
      plot.terrain === "hills" && !plot.onRoad && plot.inRangeOf.length === 1 &&
      plot.walkedBy.length === 1 &&
      homes.every((home) => hexDistance(home, plot.hex) > range),
  );
  const own = map.domains.map((_, seat) => hills.filter((plot) => plot.inRangeOf[0] === seat));
  const worth = terrainWorth(map, all);
  const left: Record<RockKind, number> = {
    stone: config.map_stone_deposits,
    ore: config.map_ore_deposits,
    gold: config.map_gold_deposits,
  };
  const deposits = new Map<string, DepositKind>();
  const open = (seat: number, kind: RockKind): Plot[] =>
    (own[seat] as Plot[]).filter(
      (plot) => !deposits.has(plot.id) && (kind !== "ore" || suppliesOf(plot.terrain, plot.beside).oreHills),
    );
  const draw = <T>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;
  const put = (seat: number, kind: RockKind): void => {
    // Stone and gold leave the hills beside mountains to ore while there are others.
    const spots = open(seat, kind);
    const others = spots.filter((plot) => !suppliesOf(plot.terrain, plot.beside).oreHills);
    deposits.set(draw(kind === "ore" || others.length === 0 ? spots : others).id, kind);
    worth[seat] = (worth[seat] as number) + DEPOSIT_WORTH;
    left[kind] -= 1;
  };
  const poorest = (seats: readonly number[]): number => {
    const least = Math.min(...seats.map((seat) => worth[seat] as number));
    return draw(seats.filter((seat) => worth[seat] === least));
  };
  const seats = map.domains.map((_, seat) => seat);

  // Timber first: as many spots for each seat as the forest allows, some of them in reach from the start.
  const stepsFrom = stepsOn(map);
  map.domains.forEach((domain, seat) => {
    const home = [domain.hold, ...domain.towns];
    const walked = stepsFrom(home, range);
    const outer = stepsFrom(domain.outerTowns, range);
    const forest = all.filter(
      (plot) =>
        plot.terrain === "forest" && !plot.onRoad && plot.inRangeOf.length === 1 && plot.inRangeOf[0] === seat,
    );
    const near = (plot: Plot): boolean => home.some((id) => hexDistance(parseSpaceId(id), plot.hex) <= range);
    const atStart = forest.filter((plot) => walked.has(plot.id));
    const farther = forest.filter((plot) => outer.has(plot.id) && !near(plot));
    let placed = 0;
    const fill = (spots: readonly Plot[], until: number): void => {
      while (placed < until) {
        const free = spots.filter((plot) => !deposits.has(plot.id));
        if (free.length === 0) {
          return;
        }
        // Spread out where the forest is large enough.
        const apart = free.filter((plot) =>
          DIRECTIONS.every(([q, r]) => !deposits.has(spaceId({ q: plot.hex.q + q, r: plot.hex.r + r }))),
        );
        deposits.set(draw(apart.length > 0 ? apart : free).id, "timber");
        worth[seat] = (worth[seat] as number) + TIMBER_WORTH;
        placed += 1;
      }
    };
    fill(atStart, TIMBER_AT_START);
    fill(farther, TIMBER_SPOTS);
    fill(atStart, TIMBER_SPOTS);
  });
  // Each kind near enough seats. Ore has the fewest places.
  for (const kind of ["ore", "gold", "stone"] as const) {
    const having = new Set<number>();
    while (having.size < Math.min(config.map_access_seats, map.players)) {
      const able = seats.filter((seat) => !having.has(seat) && open(seat, kind).length > 0);
      if (able.length === 0) {
        break;
      }
      const seat = poorest(able);
      put(seat, kind);
      having.add(seat);
    }
  }
  for (;;) {
    const kindsFor = (seat: number): RockKind[] => {
      const kinds = DEPOSIT_KINDS.filter((kind) => left[kind] > 0 && open(seat, kind).length > 0);
      // Where only ore is left and there is no place for it, stone takes its place.
      return kinds.length === 0 && left.ore > 0 && open(seat, "stone").length > 0 ? ["stone"] : kinds;
    };
    const able = seats.filter((seat) => kindsFor(seat).length > 0);
    if (able.length === 0) {
      break;
    }
    const seat = poorest(able);
    const least = Math.min(...worth);
    const after = (worth[seat] as number) + DEPOSIT_WORTH;
    if (worth[seat] !== least && (after - least) * 100 > least * EVEN_PERCENT) {
      break;
    }
    // A kind is as likely as there are still deposits of it to place.
    const kinds = kindsFor(seat);
    if (kinds.every((kind) => left[kind] === 0)) {
      left.ore -= 1;
      left.stone += 1;
    }
    put(seat, draw(kinds.flatMap((kind) => Array<RockKind>(left[kind]).fill(kind))));
  }
  return Object.fromEntries(map.spaces.flatMap((id) => (deposits.has(id) ? [[id, deposits.get(id) as DepositKind]] : [])));
}
