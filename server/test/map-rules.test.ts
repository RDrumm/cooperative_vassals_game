/**
 * Covers the rules every map meets and the score the best is picked by (#394): that each rule rejects what it should, and
 * that few candidates break the town rules. That games' maps meet each rule over many seeds is in `map-rules.maps.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAP_RULES, brokenRules, measureMap, unevenness } from "../src/world/map-rules.ts";
import type { MapMeasures } from "../src/world/map-rules.ts";
import { buildMap, spaceId } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import { NO_MARKS, built } from "./fixtures/mapgen.ts";

const MINUTE = 60_000;
/** Four seats alike in everything, which every rule accepts. */
function evenMeasures(): MapMeasures {
  const four = <T>(value: T): T[] => [value, value, value, value];
  return {
    market: four(30 * MINUTE),
    towns: four(40 * MINUTE),
    outer: four(100 * MINUTE),
    edge: four(40 * MINUTE),
    outerTrips: four([50 * MINUTE, 50 * MINUTE]),
    townGap: four(3),
    townsOnMainRoad: four(0),
    farmRoom: four(4),
    worth: four(800),
    startTimber: four(2),
    deposits: 21,
  };
}

describe("map rules", () => {
  /**
   * Guards that towns are placed for even trips, not at random and left for the choice to sort out (#394): few
   * candidates fail the town rules, or what depends on the towns' surroundings. Random towns met the market and town limits on 17% of 4-player maps and 1.6% of
   * 8-player ones.
   */
  it("places towns so that few candidates break their limits", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      // Without the limit that ends a candidate early, which would hide what else is wrong with it.
      const unjudged = { ...config, map_fair_edge_percent: 1000 };
      const broken = new Map<string, number>();
      for (const [, candidate] of built(60, players === 4 ? 95 : 90, (seed) => buildMap(seed, players, unjudged))) {
        for (const name of brokenRules(measureMap(candidate, config), config)) {
          broken.set(name, (broken.get(name) ?? 0) + 1);
        }
      }
      for (const name of [
        "even trips: towns",
        "even trips: outer",
        "outer town travel times",
        "towns apart",
        "towns off main roads",
        "farm room",
        "enough deposits",
        "even resources",
      ]) {
        assert.ok((broken.get(name) ?? 0) <= 9, `${String(players)} players, ${name}: ${String(broken.get(name))} of 60`);
      }
    }
  });

  /** Guards each rule on its own: a spread exactly at its limit passes, a millisecond or a hex past it is named. */
  it("rejects what is past a limit and only that", () => {
    const config = defaultRuleset(4);
    assert.deepEqual(brokenRules(evenMeasures(), config), []);
    const broken = (change: (measures: MapMeasures) => void): string[] => {
      const measures = evenMeasures();
      change(measures);
      return brokenRules(measures, config);
    };
    for (const [measure, percent] of [["towns", 35], ["outer", 50], ["edge", 80]] as const) {
      const limit = (evenMeasures()[measure][0] as number) * (1 + percent / 100);
      assert.deepEqual(broken((m) => (m[measure][2] = limit)), []);
      assert.deepEqual(broken((m) => (m[measure][2] = limit + 1)), [`even trips: ${measure}`]);
    }
    // The market trip only counts in the score (designer, 2026-12-28).
    assert.deepEqual(broken((m) => (m.market[2] = 300 * MINUTE)), []);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE, 60 * MINUTE])), []);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE - 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [60 * MINUTE + 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.townGap[2] = 3)), []);
    assert.deepEqual(broken((m) => (m.townGap[2] = 2)), ["towns apart"]);
    assert.deepEqual(broken((m) => (m.townsOnMainRoad[2] = 1)), ["towns off main roads"]);
    assert.deepEqual(broken((m) => (m.farmRoom[3] = 1)), []);
    assert.deepEqual(broken((m) => (m.farmRoom[3] = 0)), ["farm room"]);
    assert.deepEqual(broken((m) => (m.startTimber[3] = 1)), ["timber at the start"]);
    assert.deepEqual(broken((m) => (m.worth[1] = 1000)), []);
    assert.deepEqual(broken((m) => (m.worth[1] = 1001)), ["even resources"]);
    // 85% of 21 is 17.85.
    assert.deepEqual(broken((m) => (m.deposits = 18)), []);
    assert.deepEqual(broken((m) => (m.deposits = 17)), ["enough deposits"]);
    assert.equal(MAP_RULES.length, 10);
  });

  /** Guards that a game with no towns of a kind is not asked for what would be near them. */
  it("asks nothing of towns that are not there", () => {
    const config = resolveRuleset({ map_towns_per_domain: 0, map_outer_towns_per_domain: 0, ...NO_MARKS });
    const built = buildMap(1, 4, config);
    const names = brokenRules(measureMap(built, config), config);
    assert.ok(names.every((name) => name.startsWith("even trips: ")), names.join(", "));
  });

  /**
   * Guards what the measures count, on a row of hexes with known answers: the trips, the edge trip along the main road,
   * farm room next to the starting towns only, the timber in reach at the start, and what the marked spaces and farm spaces
   * near the towns are worth in all.
   */
  it("measures a small map as worked out by hand", () => {
    const places = Array.from({ length: 14 }, (_, index) => ({ q: index - 8, r: 0 }));
    const kinds: Partial<Record<number, MapTerrain>> = { [-6]: "mountains", [-5]: "hills", [-4]: "forest" };
    const spaces = places.map(spaceId);
    const map: GameMap = {
      generatorVersion: 0,
      roadExits: [],
      deposits: { "-7,0": "gold", "-5,0": "ore", "-4,0": "timber", "-1,0": "timber", "5,0": "gold" },
      players: 4,
      radius: 8,
      market: "4,0",
      capital: [],
      spaces,
      terrain: Object.fromEntries(places.map(({ q }) => [`${String(q)},0`, kinds[q] ?? "open"])),
      roads: [{ from: "4,0", to: "5,0", condition: 100 }],
      domains: [{ seat: 0, hold: "0,0", towns: ["2,0"], outerTowns: ["-3,0"], units: [] }],
    };
    const roads = { mainRoads: [["0,0", "1,0", "2,0", "3,0"]], marketRoads: [["0,0"]] };
    const measures = measureMap({ map, ...roads }, defaultRuleset(4));
    assert.deepEqual(measures, {
      market: [40 * MINUTE],
      towns: [20 * MINUTE],
      outer: [30 * MINUTE],
      edge: [15 * MINUTE],
      outerTrips: [[30 * MINUTE]],
      townGap: [5],
      // The starting town at 2 is on the road to the map edge.
      townsOnMainRoad: [1],
      // 1 and 3, next to the starting town.
      farmRoom: [2],
      // Ore and the gold at 5, two timber spots, and farms at 1, 3 and beside the outer town at -2. The gold at -7 is 4 from
      // the outer town, so nobody's.
      worth: [100 + 100 + 25 + 25 + 3 * 5],
      // The timber at -1; that at -4 is near the outer town only.
      startTimber: [1],
      deposits: 3,
    });
  });

  /**
   * Guards who a farm space counts for in the worth: the seat whose hold or town is closer to it than anyone else's, and
   * nobody where two are equally close. A marked space counts for the seat in range of it, and one near only an outer
   * town is not at the start.
   */
  it("counts a farm space for the one seat that could build on it", () => {
    const places = Array.from({ length: 21 }, (_, index) => ({ q: index - 10, r: 0 }));
    const measured = (towns: [string, string], outer: string[] = []): MapMeasures => {
      const map: GameMap = {
        generatorVersion: 0,
        roadExits: [],
        deposits: { "-5,0": "timber" },
        players: 4,
        radius: 10,
        market: "0,0",
        capital: [],
        spaces: places.map(spaceId),
        terrain: Object.fromEntries(places.map(({ q }) => [`${String(q)},0`, "open"])),
        roads: [],
        domains: [
          { seat: 0, hold: "-10,0", towns: [towns[0]], outerTowns: outer, units: [] },
          { seat: 1, hold: "10,0", towns: [towns[1]], outerTowns: [], units: [] },
        ],
      };
      const roads = { mainRoads: [["-10,0"], ["10,0"]], marketRoads: [["-10,0"], ["10,0"]] };
      return measureMap({ map, ...roads }, defaultRuleset(4));
    };
    // Two farm spaces of 5 beside each town, and the timber spot of 25 is 2 from the first seat's.
    const apart = measured(["-3,0", "3,0"]);
    assert.deepEqual([apart.worth, apart.startTimber], [[35, 10], [1, 0]]);
    // The space between the towns is one step from both: nobody's.
    assert.deepEqual(measured(["-3,0", "-1,0"]).worth, [30, 5]);
    // The timber is in reach of an outer town only.
    const outer = measured(["1,0", "5,0"], ["-3,0"]);
    assert.deepEqual([outer.worth, outer.startTimber], [[45, 10], [0, 0]]);
  });

  /**
   * Guards the town gap (#445): each seat's is the fewest steps from one of its towns, starting or outer, to any other
   * town, another seat's or its own, so that a pair too near is seen whoever owns the two.
   */
  it("measures the steps to the nearest other town, of any seat", () => {
    const config = defaultRuleset(4);
    const { map, ...roads } = buildMap(1, 4, config);
    const gap = (towns: readonly [string[], string[]][]): number[] => {
      const domains = map.domains.map((domain, seat) => {
        const [starting, outer] = towns[seat] ?? [[], []];
        return { ...domain, towns: starting, outerTowns: outer };
      });
      return measureMap({ map: { ...map, domains }, ...roads }, config).townGap;
    };
    // Own starting towns 4 apart; seat 1's outer town is 2 from seat 0's first; seats 2 and 3 are far off.
    assert.deepEqual(gap([[["0,4", "4,4"], []], [[], ["0,6"]], [["-8,0"], []], [[], []]]), [2, 2, 12, Infinity]);
    assert.deepEqual(gap([[["0,4"], ["0,7"]], [[], []], [[], []], [[], []]]), [3, Infinity, Infinity, Infinity]);
    // Two towns on one hex are 0 steps apart, whether of one seat or of two.
    assert.deepEqual(gap([[["0,4"], ["0,4"]], [[], []], [[], []], [[], []]]), [0, Infinity, Infinity, Infinity]);
    assert.deepEqual(gap([[["0,4"], []], [["0,4"], []], [[], []], [[], []]]), [0, 0, Infinity, Infinity]);
  });

  /**
   * Guards what counts as a main road (#446): both parts of any seat's, to the map edge and to the market, for a seat's
   * starting and outer towns alike.
   */
  it("counts the towns on any seat's main road, to the map edge or to the market", () => {
    const config = defaultRuleset(4);
    const built = buildMap(1, 4, config);
    const onRoad = (mainRoads: string[][], marketRoads: string[][]): number[] => {
      const domains = built.map.domains.map((domain, seat) => ({
        ...domain,
        towns: [`${String(seat)},4`],
        outerTowns: [`${String(seat)},7`],
      }));
      return measureMap({ map: { ...built.map, domains }, mainRoads, marketRoads }, config).townsOnMainRoad;
    };
    const elsewhere = built.map.domains.map((domain) => [domain.hold]);
    const roads = (...first: string[]): string[][] => [first, ...elsewhere.slice(1)];
    assert.deepEqual(onRoad(elsewhere, elsewhere), [0, 0, 0, 0]);
    assert.deepEqual(onRoad(roads("1,4"), elsewhere), [0, 1, 0, 0]);
    assert.deepEqual(onRoad(elsewhere, roads("2,7")), [0, 0, 1, 0]);
    assert.deepEqual(onRoad(roads("0,4"), roads("0,7")), [2, 0, 0, 0]);
  });

  /** Guards the score: nothing for a map with equal trips, and more the further a seat is behind, each by its limit. */
  it("scores a more even map lower", () => {
    const config = defaultRuleset(4);
    assert.equal(unevenness(evenMeasures(), config), 0);
    const behind = (measure: "market" | "towns" | "outer" | "edge", by: number): number => {
      const measures = evenMeasures();
      measures[measure][0] = (measures[measure][0] as number) * by;
      return unevenness(measures, config);
    };
    for (const measure of ["market", "towns", "outer", "edge"] as const) {
      assert.ok(behind(measure, 1.2) > 0, `${measure} counts`);
    }
    assert.ok(behind("market", 1.1) > 0);
    assert.ok(behind("market", 1.2) > behind("market", 1.1));
    assert.ok(behind("market", 1.2) > behind("edge", 1.2), "the tighter limit weighs more");
  });
});
