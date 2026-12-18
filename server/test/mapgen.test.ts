/** Covers the map generator (#333): determinism, the three rings, holds, terrain, roads, towns, starting units and the `map_*` settings. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { sharesSide } from "./fixtures/map.ts";
import {
  generateMap,
  hexDistance,
  isPassable,
  isRough,
  neighbourIds,
  parseSpaceId,
  spaceId,
} from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import {
  DEFAULT_RULESET,
  PLAYER_COUNTS,
  RulesetError,
  defaultRuleset,
  parseRuleset,
  parseStoredRuleset,
  resolveRuleset,
} from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";

const CENTRE = { q: 0, r: 0 };
const SEEDS = [0, 1, 2, 3, 42, 1234, 99_999, 4_294_967_295];
/** The settings version 1 was first pinned with, whatever the defaults are now. */
const KNOWN_SETTINGS = { map_hold_spacing_hexes: 10, map_capital_radius_hexes: 2, map_outer_width_hexes: 5 };
const KNOWN_DIGEST = "a98609eba4d074f1233f20f197b5bfd90f52133f8771d515f61da2e3e7ae5b09";

const fromCentre = (id: string): number => hexDistance(CENTRE, parseSpaceId(id));

/** The spaces reachable from `start` along roads without entering a space `avoid` refuses. */
function byRoad(map: GameMap, start: string, avoid: (next: string, at: string) => boolean = () => false): Set<string> {
  const reached = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head] as string;
    for (const road of map.roads) {
      const next = road.from === at ? road.to : road.to === at ? road.from : undefined;
      if (next !== undefined && !reached.has(next) && !avoid(next, at)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

/** The edge spaces straight out from a hold: the nearest to the point where the ray from the centre through it ends. */
function straightOut(map: GameMap, hold: string): string[] {
  const { q, r } = parseSpaceId(hold);
  const scale = map.radius / fromCentre(hold);
  const gaps = map.spaces
    .filter((id) => fromCentre(id) === map.radius)
    .map((id) => ({ id, gap: hexDistance({ q: q * scale, r: r * scale }, parseSpaceId(id)) }));
  const nearest = Math.min(...gaps.map((each) => each.gap));
  return gaps.filter((each) => each.gap < nearest + 1e-6).map((each) => each.id);
}

/** Whether a road leads from `from` to `to` with every step one hex closer to `to`, as the generator builds its roads. */
function directRoad(map: GameMap, from: string, to: string): boolean {
  const left = (id: string): number => hexDistance(parseSpaceId(id), parseSpaceId(to));
  return byRoad(map, from, (next, at) => left(next) >= left(at)).has(to);
}

/** The share of the spaces at more than `from` and at most `to` steps from the centre whose terrain matches. */
function share(maps: readonly GameMap[], from: number, to: number, matches: (terrain: MapTerrain) => boolean): number {
  let total = 0;
  let found = 0;
  for (const map of maps) {
    for (const id of map.spaces) {
      const distance = fromCentre(id);
      if (distance > from && distance <= to) {
        total += 1;
        found += matches(map.terrain[id] as MapTerrain) ? 1 : 0;
      }
    }
  }
  return found / total;
}

describe("map generator", () => {
  /** Guards determinism: a seed and player count always give the same map, and another seed gives another. */
  it("gives the same map for the same seed and player count", () => {
    for (const players of PLAYER_COUNTS) {
      const first = generateMap(7, players, defaultRuleset(players));
      assert.deepEqual(generateMap(7, players, defaultRuleset(players)), first);
      assert.notDeepEqual(generateMap(8, players, defaultRuleset(players)), first);
      assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
    }
  });

  /** Guards generator version 1's whole output: a change to it needs a new MAP_GENERATOR_VERSION and a new digest. */
  it("keeps the map of a known seed", () => {
    const map = generateMap(1, 4, resolveRuleset(KNOWN_SETTINGS));
    assert.equal(map.generatorVersion, 1);
    assert.equal(createHash("sha256").update(JSON.stringify(map)).digest("hex"), KNOWN_DIGEST);
  });

  /** Guards the grid: a full hexagon around the market, with neighbours exactly where hexes share a side. */
  it("is a hexagon of spaces around the market", () => {
    const map = generateMap(3, 8, defaultRuleset(8));
    assert.equal(map.market, "0,0");
    assert.equal(map.spaces.length, 3 * map.radius * (map.radius + 1) + 1);
    assert.equal(new Set(map.spaces).size, map.spaces.length);
    assert.deepEqual(Object.keys(map.terrain), map.spaces);
    assert.equal(neighbourIds(map, "0,0").length, 6);
    assert.equal(neighbourIds(map, spaceId({ q: map.radius, r: 0 })).length, 3);
    for (const road of map.roads) {
      assert.ok(sharesSide(parseSpaceId(road.from), parseSpaceId(road.to)));
      assert.ok(map.spaces.includes(road.from) && map.spaces.includes(road.to));
      assert.equal(road.condition, 100);
    }
  });

  /** Guards that the capital's radius and the outer ring's width are exactly their settings, and the capital a full hexagon. */
  it("gives the capital and the outer ring their configured size", () => {
    for (const [capital, outer] of [[0, 1], [2, 6]] as const) {
      for (const players of PLAYER_COUNTS) {
        const config = resolveRuleset({ map_capital_radius_hexes: capital, map_outer_width_hexes: outer }, players);
        const map = generateMap(5, players, { ...config, map_hold_spacing_hexes: 10 });
        assert.equal(Math.max(...map.capital.map(fromCentre)), capital);
        assert.equal(map.capital.length, 3 * capital * (capital + 1) + 1);
        assert.equal(map.radius - fromCentre((map.domains[0] as GameMap["domains"][number]).hold), outer);
      }
    }
  });

  /** Guards hold placement for every player count: equally far from the centre, within a hex of the set spacing from each neighbour. */
  it("places holds evenly on one ring", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      for (const seed of SEEDS) {
        const map = generateMap(seed, players, config);
        const holds = map.domains.map((domain) => parseSpaceId(domain.hold));
        assert.deepEqual(
          map.domains.map((domain) => domain.seat),
          [...Array(players).keys()],
        );
        assert.equal(new Set(holds.map((hold) => hexDistance(CENTRE, hold))).size, 1);
        holds.forEach((hold, seat) => {
          const gap = hexDistance(hold, holds[(seat + 1) % players] as typeof hold);
          assert.ok(Math.abs(gap - config.map_hold_spacing_hexes) <= 1, `${String(players)} players: a gap of ${String(gap)}`);
        });
      }
    }
  });

  /** Guards that the spacing setting is followed, so the designer can tune it. */
  it("follows the spacing setting", () => {
    for (const spacing of [9, 14]) {
      for (const players of PLAYER_COUNTS) {
        const map = generateMap(11, players, resolveRuleset({ map_hold_spacing_hexes: spacing }, players));
        const [first, second] = map.domains.map((domain) => parseSpaceId(domain.hold));
        const gap = hexDistance(first as typeof CENTRE, second as typeof CENTRE);
        assert.ok(Math.abs(gap - spacing) <= 1, `${String(players)} players: a gap of ${String(gap)}`);
      }
    }
  });

  /**
   * Guards the roads: from each hold one reaches the market, one runs directly to the edge straight out from that hold
   * (so another seat's road cannot stand in for it), and its towns are reached without crossing the capital.
   */
  it("connects every hold to the capital, the map edge and its towns by road", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      for (const seed of SEEDS) {
        const map = generateMap(seed, players, config);
        const capital = new Set(map.capital);
        for (const domain of map.domains) {
          assert.ok(byRoad(map, domain.hold).has(map.market), "no road to the capital");
          const outside = byRoad(map, domain.hold, (id) => capital.has(id));
          assert.ok(
            straightOut(map, domain.hold).some((exit) => directRoad(map, domain.hold, exit)),
            `${String(players)} players, seed ${String(seed)}, seat ${String(domain.seat)}: no road to the map edge`,
          );
          for (const town of domain.towns) {
            assert.ok(outside.has(town), "no road to a town");
          }
        }
      }
    }
  });

  /** Guards the towns: two per domain (config), near their own hold, outside the capital and not on one another. */
  it("puts the configured number of towns near each hold", () => {
    for (const count of [2, 3]) {
      const map = generateMap(2, 8, resolveRuleset({ map_towns_per_domain: count }, 8));
      const towns = map.domains.flatMap((domain) => domain.towns);
      assert.equal(new Set([...towns, ...map.domains.map((domain) => domain.hold)]).size, 8 * (count + 1));
      for (const domain of map.domains) {
        assert.equal(domain.towns.length, count);
        for (const town of domain.towns) {
          assert.equal(hexDistance(parseSpaceId(town), parseSpaceId(domain.hold)), 3);
          assert.ok(!map.capital.includes(town));
        }
      }
    }
  });

  /** Guards the starting units: a Scout, a Soldier and a Builder by default (config), beside the hold, on its roads. */
  it("starts each seat with its units beside the hold", () => {
    const map = generateMap(4, 8, defaultRuleset(8));
    for (const domain of map.domains) {
      assert.deepEqual(
        domain.units.map((unit) => unit.kind),
        ["scout", "soldier", "builder"],
      );
      for (const unit of domain.units) {
        assert.equal(hexDistance(parseSpaceId(unit.space), parseSpaceId(domain.hold)), 1);
        assert.ok(byRoad(map, domain.hold).has(unit.space));
      }
    }
    const more = generateMap(4, 4, resolveRuleset({ map_starting_scouts: 0, map_starting_soldiers: 6 }));
    assert.equal(more.domains[0]?.units.length, 7);
  });

  /** Guards that no hold, town or starting unit is ever on impassable terrain, even on a map that is mostly impassable. */
  it("never puts a hold, town or unit on impassable terrain", () => {
    const harsh = {
      map_impassable_percent_at_holds: 100,
      map_impassable_percent_at_edge: 100,
      map_rough_percent_at_holds: 0,
      map_rough_percent_at_edge: 0,
    };
    for (const overrides of [{}, harsh]) {
      for (const players of PLAYER_COUNTS) {
        const config = resolveRuleset(overrides, players);
        for (const seed of SEEDS) {
          const map = generateMap(seed, players, config);
          for (const domain of map.domains) {
            for (const id of [domain.hold, ...domain.towns, ...domain.units.map((unit) => unit.space)]) {
              assert.ok(isPassable(map.terrain[id] as MapTerrain), `${id} is impassable`);
            }
          }
        }
      }
    }
  });

  /** Guards the terrain gradient: an open capital, then rough and impassable ground rarer at the holds than beyond. */
  it("makes rough and impassable terrain more common farther out", () => {
    for (const players of PLAYER_COUNTS) {
      const maps = SEEDS.map((seed) => generateMap(seed, players, defaultRuleset(players)));
      const map = maps[0] as GameMap;
      const capital = Math.max(...map.capital.map(fromCentre));
      const holds = fromCentre((map.domains[0] as GameMap["domains"][number]).hold);
      for (const matches of [isRough, (terrain: MapTerrain): boolean => !isPassable(terrain)]) {
        assert.equal(share(maps, -1, capital, matches), 0);
        assert.ok(share(maps, capital, holds, matches) < share(maps, holds, map.radius, matches));
      }
      const kinds = new Set(maps.flatMap((each) => Object.values(each.terrain)));
      assert.deepEqual([...kinds].sort(), ["forest", "hills", "mountains", "open", "river"]);
    }
  });

  /** Guards the refusals: a player count other than 4 or 8, a bad seed, and settings under which things do not fit. */
  it("refuses bad arguments and settings that do not fit", () => {
    for (const players of [0, 3, 5, 6, 7, 9, 12, 4.5, Number.NaN]) {
      assert.throws(() => generateMap(1, players, DEFAULT_RULESET), /players must be 4 or 8/);
    }
    assert.throws(() => generateMap(-1, 4, DEFAULT_RULESET), RangeError);
    assert.throws(() => parseSpaceId("hub"), /is not a space id/);
    assert.throws(
      () => generateMap(1, 4, resolveRuleset({ map_hold_spacing_hexes: 3 })),
      /too close to the capital/,
    );
    assert.throws(
      () => generateMap(1, 4, resolveRuleset({ map_town_distance_hexes: 2, map_towns_per_domain: 6, map_hold_spacing_hexes: 8, map_capital_radius_hexes: 0 })),
      /no room for every town/,
    );
  });

  /** Guards each map setting's lowest and highest value, which also bound how large a generated map can get. */
  it("accepts each map setting at its bounds and refuses one past them", () => {
    const bounds: readonly (readonly [keyof Ruleset, number, number])[] = [
      ["map_hold_spacing_hexes", 2, 30],
      ["map_capital_radius_hexes", 0, 20],
      ["map_outer_width_hexes", 1, 30],
      ["map_towns_per_domain", 0, 6],
      ["map_town_distance_hexes", 2, 10],
      ["map_rough_percent_at_holds", 0, 100],
      ["map_rough_percent_at_edge", 0, 100],
      ["map_impassable_percent_at_holds", 0, 100],
      ["map_impassable_percent_at_edge", 0, 100],
      ["map_starting_scouts", 0, 10],
      ["map_starting_soldiers", 0, 10],
      ["map_starting_builders", 0, 10],
    ];
    assert.deepEqual(
      bounds.map(([key]) => key).sort(),
      Object.keys(DEFAULT_RULESET).filter((key) => key.startsWith("map_")).sort(),
    );
    // Only the setting's own range is checked here: the rules between the terrain odds may also complain.
    const rangeProblem = (key: keyof Ruleset, value: number): string | undefined => {
      try {
        parseRuleset({ ...DEFAULT_RULESET, [key]: value });
      } catch (error) {
        assert.ok(error instanceof RulesetError);
        return error.problems.find((problem) => problem.startsWith(`${key} must be a whole number`));
      }
      return undefined;
    };
    for (const [key, min, max] of bounds) {
      const refusal = `${key} must be a whole number from ${String(min)} to ${String(max)}`;
      assert.equal(rangeProblem(key, min), undefined);
      assert.equal(rangeProblem(key, max), undefined);
      assert.equal(rangeProblem(key, min - 1), refusal);
      assert.equal(rangeProblem(key, max + 1), refusal);
    }
  });

  /** Guards that each size of game has its own layout, that only the map settings differ, and that overrides win at every size. */
  it("has default settings for each size of game", () => {
    const shared = (config: Ruleset): [string, unknown][] =>
      Object.entries(config).filter(([key]) => !key.startsWith("map_"));
    assert.deepEqual(defaultRuleset(4), DEFAULT_RULESET);
    assert.notDeepEqual(defaultRuleset(8), DEFAULT_RULESET);
    for (const players of PLAYER_COUNTS) {
      assert.deepEqual(resolveRuleset({}, players), defaultRuleset(players));
      assert.deepEqual(shared(defaultRuleset(players)), shared(DEFAULT_RULESET));
      assert.equal(resolveRuleset({ map_outer_width_hexes: 3 }, players).map_outer_width_hexes, 3);
    }
  });

  /** Guards games made before #350: a stored version 7 ruleset keeps its own numbers, and one that is broken is still refused. */
  it("reads a ruleset stored by version 7", () => {
    const kept = Object.fromEntries(
      Object.entries(DEFAULT_RULESET).filter(([key]) => !/capital_radius|outer_width/.test(key)),
    );
    const stored = {
      ...kept,
      version: 7,
      bearers_per_seat: 4,
      map_capital_radius_base_hexes: 2,
      map_capital_radius_players_per_hex: 4,
      map_outer_width_base_hexes: 3,
      map_outer_width_players_per_hex: 2,
    };
    const read = parseStoredRuleset(stored);
    assert.deepEqual(read, { ...kept, bearers_per_seat: 4, map_capital_radius_hexes: 2, map_outer_width_hexes: 3 });
    assert.deepEqual(parseStoredRuleset(read), read);
    assert.throws(() => parseStoredRuleset({ ...stored, bearers_per_seat: 0 }), /bearers_per_seat/);
    assert.throws(() => parseStoredRuleset({ ...stored, version: 8 }), /unknown setting/);
    assert.throws(() => parseStoredRuleset({ ...stored, extra: 1 }), /unknown setting "extra"/);
    assert.throws(() => parseStoredRuleset(null), RulesetError);
  });

  /** Guards the ranges of the map settings: zero odds are allowed, odds must not fall outward or pass 100 in total. */
  it("validates the map settings", () => {
    assert.equal(resolveRuleset({ map_impassable_percent_at_holds: 0 }).map_impassable_percent_at_holds, 0);
    assert.throws(() => resolveRuleset({ map_hold_spacing_hexes: 31 }), /map_hold_spacing_hexes must be a whole number from 2 to 30/);
    assert.throws(
      () => resolveRuleset({ map_rough_percent_at_holds: 60 }),
      /map_rough_percent_at_edge must be at least map_rough_percent_at_holds/,
    );
    assert.throws(
      () => resolveRuleset({ map_rough_percent_at_edge: 80 }),
      /map_rough_percent_at_edge and map_impassable_percent_at_edge must total at most 100/,
    );
  });
});
