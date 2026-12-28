/**
 * Covers the generator's grid and travel time search (#368): hex numbers and neighbours, and that its times are those
 * of the game's own movement, so that the two cannot drift apart.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorldMap } from "../src/world/game-map.ts";
import { HexGrid, TravelTimes } from "../src/world/map-grid.ts";
import { generateMap } from "../src/world/map-pick.ts";
import { canCross, groundUnder, hexDistance, parseSpaceId } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import { hopTimeMs, travelTimesMs, unitPace } from "../src/world/movement.ts";
import { PLAYER_COUNTS, defaultRuleset } from "../src/world/ruleset.ts";

const DIRECTIONS: readonly (readonly [number, number])[] = [
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
  [1, 0],
  [0, 1],
];

function gridOf(map: GameMap): HexGrid {
  return new HexGrid(map.radius, map.spaces.map(parseSpaceId), map.spaces, DIRECTIONS);
}

describe("map grid", () => {
  /** Guards the numbering: each hex has its space's number, and its neighbours are the hexes a step away on the map. */
  it("numbers the hexes and their neighbours", () => {
    const map = generateMap(3, 4, defaultRuleset(4));
    const grid = gridOf(map);
    grid.hexes.forEach((hex, at) => {
      assert.equal(grid.of(hex), at);
      assert.equal(grid.numberOf(map.spaces[at] as string), at);
      const beside = [...grid.around.slice(6 * at, 6 * at + 6)].filter((next) => next >= 0);
      const near = grid.hexes.filter((other) => hexDistance(hex, other) === 1);
      assert.deepEqual(beside.sort((a, b) => a - b), near.map((other) => grid.of(other)));
    });
    assert.equal(grid.of({ q: map.radius + 1, r: 0 }), -1);
    assert.equal(grid.of({ q: map.radius, r: map.radius }), -1);
  });

  /**
   * Guards that the search takes exactly the time the game's movement does, from a hold to places all over generated
   * maps and back, with their mountains and water. A place movement cannot reach, or past the limit, is Infinity.
   */
  it("takes as long as the game's movement does", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const pace = unitPace(config);
      for (let seed = 0; seed < 3; seed += 1) {
        const map = generateMap(seed, players, config);
        const times = new TravelTimes(
          gridOf(map),
          (rough, road) => hopTimeMs(pace, rough ? "rough" : "open", road ? { condition: 100 } : null),
          canCross,
        );
        map.spaces.forEach((id, at) => {
          const terrain = map.terrain[id] as MapTerrain;
          times.terrain[at] = terrain;
          times.rough[at] = groundUnder(terrain) === "rough" ? 1 : 0;
        });
        map.roads.forEach(({ from, to }) => {
          times.addRoad(from, to);
        });
        const hold = map.domains[0]?.hold as string;
        // Not the hold itself: the trip to it takes 0, so "past the limit" means nothing there.
        const targets = map.spaces.filter((id, at) => at % 17 === 0 && id !== hold);
        const world = new WorldMap(map);
        const expected = travelTimesMs(pace, world, hold, targets, Number.MAX_SAFE_INTEGER);
        const found = [...times.from(map.spaces.indexOf(hold))];
        let unreached = 0;
        for (const target of targets) {
          const ms = expected.get(target);
          const at = map.spaces.indexOf(target);
          const label = `${String(players)} players, seed ${String(seed)}: ${target}`;
          unreached += ms === undefined ? 1 : 0;
          assert.equal(found[at], ms ?? Infinity, label);
          const back = travelTimesMs(pace, world, target, [hold], Number.MAX_SAFE_INTEGER).get(hold);
          assert.equal(times.from(map.spaces.indexOf(hold), Infinity, true)[at], back ?? Infinity, `${label}, back`);
          assert.equal(times.from(map.spaces.indexOf(hold), (ms ?? 1) - 1)[at], Infinity, `${label}, past the limit`);
        }
        assert.ok(unreached < targets.length / 2);
      }
    }
  });
});
