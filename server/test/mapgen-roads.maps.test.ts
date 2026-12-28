/** Covers the map generator's roads over many seeds (#333, #358): the ring road, bridges, detours and open ground under holds and towns. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { neighbourIds } from "../src/world/mapgen.ts";
import type { GameMap } from "../src/world/mapgen.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import { builtMaps, generateMap, fromCentre, LONG_BRIDGES, BARE, byRoad, isWater, bridges } from "./fixtures/mapgen.ts";

describe("map generator: roads over many seeds", () => {
  /**
   * Guards the ring road (designer, 2026-12-19): on every map an undamaged road joins each hex of the capital's rim to the
   * next one round, and a capital of only the market has none.
   */
  it("runs a complete ring road along the capital's rim", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const radius = config.map_capital_radius_hexes;
      for (const [seed, map] of builtMaps(100, players, config, 95)) {
        const rim = new Set(map.capital.filter((id) => fromCentre(id) === radius));
        assert.equal(rim.size, 6 * radius);
        const along = map.roads.filter((road) => rim.has(road.from) && rim.has(road.to));
        assert.equal(along.length, rim.size, `${String(players)} players, seed ${String(seed)}: the ring has a gap`);
        assert.ok(along.every((road) => road.condition === 100));
        const onRing = byRoad({ ...map, roads: along }, [...rim][0] as string);
        assert.equal(onRing.size, rim.size);
      }
      const bare = generateMap(1, players, resolveRuleset({ map_capital_radius_hexes: 0 }, players));
      assert.deepEqual(bare.capital, [bare.market]);
      assert.ok(bare.roads.every((road) => road.from !== road.to));
    }
  });

  /**
   * Guards that no bridge is longer than set (designer, 2026-12-19), on every map: river and lake count together, and so
   * do roads that meet on the water. Also on a map full of lakes, where roads find no way around, and at other limits.
   */
  it("never builds a bridge longer than set", () => {
    const flooded = { map_lake_percent: 60, map_rivers_per_1000_edge_hexes: 100 };
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds, least] of [
        [{}, 300, 95],
        [{ map_bridge_max_hexes: 1 }, 50, players === 4 ? 95 : 90],
        [flooded, 50, 50],
      ] as const) {
        const config = resolveRuleset(overrides, players);
        for (const [seed, map] of builtMaps(seeds, players, config, least)) {
          const longest = Math.max(0, ...bridges(map));
          assert.ok(
            longest <= config.map_bridge_max_hexes,
            `${String(players)} players, seed ${String(seed)}: a bridge of ${String(longest)}`,
          );
        }
      }
    }
    assert.equal(defaultRuleset(4).map_bridge_max_hexes, 3);
  });

  /**
   * Guards that the road to a town keeps out of the capital even where a bend through it would save water: on maps with
   * many rivers, and with roads that go far out of their way.
   */
  it("keeps town roads out of the capital", () => {
    // Far outer towns too: their longer roads are the ones a river tempts through the capital.
    const tempting = { map_rivers_per_1000_edge_hexes: 60, map_bridge_detour_hexes: 10, map_outer_town_max_minutes: 90 };
    for (const players of PLAYER_COUNTS) {
      for (const [seed, map] of builtMaps(100, players, resolveRuleset(tempting, players), 50)) {
        const capital = new Set(map.capital);
        for (const domain of map.domains) {
          const outside = byRoad(map, domain.hold, (id) => capital.has(id));
          const towns = [...domain.towns, ...domain.outerTowns];
          assert.ok(towns.every((town) => outside.has(town)), `${String(players)} players, seed ${String(seed)}`);
        }
      }
    }
  });

  /**
   * Guards that roads go out of their way for a shorter bridge (designer, 2026-12-19): over 100 seeds, bridges are much
   * shorter in all than when a road takes no detour, and no road ends in water.
   */
  it("bends roads to shorter crossings", () => {
    // A candidate without room for its towns at either setting is left out of both totals.
    const make = (detour: number): Map<number, GameMap> =>
      new Map(builtMaps(100, 8, resolveRuleset({ map_bridge_detour_hexes: detour }, 8), 90));
    const [direct, detoured] = [make(0), make(2)];
    const both = [...direct.keys()].filter((seed) => detoured.has(seed));
    const water = (maps: Map<number, GameMap>): number => {
      let total = 0;
      for (const seed of both) {
        const map = maps.get(seed) as GameMap;
        total += bridges(map).reduce((sum, length) => sum + length, 0);
        const ends = map.roads.flatMap((road) => [road.from, road.to]);
        for (const id of new Set(ends.filter((each) => isWater(map, each)))) {
          assert.ok(ends.filter((each) => each === id).length > 1, `seed ${String(seed)}: a road ends in water at ${id}`);
        }
      }
      return total;
    };
    const [straight, bent] = [water(direct), water(detoured)];
    assert.ok(bent < 0.85 * straight, `${String(bent)} hexes of bridge against ${String(straight)}`);
  });

  /**
   * Guards how far roads bend (designer, 2026-12-19): a road goes 2 hexes out of its way for each hex of water it saves,
   * and not one more, also when it saves several: not 5 hexes for 2 of water. So with a step counted as 100 and a hex of
   * water as 201 more (the 1 settles a tie for less water), no way over the whole map is cheaper than the road from each
   * hold to the market. Towns count as water there: they may have been when the road was laid. The
   * default 8-player maps of seeds 237 and 401 have a road that goes too far out of its way when a hex of water counts as 2.5 hexes of detour.
   */
  it("bends roads two hexes for each hex of water saved, and no more", () => {
    const cheapest = (
      from: string,
      to: string,
      nextTo: (id: string) => readonly string[],
      isWet: (id: string) => boolean,
    ): number => {
      const costs = new Map([[from, 0]]);
      const byCost: string[][] = [[from]];
      for (let cost = 0; cost < byCost.length; cost += 1) {
        for (const id of (byCost[cost] ?? []).filter((each) => costs.get(each) === cost)) {
          for (const next of nextTo(id)) {
            const total = cost + 100 + (isWet(next) ? 201 : 0);
            if (total < (costs.get(next) ?? Infinity)) {
              costs.set(next, total);
              (byCost[total] ??= []).push(next);
            }
          }
        }
      }
      return costs.get(to) ?? Infinity;
    };
    const seeds = Array.from({ length: 100 }, (_, seed) => seed);
    const bare = { ...BARE, ...LONG_BRIDGES };
    for (const [players, overrides, tried] of [[4, bare, seeds], [8, bare, seeds], [8, {}, [237, 401]]] as const) {
      for (const seed of tried) {
        const map = generateMap(seed, players, resolveRuleset(overrides, players));
        const joined = new Map(map.spaces.map((id): [string, string[]] => [id, []]));
        for (const { from, to } of map.roads) {
          joined.get(from)?.push(to);
          joined.get(to)?.push(from);
        }
        const dried = new Set(map.domains.flatMap(({ towns, outerTowns }) => [...towns, ...outerTowns]));
        for (const { hold } of map.domains) {
          const road = cheapest(hold, map.market, (id) => joined.get(id) ?? [], (id) => isWater(map, id));
          const best = cheapest(hold, map.market, (id) => neighbourIds(map, id), (id) => isWater(map, id) || dried.has(id));
          assert.ok(road <= best, `${String(players)} players, seed ${String(seed)}: the road from ${hold}`);
        }
      }
    }
  });

  /**
   * Guards that every hold and town is on open ground, and that no hold, town or starting unit is walled in: each is joined
   * to the market by road, whatever it stands on. Over many seeds, also on a map crowded with every feature.
   */
  it("keeps holds and towns on open ground, and joins them and the units to the market by road", () => {
    const crowded = {
      map_forest_percent: 100,
      map_mountain_percent: 40,
      map_hill_group_percent: 40,
      map_lake_percent: 100,
      map_lake_max_hexes: 100,
      map_rivers_per_1000_edge_hexes: 100,
    };
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds, least] of [[{}, 100, 95], [crowded, 20, 50]] as const) {
        const config = resolveRuleset(overrides, players);
        for (const [seed, map] of builtMaps(seeds, players, config, least)) {
          const reached = byRoad(map, map.market);
          for (const domain of map.domains) {
            for (const id of [domain.hold, ...domain.towns, ...domain.outerTowns]) {
              assert.equal(map.terrain[id], "open", `${String(players)} players, seed ${String(seed)}: ${id}`);
            }
            for (const id of [domain.hold, ...domain.towns, ...domain.outerTowns, ...domain.units.map((unit) => unit.space)]) {
              assert.ok(reached.has(id), `${String(players)} players, seed ${String(seed)}: no road to ${id}`);
            }
          }
        }
      }
    }
  });
});
