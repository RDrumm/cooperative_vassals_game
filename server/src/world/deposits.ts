/**
 * The marked spaces that resource buildings go on, and the spaces around the towns that the map's resource rules count
 * (#395). A deposit of stone, ore or gold is one space of hills, timber one of forest and fish one of a river or lake.
 */
import { DIRECTIONS, canCross, hexDistance, isPassable, parseSpaceId, spaceId } from "./mapgen.ts";
import type { Domain, GameMap, Hex, MapTerrain } from "./mapgen.ts";
import type { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export const ROCK_KINDS = ["stone", "ore", "gold"] as const;
export type RockKind = (typeof ROCK_KINDS)[number];
/** What a marked space holds: a deposit on hills, timber in forest, or fish in a river or lake. */
export type DepositKind = RockKind | "timber" | "fish";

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

/** Ore lies only in hills beside mountains. */
const holdsOre = (plot: Plot): boolean => plot.terrain === "hills" && plot.beside.includes("mountains");

type Unfinished = Omit<GameMap, "deposits">;

const besideOf = (hex: Hex): string[] => DIRECTIONS.map(([q, r]) => spaceId({ q: hex.q + q, r: hex.r + r }));

const homesOf = (domain: Domain): string[] => [domain.hold, ...domain.towns];

const placesOf = (domain: Domain): string[] => [...homesOf(domain), ...domain.outerTowns];

/** Whether a hex is within `range` of one of `places` in a straight line, as the building rule counts it. */
const within = (hex: Hex, places: readonly Hex[], range: number): boolean =>
  places.some((place) => hexDistance(place, hex) <= range);

/** How many deposits of stone, ore and gold a map aims for. */
export const rockAmount = (config: Ruleset): number =>
  config.map_stone_deposits + config.map_ore_deposits + config.map_gold_deposits;

/** How many hills of its own each seat needs near its outer towns for its share of the deposits. */
export const hillsPerSeat = (config: Ruleset, players: number): number => Math.ceil(rockAmount(config) / players);

/** The plots only one seat can build on, and can walk to, without a road on them: where a marked space may be. */
function soleOwned(map: Unfinished, range: number): Plot[] {
  return plots({ ...map, deposits: {} }, range).filter(
    (plot) => !plot.onRoad && plot.inRangeOf.length === 1 && plot.walkedBy.length === 1,
  );
}

/** Turns plots of `open` into `kind` until `missing` are added, beside the first of `next` there is any of. */
function grow(
  rng: Rng,
  map: Unfinished,
  kind: "forest" | "hills",
  open: readonly Plot[],
  missing: number,
  next: readonly MapTerrain[],
): void {
  let left = [...open];
  for (let added = 0; added < missing && left.length > 0; added += 1) {
    const beside = next.map((ground) =>
      left.filter((plot) => besideOf(plot.hex).some((id) => map.terrain[id] === ground)),
    );
    const choices = [...beside, left].find((each) => each.length > 0) as Plot[];
    const plot = choices[rng.nextInt(choices.length)] as Plot;
    map.terrain[plot.id] = kind;
    left = left.filter((each) => each !== plot);
  }
}

/**
 * Adds ground where a seat has too little of its own for its marked spaces (designer, 2026-12-28): forest for the timber
 * near its hold and starting towns, on open ground, and hills for the deposits near its outer towns, on open ground or
 * forest. They grow from forest, and from mountains or hills, where there are any. Roads and the spaces next to a town
 * stay as they are. Forest and hills are as passable as what they replace, so no way across the map opens or closes.
 */
export function mendGround(rng: Rng, map: Unfinished, config: Ruleset): void {
  const range = config.build_range_hexes;
  const homes = map.domains.flatMap(homesOf).map(parseSpaceId);
  const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]).map(parseSpaceId);
  const settled = map.domains.flatMap(placesOf).map(parseSpaceId);
  const sole = soleOwned(map, range);
  const stepsFrom = stepsOn(map);
  map.domains.forEach((domain, seat) => {
    const walked = stepsFrom(homesOf(domain), range);
    const own = sole.filter((plot) => plot.inRangeOf[0] === seat && walked.has(plot.id));
    const open = own.filter((plot) => plot.terrain === "open" && !within(plot.hex, settled, 1));
    const have = own.filter((plot) => plot.terrain === "forest").length;
    grow(rng, map, "forest", open, config.map_start_timber_spots - have, ["forest"]);
  });
  const farther = sole.filter((plot) => !within(plot.hex, homes, range));
  map.domains.forEach((_, seat) => {
    const own = farther.filter((plot) => plot.inRangeOf[0] === seat);
    const open = own.filter((plot) => plot.terrain !== "hills" && !within(plot.hex, towns, 1));
    const have = own.filter((plot) => plot.terrain === "hills").length;
    grow(rng, map, "hills", open, hillsPerSeat(config, map.players) - have, ["mountains", "hills"]);
  });
}

/** What the farm spaces next to each seat's towns count for in its worth. */
export function farmWorth(map: Unfinished, all: readonly Plot[], config: Ruleset): number[] {
  const stepsFrom = stepsOn(map);
  return map.domains.map((domain, seat) => {
    const besideTowns = stepsFrom([...domain.towns, ...domain.outerTowns], 1);
    const farms = all.filter((plot) => plot.terrain === "open" && plot.owner === seat && besideTowns.has(plot.id));
    return farms.length * config.map_worth_farm;
  });
}

/** What one marked space counts for in the worth of the seat that can build on it. */
export function worthOf(kind: DepositKind, config: Ruleset): number {
  if (kind === "timber") {
    return config.map_worth_timber;
  }
  return kind === "fish" ? config.map_worth_fish : config.map_worth_deposit;
}

/** A river or lake space that only one seat could put a fishery on. */
interface Water {
  id: string;
  hex: Hex;
  seat: number;
  atStart: boolean;
  atOuter: boolean;
}

/**
 * The river and lake spaces that only one seat may build on, and to which it can walk: a space beside the water, for the
 * Builder to stand on, is a step less than the range from its hold or a town (designer, 2026-12-28). Not under a bridge.
 */
function fishingWaters(map: Unfinished, range: number): Water[] {
  const stepsFrom = stepsOn(map);
  const capital = new Set(map.capital);
  const onRoad = new Set(map.roads.flatMap(({ from, to }) => [from, to]));
  const places = map.domains.map((domain) => placesOf(domain).map(parseSpaceId));
  const start = map.domains.map((domain) => stepsFrom(homesOf(domain), range - 1));
  const outer = map.domains.map((domain) => stepsFrom(domain.outerTowns, range - 1));
  return map.spaces.flatMap((id) => {
    const ground = map.terrain[id];
    if ((ground !== "river" && ground !== "lake") || capital.has(id) || onRoad.has(id)) {
      return [];
    }
    const hex = parseSpaceId(id);
    const seats = places.flatMap((own, seat) => (within(hex, own, range) ? [seat] : []));
    const seat = seats[0];
    if (seats.length !== 1 || seat === undefined) {
      return [];
    }
    const banks = besideOf(hex).filter((bank) => {
      const land = map.terrain[bank];
      return land !== undefined && isPassable(land);
    });
    const atStart = banks.some((bank) => (start[seat] as Map<string, number>).has(bank));
    const atOuter = banks.some((bank) => (outer[seat] as Map<string, number>).has(bank));
    return atStart || atOuter ? [{ id, hex, seat, atStart, atOuter }] : [];
  });
}

/**
 * The marked spaces of a finished candidate, by space id. Only one seat can build on each, and it can walk there. First
 * each seat gets its timber and fish, some in reach from the start and the rest near its outer towns. Then the deposits
 * go out one at a time, each to the seat with the least worth so far, near its outer towns and out of reach of every hold
 * and starting town. Where that seat has no hills left, the others stop once they would be too far ahead of it, so a map
 * can end below its amounts.
 */
export function placeDeposits(rng: Rng, map: Unfinished, config: Ruleset): Record<string, DepositKind> {
  const range = config.build_range_hexes;
  const all = plots({ ...map, deposits: {} }, range);
  const homes = map.domains.flatMap(homesOf).map(parseSpaceId);
  const free = all.filter((plot) => !plot.onRoad && plot.inRangeOf.length === 1);
  const worth = farmWorth(map, all, config);
  const deposits = new Map<string, DepositKind>();
  const draw = <T>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;
  const mark = (seat: number, id: string, kind: DepositKind): void => {
    deposits.set(id, kind);
    worth[seat] = (worth[seat] as number) + worthOf(kind, config);
  };

  const stepsFrom = stepsOn(map);
  const waters = fishingWaters(map, range);
  map.domains.forEach((domain, seat) => {
    const home = homesOf(domain).map(parseSpaceId);
    const walked = stepsFrom(homesOf(domain), range);
    const outer = stepsFrom(domain.outerTowns, range);
    const forest = free.filter((plot) => plot.terrain === "forest" && plot.inRangeOf[0] === seat);
    const water = waters.filter((each) => each.seat === seat);
    const fill = (
      kind: "timber" | "fish",
      atStart: readonly { id: string; hex: Hex }[],
      farther: readonly { id: string; hex: Hex }[],
      first: number,
      amount: number,
    ): void => {
      let placed = 0;
      for (const [spots, until] of [[atStart, first], [farther, amount], [atStart, amount]] as const) {
        while (placed < until) {
          const open = spots.filter((each) => !deposits.has(each.id));
          if (open.length === 0) {
            break;
          }
          // Spread out where there is room.
          const apart = open.filter(({ hex }) => besideOf(hex).every((id) => !deposits.has(id)));
          mark(seat, draw(apart.length > 0 ? apart : open).id, kind);
          placed += 1;
        }
      }
    };
    fill(
      "timber",
      forest.filter((plot) => walked.has(plot.id)),
      forest.filter((plot) => outer.has(plot.id) && !within(plot.hex, home, range)),
      config.map_start_timber_spots,
      config.map_timber_spots,
    );
    fill(
      "fish",
      water.filter((each) => each.atStart),
      water.filter((each) => each.atOuter && !within(each.hex, home, range)),
      config.map_start_fish_spots,
      config.map_fish_spots,
    );
  });

  const hills = free.filter(
    (plot) => plot.terrain === "hills" && plot.walkedBy.length === 1 && !within(plot.hex, homes, range),
  );
  const own = map.domains.map((_, seat) => hills.filter((plot) => plot.inRangeOf[0] === seat));
  const left: Record<RockKind, number> = {
    stone: config.map_stone_deposits,
    ore: config.map_ore_deposits,
    gold: config.map_gold_deposits,
  };
  const open = (seat: number, kind: RockKind): Plot[] =>
    (own[seat] as Plot[]).filter((plot) => !deposits.has(plot.id) && (kind !== "ore" || holdsOre(plot)));
  const kindsFor = (seat: number): RockKind[] =>
    ROCK_KINDS.filter((kind) => left[kind] > 0 && open(seat, kind).length > 0);
  for (;;) {
    // Where only ore is left and a seat has no place for it, stone takes its place.
    const able = map.domains
      .map((_, seat) => seat)
      .filter((seat) => kindsFor(seat).length > 0 || (left.ore > 0 && open(seat, "stone").length > 0));
    if (able.length === 0) {
      break;
    }
    const lowest = Math.min(...able.map((seat) => worth[seat] as number));
    const seat = draw(able.filter((each) => worth[each] === lowest));
    const least = Math.min(...worth);
    const ahead = lowest + config.map_worth_deposit - least;
    if (lowest !== least && ahead * 100 > least * config.map_fair_worth_percent) {
      break;
    }
    const kinds = kindsFor(seat);
    if (kinds.length === 0) {
      left.ore -= 1;
      left.stone += 1;
      kinds.push("stone");
    }
    // A kind is as likely as there are still deposits of it to place.
    const kind = draw(kinds.flatMap((each) => Array<RockKind>(left[each]).fill(each)));
    // Stone and gold leave the hills beside mountains to ore while there are others.
    const spots = open(seat, kind);
    const others = kind === "ore" ? [] : spots.filter((plot) => !holdsOre(plot));
    mark(seat, draw(others.length > 0 ? others : spots).id, kind);
    left[kind] -= 1;
  }
  return Object.fromEntries(map.spaces.flatMap((id) => (deposits.has(id) ? [[id, deposits.get(id) as DepositKind]] : [])));
}
