/**
 * Covers the marked spaces the generator puts on a map (#395 and its tuning round), on candidate maps: that each lies
 * where its building may go and its player can walk, that the amounts are followed, that deposits even out what the
 * players can collect, and that ground is added where a player has too little. What every game's map promises each
 * player is in `map-rules.maps.test.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROCK_KINDS } from "../src/world/deposits.ts";
import type { DepositKind } from "../src/world/deposits.ts";
import { measureMap } from "../src/world/map-rules.ts";
import { buildMap, hexDistance, neighbourIds, parseSpaceId } from "../src/world/mapgen.ts";
import type { GameMap } from "../src/world/mapgen.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import { NO_FEATURES, assertMarkedSpaces, built, builtMaps, homesOf, marksOf } from "./fixtures/mapgen.ts";

const count = (map: GameMap, kind: DepositKind): number =>
  Object.values(map.deposits).filter((each) => each === kind).length;

/** Whether a space is within `steps` of one of `places` in a straight line. */
const near = (id: string, places: readonly string[], steps: number): boolean =>
  places.some((place) => hexDistance(parseSpaceId(place), parseSpaceId(id)) <= steps);

describe("marked spaces", () => {
  /**
   * Guards where they may be: deposits on hills, ore beside mountains, timber in forest, fish in a river or lake, never
   * on a road, hold, town or in the capital; each where exactly one player may build and can walk to, around water and
   * mountains without a road (designer, 2026-12-28); and no deposit within reach of any hold or starting town.
   */
  it("puts them only where they may be", () => {
    for (const players of PLAYER_COUNTS) {
      for (const [seed, map] of builtMaps(20, players, defaultRuleset(players), 90)) {
        assertMarkedSpaces(map, `${String(players)} players, seed ${String(seed)}`);
        const order = map.spaces.filter((id) => id in map.deposits);
        assert.deepEqual(Object.keys(map.deposits), order, "listed in the order of the spaces");
      }
    }
  });

  /**
   * Guards the deposit amounts: they are targets a map never goes past, except that stone takes the place of ore with no
   * hills for it; gold is the rarest; and none are placed when none are asked for.
   */
  it("places at most the set amounts of deposits", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const { map_stone_deposits: stone, map_ore_deposits: ore, map_gold_deposits: gold } = config;
      assert.ok(gold < ore && gold < stone);
      const maps = builtMaps(20, players, config, 90).map(([, map]) => map);
      for (const map of maps) {
        assert.ok(count(map, "ore") <= ore && count(map, "gold") <= gold);
        assert.ok(count(map, "stone") + count(map, "ore") <= stone + ore);
      }
      const full = maps.filter((map) => ROCK_KINDS.reduce((sum, kind) => sum + count(map, kind), 0) === stone + ore + gold);
      assert.ok(full.length * 2 >= maps.length, `${String(full.length)} of ${String(maps.length)} have all of them`);
    }
    const none = { map_stone_deposits: 0, map_ore_deposits: 0, map_gold_deposits: 0 };
    for (const [, map] of builtMaps(5, 4, resolveRuleset(none), 80)) {
      assert.ok(ROCK_KINDS.every((kind) => count(map, kind) === 0));
    }
  });

  /**
   * Guards the timber and fish amounts: no player gets more than the setting, players without room near their outer towns
   * get the rest near the start, and other settings are followed, down to none.
   */
  it("gives each player at most the set timber and fish spots", () => {
    const perSeat = (map: GameMap, kind: DepositKind): number[] =>
      map.domains.map((domain) => marksOf(map, domain).filter((id) => map.deposits[id] === kind).length);
    for (const players of PLAYER_COUNTS) {
      const maps = builtMaps(20, players, defaultRuleset(players), 90).map(([, map]) => map);
      for (const kind of ["timber", "fish"] as const) {
        const all = maps.flatMap((map) => perSeat(map, kind));
        assert.ok(all.every((spots) => spots <= 4), `${kind}: ${all.join()}`);
        assert.ok(all.filter((spots) => spots === 4).length * 2 > all.length, `${kind}: ${all.join()}`);
      }
      const other = { map_timber_spots: 1, map_start_timber_spots: 1, map_fish_spots: 0, map_start_fish_spots: 0 };
      for (const [, map] of builtMaps(5, players, resolveRuleset(other, players), 80)) {
        assert.ok(perSeat(map, "timber").every((spots) => spots <= 1));
        assert.equal(count(map, "fish"), 0);
      }
    }
  });

  /**
   * Guards that each deposit goes to the player with the least so far: whoever got one ends at most one deposit, or the
   * fairness limit, ahead of the poorest. Without this the richest had up to 7 times as much as the poorest.
   */
  it("shares deposits out so that no player gets far ahead by them", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const unjudged = { ...config, map_fair_edge_percent: 1000 };
      let shared = 0;
      for (const [seed, candidate] of built(20, 90, (each) => buildMap(each, players, unjudged))) {
        const { map } = candidate;
        const { worth } = measureMap(candidate, config);
        const least = Math.min(...worth);
        const most = Math.max(least + config.map_worth_deposit, (least * (100 + config.map_fair_worth_percent)) / 100);
        map.domains.forEach((domain, seat) => {
          if (marksOf(map, domain).some((id) => (ROCK_KINDS as readonly string[]).includes(map.deposits[id] as string))) {
            shared += 1;
            assert.ok((worth[seat] as number) <= most, `seed ${String(seed)}: ${worth.join()}`);
          }
        });
      }
      assert.ok(shared > 0);
    }
  });

  /**
   * Guards the ground that is added where a player has too little: on maps with no terrain at all, every player still
   * has 2 timber spots at the start and hills for a share of the deposits. The added ground is on no road and not next to
   * a hold or town, and none is added when the settings ask for none.
   */
  it("adds forest and hills where a player has too little", () => {
    for (const players of PLAYER_COUNTS) {
      const share = Math.floor(21 / players);
      const bare = resolveRuleset({ ...NO_FEATURES, map_stone_deposits: 18, map_ore_deposits: 0, map_gold_deposits: 3 }, players);
      for (const [seed, map] of builtMaps(5, players, bare, 80)) {
        const label = `${String(players)} players, seed ${String(seed)}`;
        for (const domain of map.domains) {
          const own = marksOf(map, domain);
          const start = own.filter((id) => map.deposits[id] === "timber" && near(id, homesOf(domain), 3));
          assert.ok(start.length >= 2, `${label}: ${String(start.length)} timber spots at the start`);
          const rocks = own.filter((id) => map.deposits[id] === "stone" || map.deposits[id] === "gold");
          assert.ok(rocks.length >= share, `${label}: ${String(rocks.length)} deposits`);
        }
        const onRoad = new Set(map.roads.flatMap(({ from, to }) => [from, to]));
        const settled = map.domains.flatMap((domain) => [...homesOf(domain), ...domain.outerTowns]);
        const added = map.spaces.filter((id) => map.terrain[id] !== "open");
        assert.ok(added.every((id) => !onRoad.has(id)), `${label}: on a road`);
        const hills = added.filter((id) => map.terrain[id] === "hills");
        const towns = map.domains.flatMap((domain) => [...domain.towns, ...domain.outerTowns]);
        assert.ok(hills.every((id) => !near(id, towns, 1)), `${label}: hills next to a town`);
        const forest = added.filter((id) => map.terrain[id] === "forest");
        assert.ok(forest.every((id) => !near(id, settled, 1)), `${label}: forest next to a hold or town`);
      }
    }
    const nothing = { ...NO_FEATURES, map_stone_deposits: 0, map_ore_deposits: 0, map_gold_deposits: 0, map_start_timber_spots: 0 };
    for (const [, map] of builtMaps(3, 4, resolveRuleset(nothing), 60)) {
      assert.ok(map.spaces.every((id) => map.terrain[id] === "open"));
    }
  });

  /** Guards that added hills lie beside mountains where there are any, so that ore has a place. */
  it("adds hills beside mountains first", () => {
    const config = resolveRuleset({ ...NO_FEATURES, map_mountain_percent: 20, map_range_hill_percent: 0 });
    const hills = builtMaps(10, 4, config, 80).flatMap(([, map]) =>
      map.spaces
        .filter((id) => map.terrain[id] === "hills")
        .map((id) => neighbourIds(map, id).some((next) => map.terrain[next] === "mountains")),
    );
    assert.ok(hills.length > 20 && hills.filter(Boolean).length * 2 > hills.length, String(hills.length));
  });
});
