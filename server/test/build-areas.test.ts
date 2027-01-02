/**
 * Covers where each seat's building range lies as the map shows it (`buildAreas`, #521, design MH-25): which spaces are
 * inside, whose they are, the capital and unclaimed towns, the range setting and a claimed town. The map is a row of
 * hexes "q,0": seat 0 holds "0,0", seat 1 holds "10,0", the towns are "2,0" (seat 0's), "8,0" (seat 1's) and "14,0"
 * (unclaimed, for seat 1), and "4,0" is the capital.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAreas, placeRefusal } from "../src/world/buildings.ts";
import { WorldMap } from "../src/world/game-map.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { storedMapOf, withTowns } from "./fixtures/map.ts";

const HEXES = Object.fromEntries(Array.from({ length: 21 }, (_, at) => [`${String(at - 3)},0`, { q: at - 3, r: 0 }]));
const GRID: StoredMap = { ...storedMapOf(HEXES, {}, [], ["0,0", "10,0"]), market: "4,0", capital: ["4,0"] };
const MAP = new WorldMap(withTowns(GRID, [["2,0"], ["8,0", "14,0"]]));
const TOWNS = [{ seat: 0, space: "2,0" }, { seat: 1, space: "8,0" }];

const row = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, at) => `${String(from + at)},0`);
const areasOf = (range: number, towns = TOWNS, map = MAP): Record<number, string[]> =>
  Object.fromEntries(buildAreas({ build_range_hexes: range }, map, towns).map(({ seat, spaces }) => [seat, spaces]));

describe("building ranges on the map", () => {
  /**
   * Guards the area being where a player can really build: within the range of the hold or an own town, the holds and
   * towns themselves included, the capital left out, and a space two seats are equally near in neither.
   */
  it("gives each space to the nearer seat and a tied one to nobody", () => {
    // "5,0" is 3 from seat 0's town and from seat 1's.
    assert.deepEqual(areasOf(3), {
      0: ["-3,0", "-2,0", "-1,0", "0,0", "1,0", "2,0", "3,0"],
      1: ["6,0", "7,0", "8,0", "9,0", "10,0", "11,0", "12,0", "13,0"],
    });
  });

  /** Guards the shown range following the setting of the building rule, not a number of its own. */
  it("follows the range setting", () => {
    assert.deepEqual(areasOf(1), {
      0: row(-1, 3),
      1: row(7, 11),
    });
    assert.deepEqual(areasOf(2)[1], row(6, 12));
  });

  /** Guards an unclaimed town giving nobody a range, and its range joining its owner's once it is claimed (#505). */
  it("counts a town only for its owner", () => {
    assert.ok(!areasOf(3)[1]?.includes("14,0"));
    assert.deepEqual(areasOf(3, [...TOWNS, { seat: 1, space: "14,0" }])[1], row(6, 17));
  });

  /** Guards the map's area and the building rule never disagreeing about which spaces are a seat's to build on. */
  it("matches what the building rule accepts", () => {
    // A timber spot everywhere, so that only the place can refuse a lumber camp.
    const deposits = Object.fromEntries(MAP.spaces.map((space) => [space, "timber" as const]));
    const spotted = new WorldMap({ ...withTowns(GRID, [["2,0"], ["8,0", "14,0"]]), deposits });
    const occupied = [...MAP.places.holds, ...MAP.places.towns].map(({ space }) => space);
    const areas = areasOf(3);
    for (const seat of [0, 1]) {
      for (const space of MAP.spaces.filter((each) => !occupied.includes(each))) {
        const allowed = placeRefusal({ build_range_hexes: 3 }, spotted, TOWNS, seat, space, "lumber_camp") === null;
        assert.equal(areas[seat]?.includes(space) === true, allowed, `seat ${String(seat)}, space ${space}`);
      }
    }
  });
});
