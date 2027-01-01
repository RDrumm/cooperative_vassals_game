/**
 * A round hand-made map with room for raider camps (#573): every hex within `radius` of the centre, which is `hub`
 * (the market and capital); every other space is named by its hex, `q,r`.
 */
import type { StoredMap } from "../../src/world/game-map.ts";
import { hexDistance } from "../../src/world/mapgen.ts";
import type { Hex, MapTerrain } from "../../src/world/mapgen.ts";
import { storedMapOf } from "./map.ts";

const CENTRE = { q: 0, r: 0 };

export function discMap(
  radius: number,
  holds: readonly string[],
  terrain: Readonly<Record<string, MapTerrain>> = {},
): StoredMap {
  const hexes: Record<string, Hex> = {};
  for (let q = -radius; q <= radius; q += 1) {
    for (let r = -radius; r <= radius; r += 1) {
      if (hexDistance(CENTRE, { q, r }) <= radius) {
        hexes[q === 0 && r === 0 ? "hub" : `${String(q)},${String(r)}`] = { q, r };
      }
    }
  }
  return storedMapOf(hexes, terrain, [], holds);
}
