/**
 * Covers how a game's map is chosen from its candidates (#394): the most even one that meets every rule, the same every
 * time, and the same from the thread that keeps the server answering meanwhile.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateMap, pickMap } from "../src/world/map-pick.ts";
import { brokenRules, measureMap, unevenness } from "../src/world/map-rules.ts";
import { generateMapOffThread } from "../src/world/map-thread.ts";
import { UnevenTerrain, buildMap } from "../src/world/mapgen.ts";
import { Rng } from "../src/world/rng.ts";
import { PLAYER_COUNTS, resolveRuleset } from "../src/world/ruleset.ts";

const CANDIDATES = 12;

describe("map picking", () => {
  /** Guards the choice: of the candidates from the seed's numbers, the first with the lowest score among those passing. */
  it("keeps the most even candidate that meets every rule", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({ map_candidates: CANDIDATES }, players);
      // Without the limit that stops a candidate early; `pickMap` drops those just the same.
      const unjudged = { ...config, map_fair_edge_percent: 1000 };
      const seeds = new Rng(5);
      const passing = Array.from({ length: CANDIDATES }, () => buildMap(seeds.nextInt(2 ** 32), players, unjudged))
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

  /**
   * Guards what happens when none of the first candidates passes (designer, 2026-12-23): more are made and the first to
   * pass is used, the same every time, and without using up the whole allowance.
   */
  it("keeps trying until a candidate passes", () => {
    const config = resolveRuleset({ map_candidates: 1 }, 8);
    // A candidate with no room for its towns does not pass, as for `pickMap`.
    const passes = (seed: number): boolean => {
      try {
        return brokenRules(measureMap(buildMap(seed, 8, config), config), config).length === 0;
      } catch (error) {
        assert.ok(error instanceof RangeError);
        return false;
      }
    };
    let checked = 0;
    for (let seed = 0; checked < 3; seed += 1) {
      const numbers = new Rng(seed);
      const first = numbers.nextInt(2 ** 32);
      if (passes(first)) {
        continue;
      }
      checked += 1;
      let next = numbers.nextInt(2 ** 32);
      let tried = 2;
      for (; !passes(next); tried += 1) {
        next = numbers.nextInt(2 ** 32);
      }
      const picked = pickMap(seed, 8, config);
      assert.equal(picked.tried, tried);
      assert.equal(picked.passed, 1);
      assert.deepEqual(picked.best, buildMap(next, 8, config));
      assert.deepEqual(generateMap(seed, 8, config), buildMap(next, 8, config).map);
    }
  });

  /**
   * Guards the early stop: a candidate with too uneven roads to the map edge is given up while it is built, and counts
   * as breaking that rule, not as settings that do not fit.
   */
  it("stops a candidate whose roads to the map edge are too uneven", () => {
    const config = resolveRuleset({ map_candidates: 2, map_candidates_max: 3, map_fair_edge_percent: 0 }, 8);
    assert.throws(() => buildMap(1, 8, config), UnevenTerrain);
    const picked = pickMap(1, 8, config);
    assert.deepEqual([[...picked.broken], picked.refused], [[["even trips: edge", 3]], null]);
  });

  /** Guards that a game can be made with no outer towns, near which all deposits lie: it then has none. */
  it("gives a map without outer towns", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({ map_candidates: CANDIDATES, map_outer_towns_per_domain: 0 }, players);
      const kinds = new Set(Object.values(generateMap(1, players, config).deposits));
      assert.ok(kinds.has("timber") && !kinds.has("stone") && !kinds.has("ore") && !kinds.has("gold"));
    }
  });

  /** Guards the end of the search: at the most candidates allowed no map is given, and the error says why. */
  it("gives no map when none of the most allowed passes", async () => {
    // None of these candidates has main roads that take every seat exactly as long from the map edge.
    const config = resolveRuleset({ map_candidates: 2, map_candidates_max: 5, map_fair_edge_percent: 0 }, 8);
    const picked = pickMap(1, 8, config);
    assert.deepEqual([picked.tried, picked.passed, picked.best], [5, 0, null]);
    assert.throws(() => generateMap(1, 8, config), { name: "RangeError", message: "no fair map was found in 5 tries" });
    await assert.rejects(generateMapOffThread(1, 8, config), /no fair map was found in 5 tries/);
  });

  /** Guards the order of the two numbers: the most candidates may not be fewer than the first ones. */
  it("refuses fewer candidates at most than at first", () => {
    assert.throws(() => resolveRuleset({ map_candidates: 31, map_candidates_max: 30 }), /map_candidates must be at most/);
  });

  /** Guards a tie: of candidates that score alike, the first made is kept, so a later change of order shows. */
  it("keeps the first of equally even candidates", () => {
    // Flat ground, where many candidates compare exactly alike.
    const config = resolveRuleset({
      map_candidates: CANDIDATES,
      map_forest_percent: 0,
      map_mountain_percent: 0,
      map_hill_group_percent: 0,
      map_lake_percent: 0,
      map_rivers_per_1000_edge_hexes: 0,
      map_outer_towns_per_domain: 0,
      map_stone_deposits: 0,
      map_ore_deposits: 0,
      map_gold_deposits: 0,
    });
    const tied = Array.from({ length: 20 }, (_, seed) => {
      const numbers = new Rng(seed);
      const passing = Array.from({ length: CANDIDATES }, () => buildMap(numbers.nextInt(2 ** 32), 4, config))
        .map((built) => ({ built, measures: measureMap(built, config) }))
        .filter(({ measures }) => brokenRules(measures, config).length === 0)
        .map(({ built, measures }) => ({ built, score: unevenness(measures, config) }));
      const lowest = Math.min(...passing.map((each) => each.score));
      return { seed, best: passing.filter((each) => each.score === lowest) };
    }).find(({ best }) => new Set(best.map((each) => JSON.stringify(each.built))).size > 1);
    assert.ok(tied !== undefined, "no seed gives two best candidates that differ");
    assert.deepEqual(pickMap(tied.seed, 4, config).best, tied.best[0]?.built);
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
    const config = resolveRuleset({ map_candidates: 2, map_outer_town_min_steps: 1, map_outer_town_max_steps: 1 });
    await assert.rejects(generateMapOffThread(1, 4, config), (error: unknown) => {
      return error instanceof RangeError && /travel time limits/.test(error.message);
    });
    await assert.rejects(generateMapOffThread(1, 5, config), /players must be/);
  });
});
