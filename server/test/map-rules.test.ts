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
import { built } from "./fixtures/mapgen.ts";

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
    forest: four(true),
    kindSeats: [2, 2, 2],
    outerDeposit: four(true),
    outerKinds: 2,
  };
}

describe("map rules", () => {
  /**
   * Guards that towns are placed for even trips, not at random and left for the choice to sort out (#394): few
   * candidates fail the town rules. Random towns met the market and town limits on 17% of 4-player maps and 1.6% of
   * 8-player ones.
   */
  it("places towns so that few candidates break their limits", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const broken = new Map<string, number>();
      for (const [, candidate] of built(60, players === 4 ? 95 : 90, (seed) => buildMap(seed, players, config))) {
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
        "deposit near outer towns",
        "outer deposits of two kinds",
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
    for (const [measure, percent] of [["market", 35], ["towns", 35], ["outer", 50], ["edge", 80]] as const) {
      const limit = (evenMeasures()[measure][0] as number) * (1 + percent / 100);
      assert.deepEqual(broken((m) => (m[measure][2] = limit)), []);
      assert.deepEqual(broken((m) => (m[measure][2] = limit + 1)), [`even trips: ${measure}`]);
    }
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE, 60 * MINUTE])), []);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE - 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [60 * MINUTE + 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.townGap[2] = 3)), []);
    assert.deepEqual(broken((m) => (m.townGap[2] = 2)), ["towns apart"]);
    assert.deepEqual(broken((m) => (m.townsOnMainRoad[2] = 1)), ["towns off main roads"]);
    assert.deepEqual(broken((m) => (m.farmRoom[3] = 3)), ["farm room"]);
    assert.deepEqual(broken((m) => (m.forest = [true, true, false, false])), []);
    assert.deepEqual(broken((m) => (m.forest = [true, false, false, false])), ["seats near forest"]);
    for (const [at, kind] of ["stone", "ore", "gold"].entries()) {
      assert.deepEqual(broken((m) => (m.kindSeats[at] = 1)), [`deposits: ${kind}`]);
    }
    assert.deepEqual(broken((m) => (m.outerDeposit[3] = false)), ["deposit near outer towns"]);
    assert.deepEqual(broken((m) => (m.outerKinds = 1)), ["outer deposits of two kinds"]);
    assert.equal(MAP_RULES.length, 14);
  });

  /** Guards that a game with no towns of a kind is not asked for what would be near them. */
  it("asks nothing of towns that are not there", () => {
    const config = resolveRuleset({ map_towns_per_domain: 0, map_outer_towns_per_domain: 0, map_access_seats: 0 });
    const built = buildMap(1, 4, config);
    const names = brokenRules(measureMap(built, config), config);
    assert.ok(names.every((name) => name.startsWith("even trips: ")), names.join(", "));
  });

  /**
   * Guards what the measures count, on a row of hexes with known answers: the trips, the edge trip along the main road,
   * farm room next to the starting towns only, forest, and the deposits near the towns, none that a unit cannot reach.
   */
  it("measures a small map as worked out by hand", () => {
    const places = Array.from({ length: 14 }, (_, index) => ({ q: index - 8, r: 0 }));
    const kinds: Partial<Record<number, MapTerrain>> = { [-6]: "mountains", [-5]: "hills", [-4]: "forest" };
    const spaces = places.map(spaceId);
    const map: GameMap = {
      generatorVersion: 0,
      roadExits: [],
      deposits: { "-7,0": "gold", "-5,0": "ore", "-1,0": "stone", "5,0": "gold" },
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
      forest: [true],
      // Stone, ore, gold. The gold at 5 counts for a starting town; that at -7, past the mountains, is out of reach.
      kindSeats: [1, 1, 1],
      outerDeposit: [true],
      outerKinds: 2,
    });
  });

  /**
   * Guards who a forest counts for (designer, 2026-12-28, #395): the seat with a town in range of it whose hold or town
   * is closer to it than anyone else's, and nobody where two are equally close. A road on it changes nothing, as a
   * building may stand there. A hold alone brings no forest and no deposit near.
   */
  it("counts a forest for the one seat that could build on it", () => {
    const places = Array.from({ length: 21 }, (_, index) => ({ q: index - 10, r: 0 }));
    const measured = (forest: number, towns: [string[], string[]]): MapMeasures => {
      const map: GameMap = {
        generatorVersion: 0,
        roadExits: [],
        deposits: { [`${String(forest)},0`]: "stone" },
        players: 4,
        radius: 10,
        market: "0,0",
        capital: [],
        spaces: places.map(spaceId),
        terrain: Object.fromEntries(places.map(({ q }) => [`${String(q)},0`, q === forest ? "forest" : "open"])),
        roads: [{ from: `${String(forest)},0`, to: `${String(forest + 1)},0`, condition: 100 }],
        domains: [
          { seat: 0, hold: "-9,0", towns: towns[0], outerTowns: [], units: [] },
          { seat: 1, hold: "9,0", towns: towns[1], outerTowns: [], units: [] },
        ],
      };
      const roads = { mainRoads: [["-9,0"], ["9,0"]], marketRoads: [["-9,0"], ["9,0"]] };
      return measureMap({ map, ...roads }, defaultRuleset(4));
    };
    const towns: [string[], string[]] = [["-3,0"], ["2,0"]];
    // 2 from the first seat's town and 3 from the second's.
    assert.deepEqual(measured(-1, towns).forest, [true, false]);
    // 3 from the first's and 2 from the second's.
    assert.deepEqual(measured(0, towns).forest, [false, true]);
    // 3 from both: nobody's.
    assert.deepEqual(measured(0, [["-3,0"], ["3,0"]]).forest, [false, false]);
    // By the hold alone, 2 spaces from it.
    const held = measured(-7, [["5,0"], ["6,0"]]);
    assert.deepEqual([held.forest, held.kindSeats], [[false, false], [0, 0, 0]]);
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
