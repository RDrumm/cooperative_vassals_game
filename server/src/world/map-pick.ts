/**
 * A game's map: the best of many candidates (#394). Each candidate is built from a seed drawn from the game's, those
 * that break a rule are rejected, and the most even of the rest is kept, the first of equals. When none of the first
 * `map_candidates` passes, more are made until one does, up to `map_candidates_max` (designer, 2026-12-23). So the same
 * seed, player count and settings always give the same map.
 */
import { brokenRules, measureMap, unevenness } from "./map-rules.ts";
import { UnevenTerrain, buildMap } from "./mapgen.ts";
import type { BuiltMap, GameMap } from "./mapgen.ts";
import { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

export interface Picked {
  /** The best candidate that meets every rule, or null when none did. */
  best: BuiltMap | null;
  /** How many candidates were made. */
  tried: number;
  /** How many candidates were built to the end. */
  built: number;
  /** How many candidates met every rule. */
  passed: number;
  /** For each rule broken, by name, how many candidates broke it. */
  broken: Map<string, number>;
  /** Why the first candidate that could not be built was refused. */
  refused: RangeError | null;
}

export function pickMap(seed: number, players: number, config: Ruleset): Picked {
  const seeds = new Rng(seed);
  const picked: Picked = { best: null, tried: 0, built: 0, passed: 0, broken: new Map(), refused: null };
  const count = (name: string): void => {
    picked.broken.set(name, (picked.broken.get(name) ?? 0) + 1);
  };
  let bestScore = Infinity;
  // Past the first `map_candidates`, the first to pass ends the search.
  while (picked.tried < config.map_candidates || (picked.best === null && picked.tried < config.map_candidates_max)) {
    picked.tried += 1;
    let candidate: BuiltMap;
    try {
      candidate = buildMap(seeds.nextInt(2 ** 32), players, config);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      if (error instanceof UnevenTerrain) {
        count("even trips: edge");
      } else {
        picked.refused ??= error;
      }
      continue;
    }
    picked.built += 1;
    const measures = measureMap(candidate, config);
    const broken = brokenRules(measures, config);
    if (broken.length > 0) {
      broken.forEach(count);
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
 * settings under which the holds or towns do not fit, and when no candidate of `map_candidates_max` meets every rule.
 */
export function generateMap(seed: number, players: number, config: Ruleset): GameMap {
  const { best, built, refused, tried } = pickMap(seed, players, config);
  if (best === null) {
    // When no candidate had room for its places, say why; otherwise they were built and broke rules.
    if (built === 0 && refused !== null) {
      throw refused;
    }
    throw new RangeError(`no fair map was found in ${String(tried)} tries`);
  }
  return best.map;
}
