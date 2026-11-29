/** The ruleset: tunable numbers, resolved once and stored on the game at creation (architecture A4). */

export interface Ruleset {
  /**
   * Bumped whenever the default numbers or the settings change. A game keeps the values it was created with, but one
   * that lacks a newer setting cannot be loaded: version 1 games are not supported (designer, 2026-11-29, #197).
   */
  version: number;
  /** Game seconds a bearer needs per unit of edge length. */
  bearer_seconds_per_length: number;
  bearers_per_seat: number;
  message_max_length: number;
  vision_radius_hops: number;
  /** Game seconds a unit of any kind needs to hop into an open space without a road. */
  unit_seconds_per_hop: number;
  /** Hop time into a rough space, as a percentage of the time into an open one (100 or more). */
  rough_terrain_time_percent: number;
  /** Hop time along an undamaged road, as a percentage of the time without a road (1 to 100). */
  road_time_percent: number;
}

/**
 * Placeholder numbers until the designer tunes them.
 * Remove when: set at playtest (OQ-12, OQ-19, vision range MH-03; unit speed, rough-terrain and road numbers).
 */
export const DEFAULT_RULESET: Readonly<Ruleset> = {
  version: 2,
  bearer_seconds_per_length: 60,
  bearers_per_seat: 2,
  message_max_length: 280,
  vision_radius_hops: 2,
  unit_seconds_per_hop: 600,
  rough_terrain_time_percent: 200,
  road_time_percent: 50,
};

const KEYS = Object.keys(DEFAULT_RULESET) as (keyof Ruleset)[];

export class RulesetError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid ruleset: ${problems.join("; ")}`);
    this.name = "RulesetError";
    this.problems = problems;
  }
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
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
      problems.push(`${key} must be a whole number from 1 to 1000000`);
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
  if (problems.length > 0) {
    throw new RulesetError(problems);
  }
  return record as unknown as Ruleset;
}

/** The defaults with `overrides` applied, validated. */
export function resolveRuleset(overrides: Partial<Ruleset> = {}): Ruleset {
  return parseRuleset({ ...DEFAULT_RULESET, ...overrides });
}
