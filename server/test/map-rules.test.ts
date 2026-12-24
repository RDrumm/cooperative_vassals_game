/**
 * Covers the rules every map meets and the score the best is picked by (#394): that games' maps meet each rule over many
 * seeds at both sizes, measured here apart from the generator's own measures, and that each rule rejects what it should.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { pickMap } from "../src/world/map-pick.ts";
import { MAP_RULES, brokenRules, measureMap, unevenness } from "../src/world/map-rules.ts";
import type { MapMeasures } from "../src/world/map-rules.ts";
import { buildMap, hexDistance, neighbourIds, parseSpaceId, spaceId } from "../src/world/mapgen.ts";
import type { BuiltMap, GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { hopTimeMs, travelTimesMs, unitPace } from "../src/world/movement.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import type { PlayerCount } from "../src/world/ruleset.ts";

const MINUTE = 60_000;
/** Enough seeds to meet uneven terrain, and few enough candidates each to run quickly; the rules hold for any number. */
const SEEDS = 25;
const CANDIDATES = 15;

const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

/** Fails when the largest is more than `percent` over the smallest. */
function assertEven(values: readonly number[], percent: number, label: string): void {
  const least = Math.min(...values);
  assert.ok(least > 0, label);
  assert.ok((Math.max(...values) - least) * 100 <= least * percent, `${label}: ${values.join(", ")}`);
}

/** Every rule of #394, checked with the game's own movement on a finished candidate. */
function assertRules({ map, mainRoads }: BuiltMap, players: PlayerCount, label: string): void {
  const config = defaultRuleset(players);
  const pace = unitPace(config);
  const world = new WorldMap(map);
  const trip = (from: string, to: string): number =>
    travelTimesMs(pace, world, from, [to], Number.MAX_SAFE_INTEGER).get(to) ?? Infinity;
  const used = new Set([
    ...map.roads.flatMap((road) => [road.from, road.to]),
    ...map.domains.flatMap((domain) => [domain.hold, ...domain.towns, ...domain.outerTowns]),
  ]);
  const limit = config.map_near_minutes * MINUTE;
  // No hop is faster than open ground along a road, so no hex more hops than this from a town can be in time of it.
  const reach = Math.floor(limit / hopTimeMs(pace, "open", { condition: 100 }));
  const close = (id: string, town: string): boolean =>
    hexDistance(parseSpaceId(id), parseSpaceId(town)) <= reach &&
    travelTimesMs(pace, world, id, [town], limit).has(town);
  /** The free hexes of a kind from which a unit reaches one of the towns in time. */
  const near = (towns: readonly string[], wanted: (id: string) => boolean): string[] =>
    map.spaces.filter((id) => !used.has(id) && wanted(id) && towns.some((town) => close(id, town)));
  const is =
    (kind: MapTerrain) =>
    (id: string): boolean =>
      map.terrain[id] === kind;
  const oreHills = (id: string): boolean =>
    is("hills")(id) && neighbourIds(map, id).some((next) => map.terrain[next] === "mountains");

  assertEven(map.domains.map((d) => trip(d.hold, map.market)), 35, `${label} market`);
  assertEven(map.domains.map((d) => total(d.towns.map((town) => trip(d.hold, town)))), 35, `${label} towns`);
  assertEven(map.domains.map((d) => total(d.outerTowns.map((town) => trip(d.hold, town)))), 50, `${label} outer`);
  assertEven(
    mainRoads.map((road) =>
      total(road.slice(0, -1).map((id) => hopTimeMs(pace, is("open")(id) ? "open" : "rough", { condition: 100 }))),
    ),
    80,
    `${label} edge`,
  );
  for (const domain of map.domains) {
    for (const town of domain.outerTowns) {
      const minutes = trip(domain.hold, town) / MINUTE;
      assert.ok(minutes >= 30 && minutes <= 90, `${label}: outer town ${town} at ${String(minutes)} minutes`);
    }
    assert.ok(near(domain.towns, is("open")).length >= 4, `${label}: farm room of seat ${String(domain.seat)}`);
    assert.ok(near(domain.outerTowns, is("hills")).length > 0, `${label}: hills of seat ${String(domain.seat)}`);
  }
  const wanted = players === 4 ? 2 : 3;
  for (const [name, matches] of [["forest", is("forest")], ["ore hills", oreHills]] as const) {
    const having = map.domains.filter((d) => near([...d.towns, ...d.outerTowns], matches).length > 0).length;
    assert.ok(having >= wanted, `${label}: ${name} for ${String(having)} seats`);
  }
}

/** Four seats alike in everything, which every rule accepts. */
function evenMeasures(): MapMeasures {
  const four = <T>(value: T): T[] => [value, value, value, value];
  return {
    market: four(30 * MINUTE),
    towns: four(40 * MINUTE),
    outer: four(100 * MINUTE),
    edge: four(40 * MINUTE),
    outerTrips: four([50 * MINUTE, 50 * MINUTE]),
    farmRoom: four(4),
    outerHills: four(true),
    forest: four(true),
    oreHills: four(true),
  };
}

describe("map rules", () => {
  for (const players of PLAYER_COUNTS) {
    /** Guards the promise of #394: whatever the seed, a game's map meets every rule. */
    it(`are met by every picked map, ${String(players)} players`, () => {
      const config = resolveRuleset({ map_candidates: CANDIDATES }, players);
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const { best } = pickMap(seed, players, config);
        assert.ok(best !== null, `seed ${String(seed)}`);
        assertRules(best, players, `${String(players)} players, seed ${String(seed)}`);
      }
    });
  }

  /**
   * Guards that towns are placed for even trips, not at random and left for the choice to sort out (#394): few
   * candidates fail the town rules. Random towns met the market and town limits on 17% of 4-player maps and 1.6% of
   * 8-player ones.
   */
  it("places towns so that few candidates break their limits", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const broken = new Map<string, number>();
      for (let seed = 0; seed < 60; seed += 1) {
        for (const name of brokenRules(measureMap(buildMap(seed, players, config), config), config)) {
          broken.set(name, (broken.get(name) ?? 0) + 1);
        }
      }
      for (const name of [
        "even trips: towns",
        "even trips: outer",
        "outer town travel times",
        "farm room",
        "hills near outer towns",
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
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE, 90 * MINUTE])), []);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [30 * MINUTE - 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.outerTrips[1] = [90 * MINUTE + 1])), ["outer town travel times"]);
    assert.deepEqual(broken((m) => (m.farmRoom[3] = 3)), ["farm room"]);
    assert.deepEqual(broken((m) => (m.outerHills[3] = false)), ["hills near outer towns"]);
    assert.deepEqual(broken((m) => (m.forest = [true, true, false, false])), []);
    assert.deepEqual(broken((m) => (m.forest = [true, false, false, false])), ["seats near forest"]);
    assert.deepEqual(broken((m) => (m.oreHills = [false, true, false, false])), ["seats near ore hills"]);
    assert.equal(MAP_RULES.length, 9);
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
   * farm room near the starting towns only, the outer towns' hills, and forest and ore hills, none on a used hex.
   */
  it("measures a small map as worked out by hand", () => {
    const places = Array.from({ length: 14 }, (_, index) => ({ q: index - 8, r: 0 }));
    const kinds: Partial<Record<number, MapTerrain>> = { [-6]: "mountains", [-5]: "hills", [-4]: "forest" };
    const spaces = places.map(spaceId);
    const map: GameMap = {
      generatorVersion: 0,
      roadExits: [],
      players: 4,
      radius: 8,
      market: "4,0",
      capital: [],
      spaces,
      terrain: Object.fromEntries(places.map(({ q }) => [`${String(q)},0`, kinds[q] ?? "open"])),
      roads: [{ from: "4,0", to: "5,0", condition: 100 }],
      domains: [{ seat: 0, hold: "0,0", towns: ["2,0"], outerTowns: ["-3,0"], units: [] }],
    };
    const measures = measureMap({ map, mainRoads: [["0,0", "1,0", "2,0", "3,0"]] }, defaultRuleset(4));
    assert.deepEqual(measures, {
      market: [40 * MINUTE],
      towns: [20 * MINUTE],
      outer: [30 * MINUTE],
      edge: [15 * MINUTE],
      outerTrips: [[30 * MINUTE]],
      // -1, 1 and 3: the hold and the town are used, 4 and 5 carry a road, and -2 is too far from the starting town.
      farmRoom: [3],
      outerHills: [true],
      forest: [true],
      oreHills: [true],
    });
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
