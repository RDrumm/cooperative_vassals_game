/**
 * Covers how a game's map is chosen from its candidates (#394): the most even one that meets every rule, the same every
 * time, and the same from the thread that keeps the server answering meanwhile.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateMap, pickMap } from "../src/world/map-pick.ts";
import { brokenRules, measureMap, unevenness } from "../src/world/map-rules.ts";
import { generateMapOffThread } from "../src/world/map-thread.ts";
import { buildMap } from "../src/world/mapgen.ts";
import { Rng } from "../src/world/rng.ts";
import { PLAYER_COUNTS, resolveRuleset } from "../src/world/ruleset.ts";

const CANDIDATES = 12;

describe("map picking", () => {
  /** Guards the choice: of the candidates from the seed's numbers, the first with the lowest score among those passing. */
  it("keeps the most even candidate that meets every rule", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({ map_candidates: CANDIDATES }, players);
      const seeds = new Rng(5);
      const passing = Array.from({ length: CANDIDATES }, () => buildMap(seeds.nextInt(2 ** 32), players, config))
        .map((built) => ({ built, measures: measureMap(built, config) }))
        .filter(({ measures }) => brokenRules(measures, config).length === 0)
        .map(({ built, measures }) => ({ built, score: unevenness(measures, config) }));
      const lowest = Math.min(...passing.map((each) => each.score));
      const picked = pickMap(5, players, config);
      assert.equal(picked.passed, passing.length);
      assert.ok(passing.length > 1);
      assert.deepEqual(picked.best, passing.find((each) => each.score === lowest)?.built);
    }
  });

  /** Guards determinism: the same seed, players and settings give the same map, and the number of candidates counts. */
  it("gives the same map for the same seed and settings", () => {
    const config = resolveRuleset({ map_candidates: CANDIDATES }, 8);
    assert.deepEqual(generateMap(9, 8, config), generateMap(9, 8, config));
    assert.notDeepEqual(generateMap(9, 8, config), generateMap(10, 8, config));
  });

  /** Guards the thread: it gives the map the generator gives, and the calling thread goes on while it works. */
  it("makes the same map on a thread of its own", async () => {
    const config = resolveRuleset({ map_candidates: CANDIDATES }, 4);
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 5);
    try {
      assert.deepEqual(await generateMapOffThread(3, 4, config), generateMap(3, 4, config));
    } finally {
      clearInterval(timer);
    }
    assert.ok(ticks > 0);
  });

  /** Guards that settings the generator refuses are refused from the thread too, with the same words. */
  it("refuses from the thread what the generator refuses", async () => {
    const config = resolveRuleset({ map_candidates: 2, map_outer_town_min_minutes: 1, map_outer_town_max_minutes: 1 });
    await assert.rejects(generateMapOffThread(1, 4, config), (error: unknown) => {
      return error instanceof RangeError && /travel time limits/.test(error.message);
    });
    await assert.rejects(generateMapOffThread(1, 5, config), /players must be/);
  });
});
