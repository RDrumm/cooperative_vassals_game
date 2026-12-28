/**
 * Covers that games' maps meet every map rule over many seeds at both sizes (#394, #395), measured here apart from the
 * generator's own measures. CI runs this file without coverage (#405).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { pickMap } from "../src/world/map-pick.ts";
import { hexDistance, neighbourIds, parseSpaceId } from "../src/world/mapgen.ts";
import type { BuiltMap, Domain, MapTerrain } from "../src/world/mapgen.ts";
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

/** Every rule of #394 and #395, checked with the game's own movement on a finished candidate. */
function assertRules({ map, mainRoads, marketRoads }: BuiltMap, players: PlayerCount, label: string): void {
  const config = defaultRuleset(players);
  const pace = unitPace(config);
  const world = new WorldMap(map);
  const trip = (from: string, to: string): number =>
    travelTimesMs(pace, world, from, [to], Number.MAX_SAFE_INTEGER).get(to) ?? Infinity;
  const capital = new Set(map.capital);
  const onRoad = new Set(map.roads.flatMap((road) => [road.from, road.to]));
  const placesOf = (domain: Domain): string[] => [domain.hold, ...domain.towns, ...domain.outerTowns];
  const taken = new Set(map.domains.flatMap(placesOf));
  const reached = travelTimesMs(pace, world, map.market, [...map.spaces], Number.MAX_SAFE_INTEGER);
  const steps = (id: string, places: readonly string[]): number =>
    Math.min(...places.map((place) => hexDistance(parseSpaceId(id), parseSpaceId(place))));
  /** A building could go there. */
  const free = (id: string): boolean => !capital.has(id) && !taken.has(id) && reached.has(id);
  const beside = (id: string, kind: MapTerrain): boolean =>
    neighbourIds(map, id).some((next) => map.terrain[next] === kind);
  const is =
    (kind: MapTerrain) =>
    (id: string): boolean =>
      map.terrain[id] === kind;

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
  const wanted = players === 4 ? 2 : 3;
  const deposits = Object.entries(map.deposits);
  for (const [id, kind] of deposits) {
    assert.equal(map.terrain[id], "hills", `${label}: ${kind} at ${id}`);
    assert.ok(kind !== "ore" || beside(id, "mountains"), `${label}: ore at ${id} has no mountain beside it`);
    assert.ok(free(id) && !onRoad.has(id), `${label}: ${kind} at ${id} is on a road, a place or the capital`);
    const seats = map.domains.filter((domain) => steps(id, placesOf(domain)) <= 3).length;
    assert.equal(seats, 1, `${label}: ${kind} at ${id} is in the range of ${String(seats)} players`);
  }
  const outerKinds = new Set<string>();
  const kindSeats = new Map<string, number>();
  let forested = 0;
  for (const domain of map.domains) {
    const towns = [...domain.towns, ...domain.outerTowns];
    for (const town of domain.outerTowns) {
      const minutes = trip(domain.hold, town) / MINUTE;
      assert.ok(minutes >= 30 && minutes <= 60, `${label}: outer town ${town} at ${String(minutes)} minutes`);
    }
    const farms = map.spaces.filter((id) => free(id) && map.terrain[id] === "open" && steps(id, domain.towns) === 1);
    assert.ok(farms.length >= 4, `${label}: farm room of seat ${String(domain.seat)}`);
    const outer = deposits.filter(([id]) => steps(id, domain.outerTowns) <= 3);
    assert.ok(outer.length > 0, `${label}: no deposit near seat ${String(domain.seat)}'s outer towns`);
    outer.forEach(([, kind]) => outerKinds.add(kind));
    for (const kind of new Set(deposits.filter(([id]) => steps(id, towns) <= 3).map(([, each]) => each))) {
      kindSeats.set(kind, (kindSeats.get(kind) ?? 0) + 1);
    }
    const others = map.domains.filter((other) => other !== domain);
    const mine = (id: string): boolean =>
      others.every((other) => steps(id, placesOf(other)) > steps(id, placesOf(domain)));
    forested += map.spaces.some(
      (id) => free(id) && map.terrain[id] === "forest" && steps(id, towns) <= 3 && mine(id),
    )
      ? 1
      : 0;
  }
  assert.ok(outerKinds.size >= 2, `${label}: every outer deposit is ${[...outerKinds].join()}`);
  for (const kind of ["stone", "ore", "gold"]) {
    assert.ok((kindSeats.get(kind) ?? 0) >= wanted, `${label}: ${kind} for ${String(kindSeats.get(kind))} seats`);
  }
  assert.ok(forested >= wanted, `${label}: forest for ${String(forested)} seats`);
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
