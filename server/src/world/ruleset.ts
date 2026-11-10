/** The ruleset: tunable numbers, resolved once and stored on the game at creation (architecture A4). */

export interface Ruleset {
  /** Bumped whenever the default numbers change; old games keep the version they were created with. */
  version: number;
  /** Game seconds a bearer needs per unit of edge length. */
  bearer_seconds_per_length: number;
  bearers_per_seat: number;
  message_max_length: number;
  vision_radius_hops: number;
}

/** Placeholder numbers until the designer tunes them. Remove when: set at playtest (OQ-12, OQ-19, vision range MH-03). */
export const DEFAULT_RULESET: Readonly<Ruleset> = {
  version: 1,
  bearer_seconds_per_length: 60,
  bearers_per_seat: 2,
  message_max_length: 280,
  vision_radius_hops: 2,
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
  if (problems.length > 0) {
    throw new RulesetError(problems);
  }
  return record as unknown as Ruleset;
}

/** The defaults with `overrides` applied, validated. */
export function resolveRuleset(overrides: Partial<Ruleset> = {}): Ruleset {
  return parseRuleset({ ...DEFAULT_RULESET, ...overrides });
}
