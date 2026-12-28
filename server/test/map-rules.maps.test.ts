/**
 * Covers that games' maps meet every map rule over many seeds at both sizes (#394), measured here apart from the
 * generator's own measures. CI runs this file without coverage (#405).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { pickMap } from "../src/world/map-pick.ts";
import { hexDistance, neighbourIds, parseSpaceId } from "../src/world/mapgen.ts";
import type { BuiltMap, MapTerrain } from "../src/world/mapgen.ts";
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
function assertRules({ map, mainRoads, marketRoads }: BuiltMap, players: PlayerCount, label: string): void {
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
  const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]);
  for (const [index, town] of towns.entries()) {
    for (const other of towns.slice(index + 1)) {
      // At least 2 hexes between them, whosever they are (#445).
      assert.ok(hexDistance(parseSpaceId(town), parseSpaceId(other)) >= 3, `${label}: towns ${town} and ${other}`);
    }
  }
  // No town is on a main road, of any seat: capital, hold, map edge (#446).
  const onMainRoad = new Set([...mainRoads, ...marketRoads].flat());
  assert.deepEqual(towns.filter((town) => onMainRoad.has(town)), [], `${label}: towns on a main road`);
  for (const domain of map.domains) {
    for (const town of domain.outerTowns) {
      const minutes = trip(domain.hold, town) / MINUTE;
      assert.ok(minutes >= 30 && minutes <= 60, `${label}: outer town ${town} at ${String(minutes)} minutes`);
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

describe("map rules over many seeds", () => {
  for (const players of PLAYER_COUNTS) {
    /**
     * Guards the promise of #394: whatever the seed, a game's map meets every rule. Among them, no outer town is more
     * than 60 minutes from its hold (designer, 2026-12-27, #474).
     */
    it(`are met by every picked map, ${String(players)} players`, () => {
      const config = resolveRuleset({ map_candidates: CANDIDATES }, players);
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const { best } = pickMap(seed, players, config);
        assert.ok(best !== null, `seed ${String(seed)}`);
        assertRules(best, players, `${String(players)} players, seed ${String(seed)}`);
      }
    });
  }
});
