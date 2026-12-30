/**
 * Covers that games' maps meet every map rule over many seeds at both sizes (#394, #395), measured here apart from the
 * generator's own measures. CI runs this file without coverage (#405).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { pickMap } from "../src/world/map-pick.ts";
import { hexDistance, parseSpaceId } from "../src/world/mapgen.ts";
import type { BuiltMap, Domain, MapTerrain } from "../src/world/mapgen.ts";
import { hopTimeMs, travelTimesMs, unitPace } from "../src/world/movement.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import type { PlayerCount } from "../src/world/ruleset.ts";
import { assertMarkedSpaces, homesOf, marksOf } from "./fixtures/mapgen.ts";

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

/** Every rule of #394 and #395 as tuned on 2026-12-28, checked with the game's own movement on a finished candidate. */
function assertRules({ map, mainRoads, marketRoads }: BuiltMap, players: PlayerCount, label: string): void {
  const config = defaultRuleset(players);
  const pace = unitPace(config);
  const world = new WorldMap(map);
  const trip = (from: string, to: string): number =>
    travelTimesMs(pace, world, from, [to], Number.MAX_SAFE_INTEGER).get(to) ?? Infinity;
  const capital = new Set(map.capital);
  const placesOf = (domain: Domain): string[] => [domain.hold, ...domain.towns, ...domain.outerTowns];
  const taken = new Set(map.domains.flatMap(placesOf));
  const reached = travelTimesMs(pace, world, map.market, [...map.spaces], Number.MAX_SAFE_INTEGER);
  const steps = (id: string, places: readonly string[]): number =>
    Math.min(...places.map((place) => hexDistance(parseSpaceId(id), parseSpaceId(place))));
  /** A building could go there. */
  const free = (id: string): boolean => !capital.has(id) && !taken.has(id) && reached.has(id);
  const is =
    (kind: MapTerrain) =>
    (id: string): boolean =>
      map.terrain[id] === kind;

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
  assertMarkedSpaces(map, label);
  const rocks = Object.values(map.deposits).filter((kind) => kind !== "timber" && kind !== "fish").length;
  // At least 85% of 21 and of 37 deposits.
  assert.ok(rocks >= (players === 4 ? 18 : 32), `${label}: ${String(rocks)} deposits`);
  const worth = map.domains.map((domain) => {
    const towns = [...domain.towns, ...domain.outerTowns];
    for (const town of domain.outerTowns) {
      const minutes = trip(domain.hold, town) / MINUTE;
      assert.ok(minutes >= 30 && minutes <= 60, `${label}: outer town ${town} at ${String(minutes)} minutes`);
    }
    const farms = (beside: readonly string[]): string[] =>
      map.spaces.filter((id) => free(id) && map.terrain[id] === "open" && steps(id, beside) === 1);
    assert.ok(farms(domain.towns).length >= 1, `${label}: farm room of seat ${String(domain.seat)}`);
    const own = marksOf(map, domain);
    const start = own.filter((id) => map.deposits[id] === "timber" && steps(id, homesOf(domain)) <= 3);
    assert.ok(start.length >= 2, `${label}: ${String(start.length)} timber spots at seat ${String(domain.seat)}'s start`);
    const others = map.domains.filter((other) => other !== domain);
    const mine = (id: string): boolean => others.every((other) => steps(id, placesOf(other)) > steps(id, placesOf(domain)));
    const spots = own.map((id) => (map.deposits[id] === "timber" || map.deposits[id] === "fish" ? 25 : 100));
    return total(spots) + 5 * farms(towns).filter(mine).length;
  });
  assertEven(worth, 25, `${label} worth`);
}

describe("map rules over many seeds", () => {
  for (const players of PLAYER_COUNTS) {
    /**
     * Guards the promise of #394 and #395: whatever the seed, a game's map meets every rule. Among them, no outer town is more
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
