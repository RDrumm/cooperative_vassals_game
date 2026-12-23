/**
 * A game's map: the best of many candidates (#394). Each candidate is built from a seed drawn from the game's, those
 * that break a rule are rejected, and the most even of the rest is kept, the first of equals. So the same seed, player
 * count and settings always give the same map.
 */
import { brokenRules, measureMap, unevenness } from "./map-rules.ts";
import { buildMap } from "./mapgen.ts";
import type { BuiltMap, GameMap } from "./mapgen.ts";
import { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export interface Picked {
  /** The best candidate that meets every rule, or null when none did. */
  best: BuiltMap | null;
  /** How many candidates met every rule. */
  passed: number;
  /** For each rule broken, by name, how many candidates broke it. */
  broken: Map<string, number>;
  /** Why the first candidate that could not be built was refused. */
  refused: RangeError | null;
}

export function pickMap(seed: number, players: number, config: Ruleset): Picked {
  const seeds = new Rng(seed);
  const picked: Picked = { best: null, passed: 0, broken: new Map(), refused: null };
  let bestScore = Infinity;
  for (let count = 0; count < config.map_candidates; count += 1) {
    let candidate: BuiltMap;
    try {
      candidate = buildMap(seeds.nextInt(2 ** 32), players, config);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      picked.refused ??= error;
      continue;
    }
    const measures = measureMap(candidate, config);
    const broken = brokenRules(measures, config);
    if (broken.length > 0) {
      broken.forEach((name) => picked.broken.set(name, (picked.broken.get(name) ?? 0) + 1));
      continue;
    }
    picked.passed += 1;
    const score = unevenness(measures, config);
    if (score < bestScore) {
      bestScore = score;
      picked.best = candidate;
    }
  }
  return picked;
}

/**
 * The map of `players` (4 or 8) for a seed (unsigned 32-bit). Throws a RangeError for a bad player count or seed, for
 * settings under which the holds or towns do not fit, and when no candidate meets every rule.
 */
export function generateMap(seed: number, players: number, config: Ruleset): GameMap {
  const { best, refused } = pickMap(seed, players, config);
  if (best === null) {
    throw refused ?? new RangeError(`none of ${String(config.map_candidates)} maps met every rule`);
  }
  return best.map;
}
