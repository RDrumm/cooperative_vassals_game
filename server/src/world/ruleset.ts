/** The ruleset: tunable numbers, resolved once and stored on the game at creation (architecture A4). */

export interface Ruleset {
  /**
   * Bumped whenever the default numbers or the settings change. A game keeps the values it was created with, but one
   * that lacks a newer setting cannot be loaded: games of older versions are not supported (designer, 2026-11-29,
   * #197 and #199).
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
  /** The capital's radius: this, plus one hex for every `map_capital_radius_players_per_hex` players. */
  map_capital_radius_base_hexes: number;
  /** Players needed for each extra hex of capital radius. */
  map_capital_radius_players_per_hex: number;
  /** The outer ring's width past the holds: this, plus one hex for every `map_outer_width_players_per_hex` players. */
  map_outer_width_base_hexes: number;
  /** Players needed for each extra hex of outer ring width. */
  map_outer_width_players_per_hex: number;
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

/**
 * Placeholder numbers until the designer tunes them.
 * Remove when: set at playtest (OQ-12, OQ-19; vision ranges and intel rates, MH-03 and OQ-06; unit and bearer
 * speed, rough-terrain and road numbers; the `map_*` numbers).
 */
export const DEFAULT_RULESET: Readonly<Ruleset> = {
  version: 7,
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
  // Not placeholders: about 10 hexes, 2 towns and one unit of each kind are the designer's (2026-12-14).
  map_hold_spacing_hexes: 10,
  map_towns_per_domain: 2,
  map_starting_scouts: 1,
  map_starting_soldiers: 1,
  map_starting_builders: 1,
  map_capital_radius_base_hexes: 1,
  map_capital_radius_players_per_hex: 4,
  map_outer_width_base_hexes: 3,
  map_outer_width_players_per_hex: 2,
  map_town_distance_hexes: 3,
  map_rough_percent_at_holds: 10,
  map_rough_percent_at_edge: 50,
  map_impassable_percent_at_holds: 3,
  map_impassable_percent_at_edge: 25,
};

const KEYS = Object.keys(DEFAULT_RULESET) as (keyof Ruleset)[];

/** Settings whose whole-number range is not the usual 1 to 1000000. The map ones also bound how big a map can get. */
const RANGES: Partial<Record<keyof Ruleset, readonly [number, number]>> = {
  map_hold_spacing_hexes: [2, 30],
  map_capital_radius_base_hexes: [0, 20],
  map_outer_width_base_hexes: [1, 30],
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

/** Validates an untrusted value (a creation override or a stored JSONB value) and returns a Ruleset. Reports every problem. */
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

/** The defaults with `overrides` applied, validated. */
export function resolveRuleset(overrides: Partial<Ruleset> = {}): Ruleset {
  return parseRuleset({ ...DEFAULT_RULESET, ...overrides });
}
