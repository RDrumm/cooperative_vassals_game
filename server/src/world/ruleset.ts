/** The ruleset: tunable numbers, resolved once and stored on the game at creation (architecture A4). */

/** The game sizes there are (designer, 2026-12-18), smallest first. Each has its own map settings (`MAP_LAYOUTS`). */
export const PLAYER_COUNTS = [4, 8] as const;
export type PlayerCount = (typeof PLAYER_COUNTS)[number];
/** The size of a game when none is asked for. */
export const DEFAULT_PLAYER_COUNT: PlayerCount = 4;
/** For messages: "4 or 8". */
export const PLAYER_COUNTS_TEXT = PLAYER_COUNTS.join(" or ");

export function isPlayerCount(value: unknown): value is PlayerCount {
  return (PLAYER_COUNTS as readonly unknown[]).includes(value);
}

export interface Ruleset {
  /**
   * Bumped whenever the default numbers or the settings change. A game keeps the values it was created with, but one
   * that lacks a newer setting cannot be loaded (designer, 2026-11-29, #197 and #199). The one exception is version 7,
   * which `parseStoredRuleset` upgrades.
   */
  version: number;
  /** Game seconds a bearer needs to hop into an open space without a road; terrain and roads then scale it. */
  bearer_seconds_per_hop: number;
  bearers_per_seat: number;
  message_max_length: number;
  /** How far from its seat's hold a space is in vision. */
  vision_radius_hops: number;
  /** How far from one of its seat's units a space is in vision. */
  unit_vision_radius_hops: number;
  /** Game seconds a scouting Scout needs to raise an open space's intel from empty to full. */
  intel_rise_seconds: number;
  /** Rise time of a rough space, as a percentage of an open one's (100 or more). */
  rough_intel_time_percent: number;
  /** Game seconds a full intel level takes to drain to empty once no Scout is scouting the space. */
  intel_drain_seconds: number;
  /** Game seconds a unit of any kind needs to hop into an open space without a road. */
  unit_seconds_per_hop: number;
  /** Hop time into a rough space, as a percentage of the time into an open one (100 or more). */
  rough_terrain_time_percent: number;
  /** Hop time along an undamaged road, as a percentage of the time without a road (1 to 100). */
  road_time_percent: number;
  /** Game days a seat's account may go without opening the game before it is kicked (MH-13; 3 by default). */
  inactivity_kick_days: number;
  /** Game hours a kick vote stays open before it expires (MH-13). */
  kick_vote_hours: number;
  /** The map (`mapgen.ts`): hex steps wanted between neighbouring holds. */
  map_hold_spacing_hexes: number;
  /** Hex steps from the market to the rim of the capital. */
  map_capital_radius_hexes: number;
  /** Hex steps from the holds to the map edge. */
  map_outer_width_hexes: number;
  /** Towns in each seat's domain. */
  map_towns_per_domain: number;
  /** Hex steps from a hold to each of its towns. */
  map_town_distance_hexes: number;
  /** Chance of rough terrain at the holds' distance; the capital has no rough or impassable terrain. */
  map_rough_percent_at_holds: number;
  /** Chance of rough terrain at the map edge; at least the chance at the holds. */
  map_rough_percent_at_edge: number;
  /** Chance of impassable terrain at the holds' distance. */
  map_impassable_percent_at_holds: number;
  /** Chance of impassable terrain at the map edge; at least the chance at the holds. */
  map_impassable_percent_at_edge: number;
  /** Units each seat starts with, next to its hold. */
  map_starting_scouts: number;
  map_starting_soldiers: number;
  map_starting_builders: number;
}

/** The map settings that differ between the game sizes, tuned by the designer (2026-12-18, `docs/map-tuning.md`). */
const MAP_LAYOUTS = {
  4: { map_hold_spacing_hexes: 8, map_capital_radius_hexes: 1, map_outer_width_hexes: 8 },
  8: { map_hold_spacing_hexes: 6, map_capital_radius_hexes: 4, map_outer_width_hexes: 10 },
} as const satisfies Record<PlayerCount, Partial<Ruleset>>;

/**
 * The defaults of a game of `DEFAULT_PLAYER_COUNT` players; `defaultRuleset` gives those of any size.
 * Placeholder numbers until the designer tunes them.
 * Remove when: set at playtest (OQ-12, OQ-19; vision ranges and intel rates, MH-03 and OQ-06; unit and bearer
 * speed, rough-terrain and road numbers; the terrain odds and town distance of the map).
 */
export const DEFAULT_RULESET: Readonly<Ruleset> = {
  version: 8,
  bearer_seconds_per_hop: 600,
  bearers_per_seat: 2,
  message_max_length: 280,
  vision_radius_hops: 2,
  unit_seconds_per_hop: 600,
  rough_terrain_time_percent: 200,
  road_time_percent: 50,
  unit_vision_radius_hops: 1,
  intel_rise_seconds: 3600,
  rough_intel_time_percent: 200,
  intel_drain_seconds: 7200,
  // Not a placeholder: the designer chose 3 (2026-12-11).
  inactivity_kick_days: 3,
  // Remove when: the designer sets the time a kick vote stays open (MH-13).
  kick_vote_hours: 48,
  ...MAP_LAYOUTS[DEFAULT_PLAYER_COUNT],
  // Not placeholders: 2 towns and one unit of each kind are the designer's (2026-12-14).
  map_towns_per_domain: 2,
  map_starting_scouts: 1,
  map_starting_soldiers: 1,
  map_starting_builders: 1,
  map_town_distance_hexes: 3,
  map_rough_percent_at_holds: 10,
  map_rough_percent_at_edge: 50,
  map_impassable_percent_at_holds: 3,
  map_impassable_percent_at_edge: 25,
};

/** The defaults of a game of `players` players. */
export function defaultRuleset(players: PlayerCount): Ruleset {
  return { ...DEFAULT_RULESET, ...MAP_LAYOUTS[players] };
}

const KEYS = Object.keys(DEFAULT_RULESET) as (keyof Ruleset)[];

/** Settings whose whole-number range is not the usual 1 to 1000000. The map ones also bound how big a map can get. */
const RANGES: Partial<Record<keyof Ruleset, readonly [number, number]>> = {
  map_hold_spacing_hexes: [2, 30],
  map_capital_radius_hexes: [0, 20],
  map_outer_width_hexes: [1, 30],
  map_towns_per_domain: [0, 6],
  map_town_distance_hexes: [2, 10],
  map_rough_percent_at_holds: [0, 100],
  map_rough_percent_at_edge: [0, 100],
  map_impassable_percent_at_holds: [0, 100],
  map_impassable_percent_at_edge: [0, 100],
  map_starting_scouts: [0, 10],
  map_starting_soldiers: [0, 10],
  map_starting_builders: [0, 10],
};

export class RulesetError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid ruleset: ${problems.join("; ")}`);
    this.name = "RulesetError";
    this.problems = problems;
  }
}

/** The rules between the terrain odds; a value that is not a number at all is already reported by its own range. */
function terrainOddsProblems(record: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const odds = (key: keyof Ruleset): number => (typeof record[key] === "number" ? record[key] : 0);
  for (const kind of ["rough", "impassable"] as const) {
    if (odds(`map_${kind}_percent_at_edge`) < odds(`map_${kind}_percent_at_holds`)) {
      problems.push(`map_${kind}_percent_at_edge must be at least map_${kind}_percent_at_holds`);
    }
  }
  for (const where of ["holds", "edge"] as const) {
    if (odds(`map_rough_percent_at_${where}`) + odds(`map_impassable_percent_at_${where}`) > 100) {
      problems.push(`map_rough_percent_at_${where} and map_impassable_percent_at_${where} must total at most 100`);
    }
  }
  return problems;
}

/** Validates an untrusted value (a creation override or an upgraded stored value) and returns a Ruleset. Reports every problem. */
export function parseRuleset(raw: unknown): Ruleset {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new RulesetError(["ruleset must be an object"]);
  }
  const record = raw as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(record)) {
    if (!(KEYS as string[]).includes(key)) {
      problems.push(`unknown setting "${key}"`);
    }
  }
  for (const key of KEYS) {
    const value = record[key];
    const [min, max] = RANGES[key] ?? [1, 1_000_000];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
      problems.push(`${key} must be a whole number from ${String(min)} to ${String(max)}`);
    }
  }
  const road = record["road_time_percent"];
  if (typeof road === "number" && road > 100 && road <= 1_000_000) {
    problems.push("road_time_percent must be at most 100: a road never slows travel");
  }
  const rough = record["rough_terrain_time_percent"];
  if (typeof rough === "number" && Number.isSafeInteger(rough) && rough >= 1 && rough < 100) {
    problems.push("rough_terrain_time_percent must be at least 100: rough ground is never faster than open ground");
  }
  const roughIntel = record["rough_intel_time_percent"];
  if (typeof roughIntel === "number" && Number.isSafeInteger(roughIntel) && roughIntel >= 1 && roughIntel < 100) {
    problems.push(
      "rough_intel_time_percent must be at least 100: rough ground is never scouted faster than open ground",
    );
  }
  problems.push(...terrainOddsProblems(record));
  if (problems.length > 0) {
    throw new RulesetError(problems);
  }
  return record as unknown as Ruleset;
}

/** Settings of version 7 that version 8 replaced, and what took their place. */
const RETIRED_IN_8 = {
  map_capital_radius_base_hexes: "map_capital_radius_hexes",
  map_outer_width_base_hexes: "map_outer_width_hexes",
} as const;

/**
 * Validates the ruleset stored on a game. One of version 7 is brought up to version 8 first, so that games made before
 * #350 still load. Their map is stored and never made again, so the replaced map settings are only carried over, not
 * worked out for the game's size.
 * Remove when: no game of ruleset version 7 is left.
 */
export function parseStoredRuleset(raw: unknown): Ruleset {
  if (typeof raw !== "object" || raw === null || (raw as Record<string, unknown>)["version"] !== 7) {
    return parseRuleset(raw);
  }
  const record: Record<string, unknown> = { ...raw, version: 8 };
  for (const [retired, current] of Object.entries(RETIRED_IN_8)) {
    record[current] = record[retired];
    Reflect.deleteProperty(record, retired);
  }
  Reflect.deleteProperty(record, "map_capital_radius_players_per_hex");
  Reflect.deleteProperty(record, "map_outer_width_players_per_hex");
  return parseRuleset(record);
}

/** The defaults of a game of `players` players with `overrides` applied, validated. */
export function resolveRuleset(
  overrides: Partial<Ruleset> = {},
  players: PlayerCount = DEFAULT_PLAYER_COUNT,
): Ruleset {
  return parseRuleset({ ...defaultRuleset(players), ...overrides });
}
