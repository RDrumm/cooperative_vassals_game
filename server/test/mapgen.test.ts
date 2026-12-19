/** Covers the map generator (#333, #346, #356): determinism, the three rings, holds, terrain shapes, roads, the ring road, towns, starting units and the `map_*` settings. */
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
/** Ring settings for the pinned map, whatever the defaults are now. */
const KNOWN_SETTINGS = { map_hold_spacing_hexes: 10, map_capital_radius_hexes: 2, map_outer_width_hexes: 5 };
const KNOWN_DIGEST = "96cc832eb88a3c0a50dc0f4c87a5724be366d7f7db4a96dddbba6800a3f58520";

const fromCentre = (id: string): number => hexDistance(CENTRE, parseSpaceId(id));

const NO_FEATURES = {
  map_forest_percent: 0,
  map_mountain_percent: 0,
  map_hill_group_percent: 0,
  map_lake_percent: 0,
  map_rivers_per_1000_edge_hexes: 0,
};

/** An 8-player map with only the features `amounts` asks for. */
function only(seed: number, amounts: Partial<Ruleset>): GameMap {
  return generateMap(seed, 8, resolveRuleset({ ...NO_FEATURES, ...amounts }, 8));
}

/** Amounts that give an 8-player map of the default size exactly one feature of a kind. */
const ONE_FOREST = { map_forest_percent: 2 };
const ONE_RANGE = { map_mountain_percent: 1 };
const ONE_HILL_GROUP = { map_hill_group_percent: 1 };
const ONE_LAKE = { map_lake_percent: 1 };
const ONE_RIVER = { map_rivers_per_1000_edge_hexes: 10 };

/** The shortest and longest river of a default game of `players`, in hexes. */
function riverLengths(players: 4 | 8): [number, number] {
  const config = defaultRuleset(players);
  const width = 2 * generateMap(1, players, config).radius + 1;
  return [config.map_river_min_length_percent, config.map_river_max_length_percent].map((percent) =>
    Math.round((width * percent) / 100),
  ) as [number, number];
}

/** Nothing is cleared but the holds, so the terrain is the same whatever else a later step draws. */
const BARE = { map_towns_per_domain: 0, map_starting_scouts: 0, map_starting_soldiers: 0, map_starting_builders: 0 };

const spacesOf = (map: GameMap, kind: MapTerrain): string[] => map.spaces.filter((id) => map.terrain[id] === kind);

/** The joined groups of spaces of one kind of terrain. */
function groups(map: GameMap, kind: MapTerrain): string[][] {
  const left = new Set(spacesOf(map, kind));
  const found: string[][] = [];
  for (const start of left) {
    left.delete(start);
    const group = [start];
    for (let head = 0; head < group.length; head += 1) {
      for (const next of neighbourIds(map, group[head] as string)) {
        if (left.delete(next)) {
          group.push(next);
        }
      }
    }
    found.push(group);
  }
  return found;
}

/**
 * Whether the hexes of a kind make one line: joined, once the holds cleared out of it are put back, and stretched out,
 * since a walk that stays within a sixth of a turn of its heading gains at least one hex of distance every two steps.
 */
function isJoinedLine(map: GameMap, kind: MapTerrain): boolean {
  const hexes = spacesOf(map, kind);
  const terrain = { ...map.terrain };
  for (const domain of map.domains) {
    terrain[domain.hold] = kind;
  }
  const holding = groups({ ...map, terrain }, kind).filter((group) => group.some((id) => map.terrain[id] === kind));
  return holding.length === 1 && extent(hexes) >= Math.floor((hexes.length - 1) / 2);
}

/** The most hex steps between any two of the spaces. */
function extent(ids: readonly string[]): number {
  const hexes = ids.map(parseSpaceId);
  return Math.max(...hexes.flatMap((from) => hexes.map((to) => hexDistance(from, to))));
}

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

  /** Guards generator version 3's whole output: a change to it needs a new MAP_GENERATOR_VERSION and a new digest. */
  it("keeps the map of a known seed", () => {
    const map = generateMap(1, 4, resolveRuleset(KNOWN_SETTINGS));
    assert.equal(map.generatorVersion, 3);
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

  /**
   * Guards the ring road (designer, 2026-12-19): on every map an undamaged road joins each hex of the capital's rim to the
   * next one round, and a capital of only the market has none.
   */
  it("runs a complete ring road along the capital's rim", () => {
    for (const players of PLAYER_COUNTS) {
      const config = defaultRuleset(players);
      const radius = config.map_capital_radius_hexes;
      for (let seed = 0; seed < 100; seed += 1) {
        const map = generateMap(seed, players, config);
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

  /**
   * Guards that every hold, town and starting unit stands on open ground and every hold and town is reachable by road,
   * over many seeds, also on a map crowded with every feature.
   */
  it("keeps holds, towns and units on open ground that roads reach", () => {
    const crowded = {
      map_forest_percent: 100,
      map_mountain_percent: 40,
      map_hill_group_percent: 40,
      map_lake_percent: 100,
      map_lake_max_hexes: 100,
      map_rivers_per_1000_edge_hexes: 100,
    };
    for (const players of PLAYER_COUNTS) {
      for (const [overrides, seeds] of [[{}, 100], [crowded, 5]] as const) {
        const config = resolveRuleset(overrides, players);
        for (let seed = 0; seed < seeds; seed += 1) {
          const map = generateMap(seed, players, config);
          const reached = byRoad(map, map.market);
          for (const domain of map.domains) {
            for (const id of [domain.hold, ...domain.towns, ...domain.units.map((unit) => unit.space)]) {
              assert.equal(map.terrain[id], "open", `${String(players)} players, seed ${String(seed)}: ${id}`);
              assert.ok(reached.has(id), `${String(players)} players, seed ${String(seed)}: no road to ${id}`);
            }
          }
        }
      }
    }
  });

  /** Guards the terrain gradient: an open capital, then rough and impassable ground rarer at the holds than beyond. */
  it("makes rough and impassable terrain more common farther out", () => {
    for (const players of PLAYER_COUNTS) {
      const maps = Array.from({ length: 30 }, (_, seed) => generateMap(seed, players, defaultRuleset(players)));
      const map = maps[0] as GameMap;
      const capital = Math.max(...map.capital.map(fromCentre));
      const holds = fromCentre((map.domains[0] as GameMap["domains"][number]).hold);
      for (const matches of [isRough, (terrain: MapTerrain): boolean => !isPassable(terrain)]) {
        assert.equal(share(maps, -1, capital, matches), 0);
        assert.ok(share(maps, capital, holds, matches) < share(maps, holds, map.radius, matches));
      }
      const kinds = new Set(maps.flatMap((each) => Object.values(each.terrain)));
      assert.deepEqual([...kinds].sort(), ["forest", "hills", "lake", "mountains", "open", "river"]);
    }
  });

  /** Guards the rules of each kind: what can be entered without a road, and what is rough. */
  it("classes lakes with rivers and mountains", () => {
    const kinds: MapTerrain[] = ["open", "forest", "hills", "mountains", "river", "lake"];
    assert.deepEqual(kinds.filter((kind) => !isPassable(kind)), ["mountains", "river", "lake"]);
    assert.deepEqual(kinds.filter(isRough), ["forest", "hills"]);
  });

  /** Guards forests and lakes: large joined clumps of forest, and lakes that are joined clumps smaller than them. */
  it("makes forests large clumps and lakes smaller ones", () => {
    const config = defaultRuleset(8);
    assert.ok(config.map_lake_max_hexes < config.map_forest_min_hexes);
    for (const [kind, one, smallest, largest] of [
      ["forest", ONE_FOREST, config.map_forest_min_hexes, config.map_forest_max_hexes],
      ["lake", ONE_LAKE, config.map_lake_min_hexes, config.map_lake_max_hexes],
    ] as const) {
      for (const seed of SEEDS) {
        const found = groups(only(seed, one), kind);
        // Holds, towns and units are cleared afterwards, so a clump may lose a few hexes or be cut.
        const total = found.reduce((sum, group) => sum + group.length, 0);
        assert.ok(total <= largest, `${kind}: ${String(total)} hexes`);
        assert.ok(Math.max(...found.map((group) => group.length)) >= smallest / 2, `${kind}, seed ${String(seed)}`);
      }
      // Over several seeds the clump is whole: most of its hexes are in the largest group.
      const whole = SEEDS.map((seed) => groups(only(seed, one), kind).length);
      assert.ok(whole.filter((count) => count === 1).length > SEEDS.length / 2, kind);
    }
  });

  /**
   * Guards rivers: joined lines from the map edge that stay out of the capital and no wider than set, on every map, and
   * long on most. A few that soon leave the map or meet the capital are short, which is kept (designer, 2026-12-18).
   */
  it("makes rivers long lines from the map edge, no wider than set", () => {
    const [shortest, longest] = riverLengths(8);
    let long = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_RIVER, map_river_width: 1 });
      const hexes = spacesOf(map, "river");
      assert.ok(hexes.some((id) => fromCentre(id) === map.radius), `seed ${String(seed)}: no river at the map edge`);
      assert.ok(hexes.length <= longest);
      assert.ok(isJoinedLine(map, "river"), `seed ${String(seed)}: not one line`);
      assert.ok(hexes.every((id) => !map.capital.includes(id)));
      const widest = spacesOf(only(seed, { ...BARE, ...ONE_RIVER, map_river_width: 3 }), "river");
      assert.ok(widest.length <= 3 * hexes.length + 3, `seed ${String(seed)}: wider than three`);
      long += extent(hexes) >= shortest / 2 ? 1 : 0;
    }
    assert.ok(long / 300 > 0.85, `only ${String(long)} of 300 rivers are long`);
  });

  /**
   * Guards ranges: a joined line of mountains, shorter than a river, with hills beside it when the chance is 100, on every
   * map, and stretched out rather than cut short on most (short ones are kept, designer, 2026-12-18).
   */
  it("makes mountain ranges short lines with hills beside them", () => {
    const config = defaultRuleset(8);
    assert.ok(config.map_range_max_length < riverLengths(8)[0]);
    let long = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_RANGE, map_range_hill_percent: 100 });
      const mountains = spacesOf(map, "mountains");
      assert.ok(mountains.length <= config.map_range_max_length);
      assert.ok(isJoinedLine(map, "mountains"), `seed ${String(seed)}: not one line`);
      const holds = new Set(map.domains.map((domain) => domain.hold));
      for (const id of mountains) {
        for (const next of neighbourIds(map, id).filter((each) => !holds.has(each) && !map.capital.includes(each))) {
          assert.ok(["mountains", "hills"].includes(map.terrain[next] as string), `${next} beside a mountain`);
        }
      }
      long += extent(mountains) >= config.map_range_min_length / 2 ? 1 : 0;
    }
    assert.ok(long / 300 > 0.65, `only ${String(long)} of 300 ranges are stretched out`);
  });

  /** Guards hills of their own (designer, 2026-12-18): with no mountains at all there are still groups of hills. */
  it("makes groups of hills without mountains", () => {
    for (const seed of SEEDS) {
      const map = only(seed, ONE_HILL_GROUP);
      const config = defaultRuleset(8);
      assert.equal(spacesOf(map, "mountains").length, 0);
      const found = groups(map, "hills");
      assert.ok(Math.max(...found.map((group) => group.length)) >= config.map_hill_group_min_hexes / 2, `seed ${String(seed)}`);
      assert.ok(spacesOf(map, "hills").length <= config.map_hill_group_max_hexes);
    }
  });

  /** Guards the amount settings: 0 of a feature means none of its terrain, and more means more of it. */
  it("follows each feature's amount", () => {
    for (const [kind, one, many] of [
      ["forest", ONE_FOREST, { map_forest_percent: 17 }],
      ["mountains", ONE_RANGE, { map_mountain_percent: 6 }],
      ["hills", ONE_HILL_GROUP, { map_hill_group_percent: 7 }],
      ["lake", ONE_LAKE, { map_lake_percent: 7 }],
      ["river", ONE_RIVER, { map_rivers_per_1000_edge_hexes: 74 }],
    ] as const) {
      const total = (amounts: Partial<Ruleset>): number =>
        SEEDS.reduce((sum, seed) => sum + spacesOf(only(seed, amounts), kind).length, 0);
      assert.equal(total({}), 0, kind);
      const few = total(one);
      assert.ok(few > 0 && total(many) > few * 3, `${kind}: ${String(few)} then ${String(total(many))}`);
    }
  });

  /**
   * Guards that terrain scales with the map (designer, 2026-12-19): with the same settings, forests drawn alone cover
   * about their percentage of the land outside the capital on a small map and on one about twice as wide, less what
   * overlaps, and the default rivers cover about the same share of both.
   */
  it("keeps the share of terrain on a larger map", () => {
    const large = { map_hold_spacing_hexes: 12, map_capital_radius_hexes: 8, map_outer_width_hexes: 20 };
    const covered = (kind: MapTerrain, overrides: Partial<Ruleset>): number => {
      const maps = Array.from({ length: 30 }, (_, seed) => only(seed, { ...BARE, ...overrides }));
      return share(maps, (maps[0] as GameMap).capital.length === 61 ? 4 : 8, 100, (terrain) => terrain === kind);
    };
    for (const size of [{}, large]) {
      const forest = covered("forest", { map_forest_percent: 20, ...size });
      assert.ok(forest > 0.14 && forest <= 0.21, `forest covers ${String(forest)}`);
    }
    const rivers = { map_rivers_per_1000_edge_hexes: defaultRuleset(8).map_rivers_per_1000_edge_hexes };
    const ratio = covered("river", { ...rivers, ...large }) / covered("river", rivers);
    assert.ok(ratio > 0.75 && ratio < 1.25, `rivers: ${String(ratio)} times the share`);
  });

  /** Guards the size settings: over many maps a lone lake takes every size from its smallest to its largest, and no other. */
  it("draws sizes from the smallest to the largest", () => {
    const sizes = new Set<number>();
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, ...ONE_LAKE, map_lake_min_hexes: 7, map_lake_max_hexes: 10 });
      const domainsFree = map.domains.every((domain) => neighbourIds(map, domain.hold).every((id) => map.terrain[id] === "open"));
      if (domainsFree) {
        sizes.add(spacesOf(map, "lake").length);
      }
    }
    assert.deepEqual([...sizes].sort((a, b) => a - b), [7, 8, 9, 10]);
  });

  /** Guards the pull towards the map edge (designer, 2026-12-18): the stronger it is, the less forest is near the holds. */
  it("pulls terrain outwards by the set strength", () => {
    const near = [0, 1, 2, 3].map((pull) => {
      const maps = Array.from({ length: 100 }, (_, seed) =>
        only(seed, { ...BARE, map_forest_percent: 20, map_outward_pull: pull }),
      );
      return share(maps, 4, 8, (terrain) => terrain === "forest");
    });
    assert.deepEqual(near, [...near].sort((a, b) => b - a));
    assert.ok((near[0] as number) > 2 * (near[2] as number), near.join(", "));
  });

  /** Guards the bound on the work a map takes: settings that ask for too many features are refused, with the way out. */
  it("refuses more features than a map may have", () => {
    const tiny = { map_forest_percent: 100, map_forest_min_hexes: 1, map_forest_max_hexes: 1 };
    assert.throws(() => only(1, tiny), /forests are too many \(at most 200\)/);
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
      ["map_outward_pull", 0, 3],
      ["map_forest_percent", 0, 100],
      ["map_forest_min_hexes", 1, 200],
      ["map_forest_max_hexes", 1, 200],
      ["map_mountain_percent", 0, 100],
      ["map_range_min_length", 1, 80],
      ["map_range_max_length", 1, 80],
      ["map_range_hill_percent", 0, 100],
      ["map_hill_group_percent", 0, 100],
      ["map_hill_group_min_hexes", 1, 200],
      ["map_hill_group_max_hexes", 1, 200],
      ["map_lake_percent", 0, 100],
      ["map_lake_min_hexes", 1, 200],
      ["map_lake_max_hexes", 1, 200],
      ["map_rivers_per_1000_edge_hexes", 0, 100],
      ["map_river_min_length_percent", 1, 200],
      ["map_river_max_length_percent", 1, 200],
      ["map_river_width", 1, 3],
      ["map_starting_scouts", 0, 10],
      ["map_starting_soldiers", 0, 10],
      ["map_starting_builders", 0, 10],
    ];
    assert.deepEqual(
      bounds.map(([key]) => key).sort(),
      Object.keys(DEFAULT_RULESET).filter((key) => key.startsWith("map_")).sort(),
    );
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

  /** Guards that hill groups are painted around mountains, never over them: adding groups removes no mountain. */
  it("leaves mountains as they are under hill groups", () => {
    for (const seed of SEEDS) {
      const without = only(seed, { ...BARE, map_mountain_percent: 4 });
      const crowded = only(seed, { ...BARE, map_mountain_percent: 4, map_hill_group_percent: 80 });
      assert.ok(spacesOf(crowded, "hills").length > spacesOf(without, "hills").length);
      assert.deepEqual(spacesOf(crowded, "mountains"), spacesOf(without, "mountains"));
    }
  });

  /**
   * Guards river widths up to 3. A seed gives the same course at every width, so the hexes of a river can be counted
   * against its course: a 2-wide one never passes twice as many, and some 3-wide ones do.
   */
  it("widens rivers to three hexes", () => {
    let widest = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const hexes = (width: number): number =>
        spacesOf(only(seed, { ...BARE, ...ONE_RIVER, map_river_width: width }), "river").length;
      const course = hexes(1);
      assert.ok(hexes(2) <= 2 * course, `seed ${String(seed)}: wider than two`);
      widest = Math.max(widest, hexes(3) / course);
    }
    assert.ok(widest > 2.2, `no river reaches three wide: ${String(widest)}`);
  });

  /** Guards that river width is set for each size of game (designer, 2026-12-19): at most 2 with 4 players and 3 with 8. */
  it("makes rivers narrower on the smaller map", () => {
    assert.equal(defaultRuleset(4).map_river_width, 2);
    assert.equal(defaultRuleset(8).map_river_width, 3);
  });

  /**
   * Guards that a river ends where it meets another (designer, 2026-12-19), instead of running on beside it as one wider
   * river. Over 300 seeds about 70 river hexes are in a spot more than 3 wide, against about 480 when rivers run on.
   */
  it("ends a river where it meets another", () => {
    let wide = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const map = only(seed, { ...BARE, map_rivers_per_1000_edge_hexes: defaultRuleset(8).map_rivers_per_1000_edge_hexes });
      const river = new Set(spacesOf(map, "river"));
      const run = (id: string, q: number, r: number): number => {
        const hex = parseSpaceId(id);
        let steps = 0;
        while (river.has(spaceId({ q: hex.q + q * (steps + 1), r: hex.r + r * (steps + 1) }))) {
          steps += 1;
        }
        return steps;
      };
      for (const id of river) {
        const widths = ([[1, 0], [0, 1], [1, -1]] as const).map(([q, r]) => 1 + run(id, q, r) + run(id, -q, -r));
        wide += Math.min(...widths) > 3 ? 1 : 0;
      }
    }
    assert.ok(wide < 200, `${String(wide)} river hexes in a spot more than 3 wide`);
  });

  /**
   * Guards that a river which ends where it meets another is joined to it, with no gap. These rivers are long enough to
   * cross the map, so each ends at the map edge, the capital or another river. A line that reaches `depth` hexes in from
   * the edge and comes back ends at least `depth` hexes from its source, so joined water that deep which neither reaches
   * the capital nor has two edge hexes that far apart belongs to a river that stopped short.
   */
  it("joins a river to the one it ends at", () => {
    for (const players of PLAYER_COUNTS) {
      const config = resolveRuleset({
        ...NO_FEATURES,
        ...BARE,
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
          const atCapital = water.some((id) => fromCentre(id) === config.map_capital_radius_hexes + 1);
          // The side hexes of a wide river can lie one hex deeper than its line.
          const depth = Math.max(...fromEdge) - 1;
          const isHoldAlone = banks.length === 0 && water.every((id) => map.terrain[id] !== "river");
          assert.ok(
            isHoldAlone || atCapital || (banks.length > 0 && extent(banks) >= depth),
            `${String(players)} players, seed ${String(seed)}: a river stops short near ${water.at(-1) ?? ""}`,
          );
        }
      }
    }
  });

  /**
   * Guards that features spread out. Of 8 lakes on a 4-player map, over 100 seeds, few touch: they make about 7.3
   * separate waters on average, against under 6 when each start is a single pick.
   */
  it("spreads features apart", () => {
    let waters = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const config = resolveRuleset({ ...NO_FEATURES, ...BARE, map_lake_percent: 12 }, 4);
      waters += groups(generateMap(seed, 4, config), "lake").length;
    }
    assert.ok(waters / 100 > 6.6, `${String(waters / 100)} waters on average`);
  });

  /**
   * Guards that clumps grow compact. In a forest of about 40 hexes, over 100 seeds, a hex has about 4.6 forest
   * neighbours on average, against about 3.7 when a clump grows without favouring filled-in hexes.
   */
  it("grows compact clumps", () => {
    let total = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      const map = only(seed, { ...BARE, map_forest_percent: 4, map_forest_min_hexes: 30, map_forest_max_hexes: 50 });
      const forest = spacesOf(map, "forest");
      const beside = forest.flatMap((id) => neighbourIds(map, id).filter((next) => map.terrain[next] === "forest"));
      total += beside.length / forest.length;
    }
    assert.ok(total / 100 > 4.2, `${String(total / 100)} neighbours on average`);
  });

  /** Guards that a stored ruleset of this version is read as it is, and any other is refused by its version. */
  it("refuses a ruleset stored by another version", () => {
    assert.deepEqual(parseStoredRuleset({ ...DEFAULT_RULESET }), DEFAULT_RULESET);
    for (const version of [9, 10, DEFAULT_RULESET.version + 1]) {
      assert.throws(() => parseStoredRuleset({ ...DEFAULT_RULESET, version }), new RegExp(`version ${String(version)} is not supported`));
    }
    assert.throws(() => parseStoredRuleset({ ...DEFAULT_RULESET, extra: 1 }), /unknown setting "extra"/);
    assert.throws(() => parseStoredRuleset(null), RulesetError);
  });

  /** Guards the ranges of the map settings: no features at all is allowed, and a value past its range or a smallest size above the largest is refused. */
  it("validates the map settings", () => {
    assert.equal(resolveRuleset(NO_FEATURES).map_rivers_per_1000_edge_hexes, 0);
    assert.throws(() => resolveRuleset({ map_hold_spacing_hexes: 31 }), /map_hold_spacing_hexes must be a whole number from 2 to 30/);
    assert.throws(() => resolveRuleset({ map_lake_min_hexes: 11 }), /map_lake_min_hexes must be at most map_lake_max_hexes/);
    assert.equal(resolveRuleset({ map_lake_min_hexes: 10 }).map_lake_min_hexes, 10);
  });
});
