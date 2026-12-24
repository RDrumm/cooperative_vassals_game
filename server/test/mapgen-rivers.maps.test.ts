/** Covers the map generator's rivers over many seeds (#356, #358): their length, width and where they end. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSpaceId, spaceId } from "../src/world/mapgen.ts";
import type { GameMap } from "../src/world/mapgen.ts";
import { PLAYER_COUNTS, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import {
  generateMap,
  fromCentre,
  NO_FEATURES,
  only,
  ONE_RIVER,
  LONG_BRIDGES,
  riverLengths,
  BARE,
  spacesOf,
  groups,
  isJoinedLine,
  extent,
} from "./fixtures/mapgen.ts";

/** How many of a map's river hexes lie in a spot of each width: the shortest of the three straight lines through it. */
function riverWidths(map: GameMap): Map<number, number> {
  const river = new Set(spacesOf(map, "river"));
  const run = (id: string, q: number, r: number): number => {
    const hex = parseSpaceId(id);
    let steps = 0;
    while (river.has(spaceId({ q: hex.q + q * (steps + 1), r: hex.r + r * (steps + 1) }))) {
      steps += 1;
    }
    return steps;
  };
  const widths = new Map<number, number>();
  for (const id of river) {
    const width = Math.min(
      ...([[1, 0], [0, 1], [1, -1]] as const).map(([q, r]) => 1 + run(id, q, r) + run(id, -q, -r)),
    );
    widths.set(width, (widths.get(width) ?? 0) + 1);
  }
  return widths;
}

describe("map generator: rivers over many seeds", () => {
  /**
   * Guards rivers: joined lines from the map edge, no wider than set, on every map, and long on most. A few that soon
   * leave the map are short, which is kept (designer, 2026-12-18). They run through the capital on some maps but never
   * over the market (designer, 2026-12-19).
   */
  it("makes rivers long lines from the map edge, no wider than set", () => {
    const [shortest, longest] = riverLengths(8);
    let long = 0;
    let through = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: 1 });
      const hexes = spacesOf(map, "river");
      assert.ok(hexes.some((id) => fromCentre(id) === map.radius), `seed ${String(seed)}: no river at the map edge`);
      assert.ok(hexes.length <= longest);
      assert.ok(isJoinedLine(map, "river"), `seed ${String(seed)}: not one line`);
      assert.equal(map.terrain[map.market], "open");
      const inside = hexes.filter((id) => map.capital.includes(id));
      // More than clipping a corner of it.
      through += inside.length > map.capital.length ** 0.5 ? 1 : 0;
      const wide = only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: 3 });
      const widest = spacesOf(wide, "river");
      assert.equal(wide.terrain[wide.market], "open");
      assert.ok(widest.length <= 3 * hexes.length + 3, `seed ${String(seed)}: wider than three`);
      long += extent(hexes) >= shortest / 2 ? 1 : 0;
    }
    assert.ok(long / 300 > 0.85, `only ${String(long)} of 300 rivers are long`);
    assert.ok(through > 0, "no river runs through the capital");
  });

  /**
   * Guards river widths: 1 or 2, and with a width of 3 also short stretches of 3 (designer, 2026-12-19). A seed gives the
   * same course at every width, so a 2-wide river never has more than twice the hexes of its course. Over these 100 seeds
   * 4.3% of river hexes are in a spot 3 wide with stretches of at most 2 steps, against 1.6% with 1 step and 7.2% with 3.
   */
  it("widens rivers to three hexes for short stretches", () => {
    const total = new Map<number, number>();
    for (let seed = 0; seed < 100; seed += 1) {
      const hexes = (width: number): number =>
        spacesOf(only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES, map_river_width: width }), "river").length;
      const course = hexes(1);
      assert.ok(hexes(2) <= 2 * course, `seed ${String(seed)}: wider than two`);
      for (const [width, count] of riverWidths(only(seed, { ...BARE, ...ONE_RIVER, ...LONG_BRIDGES }))) {
        total.set(width, (total.get(width) ?? 0) + count);
      }
    }
    const share = (total.get(3) ?? 0) / [...total.values()].reduce((sum, count) => sum + count, 0);
    assert.ok(share > 0.03 && share < 0.055, `${String(share)} of the river hexes are three wide`);
  });

  /**
   * Guards that a river ends where it meets another (designer, 2026-12-19), instead of running on beside it as one wider
   * river. Over 300 seeds about 20 river hexes are in a spot more than 3 wide, against about 140 when rivers run on.
   */
  it("ends a river where it meets another", () => {
    let wide = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, map_rivers_per_1000_edge_hexes: defaultRuleset(8).map_rivers_per_1000_edge_hexes });
      for (const [width, count] of riverWidths(map)) {
        wide += width > 3 ? count : 0;
      }
    }
    assert.ok(wide < 60, `${String(wide)} river hexes in a spot more than 3 wide`);
  });

  /**
   * Guards that a river which ends where it meets another is joined to it, with no gap. These rivers are long enough to
   * cross the map, so each ends at the map edge or another river. A line that reaches `depth` hexes in from the edge and
   * comes back ends at least `depth` hexes from its source, so joined water that deep which has no two edge hexes that far
   * apart belongs to a river that stopped short.
   */
  it("joins a river to the one it ends at", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({
        ...NO_FEATURES,
        ...BARE,
        ...LONG_BRIDGES,
        map_rivers_per_1000_edge_hexes: 33,
        map_river_width: 3,
        map_river_min_length_percent: 200,
        map_river_max_length_percent: 200,
      }, players);
      for (let seed = 0; seed < 300; seed += 1) {
        const map = generateMap(seed, players, config);
        // A hold clears the river under it, which is no gap.
        const terrain = { ...map.terrain };
        for (const domain of map.domains) {
          terrain[domain.hold] = "river";
        }
        for (const water of groups({ ...map, terrain }, "river")) {
          const fromEdge = water.map((id) => map.radius - fromCentre(id));
          const banks = water.filter((id) => fromCentre(id) === map.radius);
          // The side hexes of a wide river can lie one hex deeper than its line.
          const depth = Math.max(...fromEdge) - 1;
          const isHoldAlone = banks.length === 0 && water.every((id) => map.terrain[id] !== "river");
          assert.ok(
            isHoldAlone || (banks.length > 0 && extent(banks) >= depth),
            `${String(players)} players, seed ${String(seed)}: a river stops short near ${water.at(-1) ?? ""}`,
          );
        }
      }
    }
  });
});
