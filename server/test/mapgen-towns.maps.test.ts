/** Covers the map generator's outer towns and their roads over many seeds (#345), and the ground under starting units. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { generateMap as pickedMap } from "../src/world/map-pick.ts";
import { buildMap, hexDistance, parseSpaceId } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { fastestRoute, hopTimeMs, unitPace } from "../src/world/movement.ts";
import { DEFAULT_RULESET, PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { built, builtMaps, generateMap, CENTRE, fromCentre, byRoad, isWater, bridges } from "./fixtures/mapgen.ts";

/** The game minutes of a unit's fastest way between two spaces of a finished map, hop by hop. */
function travelMinutes(map: GameMap, config: Ruleset, from: string, to: string): number {
  const world = new WorldMap(map);
  const pace = unitPace(config);
  const path = fastestRoute(pace, world, [], from, to)?.path ?? [];
  assert.ok(path.length > 1, `no way from ${from} to ${to}`);
  const hops = path.slice(1).map((space, index) => {
    const road = world.edgeBetween(path[index] as string, space)?.road ?? null;
    return hopTimeMs(pace, world.groundOf(space), road);
  });
  return hops.reduce((sum, ms) => sum + ms, 0) / 60_000;
}

describe("map generator: towns over many seeds", () => {
  /**
   * Guards the outer towns (#345), at both sizes and with another count: every seat has that many, each beyond the
   * holds, closer to its own hold than to any other and farther from it than a starting town. Every two towns, starting
   * or outer, have at least 2 hexes between them (#445).
   */
  it("spreads the outer towns, the same number in each seat's stretch of the outer ring", () => {
    assert.equal(DEFAULT_RULESET.map_outer_towns_per_domain, 2);
    for (const players of PLAYER_COUNTS) {
      for (const count of [2, 3]) {
        const config = resolveRuleset({ map_outer_towns_per_domain: count }, players);
        for (const [seed, map] of builtMaps(100, players, config, count === 2 || players === 4 ? 95 : 70)) {
          const label = `${String(players)} players, seed ${String(seed)}`;
          const holds = map.domains.map((domain) => parseSpaceId(domain.hold));
          for (const domain of map.domains) {
            assert.equal(domain.outerTowns.length, count, label);
            for (const id of domain.outerTowns) {
              assert.ok(fromCentre(id) > hexDistance(CENTRE, holds[0] as typeof CENTRE), `${label}: ${id} is not beyond the holds`);
              const distances = holds.map((hold) => hexDistance(hold, parseSpaceId(id)));
              const own = distances[domain.seat] as number;
              assert.ok(own > config.map_town_distance_hexes, `${label}: ${id} is too near its hold`);
              assert.equal(distances.filter((distance) => distance <= own).length, 1, `${label}: ${id} is not in its stretch`);
            }
          }
          const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]);
          for (const id of towns) {
            const near = towns.filter((other) => hexDistance(parseSpaceId(id), parseSpaceId(other)) < 3);
            assert.deepEqual(near, [id], label);
          }
        }
      }
    }
    const none = generateMap(2, 4, resolveRuleset({ map_outer_towns_per_domain: 0 }));
    assert.ok(none.domains.every((domain) => domain.outerTowns.length === 0));
  });

  /**
   * Guards that no town, starting or outer, is on a main road of any seat (#446): neither between the capital and a hold
   * nor between a hold and the map edge, on every candidate. The roads checked against are real ones, each running by
   * road from its hold to the market, so the check cannot pass on empty lists.
   */
  it("puts no town on a main road", () => {
    for (const players of PLAYER_COUNTS) {
      for (const count of [2, 3]) {
        const config = resolveRuleset({ map_towns_per_domain: count, map_outer_towns_per_domain: count }, players);
        for (const [seed, { map, mainRoads, marketRoads }] of built(100, count === 2 || players === 4 ? 95 : 55, (each) =>
          buildMap(each, players, { ...config, map_fair_edge_percent: 1000 }),
        )) {
          const label = `${String(players)} players, ${String(count)} towns, seed ${String(seed)}`;
          const paved = new Set(map.roads.flatMap(({ from, to }) => [`${from} ${to}`, `${to} ${from}`]));
          map.domains.forEach(({ hold }, seat) => {
            const toMarket = marketRoads[seat] as string[];
            const toEdge = mainRoads[seat] as string[];
            assert.deepEqual([toMarket[0], toMarket.at(-1), toEdge[0]], [hold, map.market, hold], label);
            for (const road of [toMarket, toEdge]) {
              assert.ok(road.slice(1).every((id, at) => paved.has(`${String(road[at])} ${id}`)), `${label}: gap`);
            }
          });
          const onMainRoad = new Set([...mainRoads, ...marketRoads].flat());
          const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]);
          assert.deepEqual(towns.filter((town) => onMainRoad.has(town)), [], label);
        }
      }
    }
  });

  /**
   * Guards the roads to the outer towns (#345, designer 2026-12-20): each joins its own seat's main road (the road from
   * its hold to the map edge), never only a neighbour's, and with no water about by as few hexes as there can be.
   */
  it("joins each outer town to its own seat's main road by the fewest hexes", () => {
    const dry = { map_lake_percent: 0, map_rivers_per_1000_edge_hexes: 0, map_towns_per_domain: 0, map_capital_radius_hexes: 0 };
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, resolveRuleset(dry, players));
        const label = `${String(players)} players, seed ${String(seed)}`;
        // With no starting towns, ring road or water, the map without outer towns has only each hold's road to the market,
        // which stays within the hold ring, and its main road, which stays beyond it.
        const bare = generateMap(seed, players, resolveRuleset({ ...dry, map_outer_towns_per_domain: 0 }, players));
        for (const domain of map.domains) {
          const ring = fromCentre(domain.hold);
          const main = byRoad(bare, domain.hold, (id) => fromCentre(id) < ring);
          for (const town of domain.outerTowns) {
            // The hexes of road from the town to its main road, one step further each round.
            let reached = new Set([town]);
            let steps = 0;
            while (![...reached].some((id) => main.has(id))) {
              const further = map.roads.flatMap(({ from, to }) => [
                ...(reached.has(from) ? [to] : []),
                ...(reached.has(to) ? [from] : []),
              ]);
              assert.ok(further.some((id) => !reached.has(id)), `${label}: no road from ${town} to its main road`);
              reached = new Set([...reached, ...further]);
              steps += 1;
            }
            const fewest = Math.min(...[...main].map((id) => hexDistance(parseSpaceId(id), parseSpaceId(town))));
            assert.equal(steps, fewest, `${label}: the road from ${town}`);
          }
        }
      }
    }
  });

  /**
   * Guards that an outer town's road joins its seat's main road on dry land, so that two bridges never add up to one
   * longer than set: no such road ends on a main road's water. With no detour, a road takes the nearest place to join,
   * and on some of these maps that is water, which the last assertion checks. A road that only crosses a bridge of the
   * main road and goes on is not an end.
   */
  it("joins an outer town's road to the main road on dry land", () => {
    const wet = {
      map_lake_percent: 0,
      map_rivers_per_1000_edge_hexes: 20,
      map_towns_per_domain: 0,
      map_capital_radius_hexes: 0,
      map_bridge_detour_hexes: 0,
      map_outer_town_max_steps: 200,
    };
    let offered = 0;
    for (const players of PLAYER_COUNTS) {
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, resolveRuleset(wet, players));
        // Outer towns come last, so without them the map is the same but for their roads.
        const bare = generateMap(seed, players, resolveRuleset({ ...wet, map_outer_towns_per_domain: 0 }, players));
        const before = new Set(bare.roads.map(({ from, to }) => `${from} ${to}`));
        const added = map.roads.filter(({ from, to }) => !before.has(`${from} ${to}`));
        for (const domain of map.domains) {
          const ring = fromCentre(domain.hold);
          const main = [...byRoad(bare, domain.hold, (id) => fromCentre(id) < ring)];
          for (const id of main.filter((each) => isWater(map, each))) {
            const arriving = added.filter(({ from, to }) => from === id || to === id);
            assert.notEqual(arriving.length, 1, `${String(players)} players, seed ${String(seed)}: a road ends in water at ${id}`);
          }
          for (const town of domain.outerTowns) {
            const nearest = (ids: string[]): number =>
              Math.min(...ids.map((id) => hexDistance(parseSpaceId(id), parseSpaceId(town))));
            if (nearest(main.filter((id) => isWater(map, id))) < nearest(main.filter((id) => !isWater(map, id)))) {
              offered += 1;
            }
          }
        }
      }
    }
    assert.ok(offered > 0, "no map offers a wet place to join");
  });

  /**
   * Guards the travel time limits (#345, designer 2026-12-20): on the picked map a unit's fastest way from a hold to each
   * of its outer towns takes no less than the shortest and no more than the longest set, in steps of 5 minutes along a road. Tried
   * at both sizes, on the picked maps of seeds 1 to 5 with the defaults and of seeds 1 to 3 with limits of 9 and 15 steps.
   * Slower travel leaves the same towns in place (designer, 2026-12-28).
   */
  it("keeps outer towns within the travel time limits of their hold", () => {
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds] of [
        [{}, 5],
        [{ map_outer_town_min_steps: 9, map_outer_town_max_steps: 15 }, 3],
      ] as const) {
        const config = resolveRuleset(overrides, players);
        for (let seed = 1; seed <= seeds; seed += 1) {
          const map = pickedMap(seed, players, config);
          for (const { hold, outerTowns } of map.domains) {
            for (const town of outerTowns) {
              const steps = travelMinutes(map, config, hold, town) / 5;
              assert.ok(
                steps >= config.map_outer_town_min_steps && steps <= config.map_outer_town_max_steps,
                `${String(players)} players, seed ${String(seed)}: ${town} is ${String(steps)} steps away`,
              );
            }
          }
        }
      }
    }
    assert.deepEqual(
      [DEFAULT_RULESET.map_outer_town_min_steps, DEFAULT_RULESET.map_outer_town_max_steps],
      [6, 12],
    );
    const slower = resolveRuleset({ unit_seconds_per_hop: 3 * DEFAULT_RULESET.unit_seconds_per_hop });
    assert.deepEqual(pickedMap(1, 4, slower), pickedMap(1, 4, defaultRuleset(4)));
  });

  /**
   * Guards that outer towns' roads make the same crossings as other roads (#345): on default maps every one is reached by
   * road from the market without a bridge longer than set.
   */
  it("reaches every outer town across mountains and rivers", () => {
    for (const players of PLAYER_COUNTS) {
      for (const [seed, map] of builtMaps(100, players, defaultRuleset(players), 95)) {
        const reached = byRoad(map, map.market);
        const towns = map.domains.flatMap((domain) => domain.outerTowns);
        assert.ok(towns.every((town) => reached.has(town)), `${String(players)} players, seed ${String(seed)}`);
        assert.ok(Math.max(0, ...bridges(map)) <= 3);
      }
    }
  });

  /**
   * Guards that starting units and the roads beside a hold leave the ground as it is (designer, 2026-12-19): the terrain is
   * the same without any units, and over 100 seeds some units start on a bridge and some on rough ground.
   */
  it("does not change the ground under starting units", () => {
    const none = { map_starting_scouts: 0, map_starting_soldiers: 0, map_starting_builders: 0 };
    for (const players of PLAYER_COUNTS) {
      const under = new Set<MapTerrain>();
      for (const [seed, map] of builtMaps(100, players, defaultRuleset(players), 95)) {
        assert.deepEqual(map.terrain, generateMap(seed, players, resolveRuleset(none, players)).terrain);
        map.domains.forEach(({ units }) => {
          units.forEach((unit) => under.add(map.terrain[unit.space] as MapTerrain));
        });
      }
      assert.ok(under.has("river") && under.has("forest"), [...under].join(", "));
    }
  });
});
