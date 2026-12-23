/** Covers the database-free parts of the world core: GameClock (pause, speed, advance, jump), the seeded Rng, the ruleset snapshot validation, the fixed map data, `WorldMap.reachable` and its `version` tag. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FakeWallClock, GameClock } from "../src/world/clock.ts";
import type { ClockState } from "../src/world/clock.ts";
import { EDGES, SEAT_HOLDS, SPACES, holdForSeat, storedMapOf } from "./fixtures/map.ts";
import { WorldMap } from "../src/world/game-map.ts";
import { Rng } from "../src/world/rng.ts";
import { DEFAULT_RULESET, RulesetError, parseRuleset, resolveRuleset } from "../src/world/ruleset.ts";

function newClock(wall: FakeWallClock, overrides: Partial<ClockState> = {}): GameClock {
  return new GameClock({ baseGameMs: 0, baseWallMs: wall.nowMs(), speed: 1, paused: false, ...overrides }, wall);
}

describe("GameClock", () => {
  /** Guards that game time follows wall time one-to-one at speed 1 and never reads anything but the injected wall clock. */
  it("follows wall time at speed 1", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall);
    assert.equal(clock.now(), 0);
    wall.advance(5_000);
    assert.equal(clock.now(), 5_000);
  });

  /** Guards that pausing freezes game time, and resuming continues from the frozen value rather than catching up. */
  it("freezes while paused and resumes without a jump", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall);
    wall.advance(1_000);
    clock.pause();
    wall.advance(60_000);
    assert.equal(clock.now(), 1_000);
    clock.resume();
    assert.equal(clock.now(), 1_000);
    wall.advance(500);
    assert.equal(clock.now(), 1_500);
  });

  /** Guards that a speed change applies from now on only: time already elapsed is not recomputed at the new speed. */
  it("changes speed without rewriting the past", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall);
    wall.advance(1_000);
    clock.setSpeed(10);
    assert.equal(clock.now(), 1_000);
    wall.advance(1_000);
    assert.equal(clock.now(), 11_000);
  });

  /** Guards the speed validation: zero, negative, non-finite and absurd multipliers are rejected and leave the clock unchanged. */
  it("rejects invalid speeds", () => {
    const clock = newClock(new FakeWallClock());
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e9]) {
      assert.throws(() => {
        clock.setSpeed(bad);
      }, RangeError);
    }
    assert.equal(clock.snapshot().speed, 1);
  });

  /** Guards that advanceBy jumps game time forward, including while paused, and rejects negative or fractional durations. */
  it("advances by a duration, paused or not", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall);
    clock.advanceBy(10_000);
    assert.equal(clock.now(), 10_000);
    clock.pause();
    clock.advanceBy(5_000);
    assert.equal(clock.now(), 15_000);
    assert.throws(() => {
      clock.advanceBy(-1);
    }, RangeError);
    assert.throws(() => {
      clock.advanceBy(1.5);
    }, RangeError);
  });

  /** Guards the timer's wake-up maths: the wall time at which a game time is reached honours speed, and a paused clock never reaches it. */
  it("computes the wall time a game time is reached", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall, { speed: 4 });
    assert.equal(clock.wallTimeAt(4_000), wall.nowMs() + 1_000);
    clock.pause();
    assert.equal(clock.wallTimeAt(4_000), null);
  });

  /** Guards that a snapshot round-trips: rebuilding a clock from stored state gives the same game time. */
  it("round-trips through its stored state", () => {
    const wall = new FakeWallClock();
    const clock = newClock(wall, { speed: 3 });
    wall.advance(2_000);
    clock.setSpeed(2);
    wall.advance(1_000);
    const rebuilt = new GameClock(clock.snapshot(), wall);
    assert.equal(rebuilt.now(), clock.now());
    assert.equal(rebuilt.now(), 8_000);
  });
});

describe("Rng", () => {
  /** Guards determinism: the same seed gives the same sequence, and different seeds differ. */
  it("is deterministic per seed", () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const c = new Rng(43);
    const first = Array.from({ length: 5 }, () => a.nextFloat());
    assert.deepEqual(
      first,
      Array.from({ length: 5 }, () => b.nextFloat()),
    );
    assert.notDeepEqual(
      first,
      Array.from({ length: 5 }, () => c.nextFloat()),
    );
  });

  /** Guards the documented algorithm (mulberry32) with a known first output for seed 1, so the algorithm cannot change silently and break stored games. */
  it("matches the documented mulberry32 output", () => {
    // Reference value from the published mulberry32 for seed 1.
    assert.equal(new Rng(1).nextFloat(), 0.6270739405881613);
  });

  /** Guards persistence: restoring from the stored state continues the same sequence. */
  it("resumes from a persisted state", () => {
    const original = new Rng(7);
    original.nextFloat();
    original.nextFloat();
    const resumed = new Rng(original.state);
    assert.deepEqual(
      [original.nextFloat(), original.nextFloat()],
      [resumed.nextFloat(), resumed.nextFloat()],
    );
  });

  /** Guards range handling: floats stay in [0, 1), ints stay in range, and bad arguments or states throw. */
  it("keeps outputs in range and validates input", () => {
    const rng = new Rng(99);
    for (let i = 0; i < 1000; i += 1) {
      const f = rng.nextFloat();
      assert.ok(f >= 0 && f < 1);
      const n = rng.nextInt(6);
      assert.ok(Number.isInteger(n) && n >= 0 && n < 6);
    }
    assert.throws(() => rng.nextInt(0), RangeError);
    assert.throws(() => new Rng(-1), RangeError);
    assert.throws(() => new Rng(2 ** 32), RangeError);
    assert.throws(() => new Rng(1.5), RangeError);
  });
});

describe("ruleset", () => {
  /** Guards that the defaults validate and that overrides replace only the named settings. */
  it("resolves defaults with overrides", () => {
    assert.deepEqual(resolveRuleset(), DEFAULT_RULESET);
    assert.equal(resolveRuleset({ bearers_per_seat: 5 }).bearers_per_seat, 5);
    assert.equal(resolveRuleset({ bearers_per_seat: 5 }).message_max_length, DEFAULT_RULESET.message_max_length);
  });

  /** Guards creation-time validation: non-integers, zero, out-of-range and unknown settings are all reported together. */
  it("reports every problem", () => {
    assert.throws(
      () => resolveRuleset({ bearers_per_seat: 0, message_max_length: 1.5 }),
      (error: unknown) => error instanceof RulesetError && error.problems.length === 2,
    );
    assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, extra: 1 }), /unknown setting "extra"/);
    assert.throws(() => parseRuleset(null), RulesetError);
    assert.throws(() => parseRuleset([]), RulesetError);
  });

  /** Guards the unit movement settings: the unit speed, rough-terrain and road numbers are required settings with the documented placeholders. */
  it("requires the unit movement settings", () => {
    const { unit_seconds_per_hop, rough_terrain_time_percent, road_time_percent } = DEFAULT_RULESET;
    assert.deepEqual([unit_seconds_per_hop, rough_terrain_time_percent, road_time_percent], [600, 200, 50]);
    for (const key of ["unit_seconds_per_hop", "rough_terrain_time_percent", "road_time_percent"] as const) {
      const partial = Object.fromEntries(Object.entries(DEFAULT_RULESET).filter(([name]) => name !== key));
      assert.throws(() => parseRuleset(partial), new RegExp(key));
      assert.throws(() => resolveRuleset({ [key]: 0 }), new RegExp(key));
    }
  });

  /** Guards the bearer speed setting (#222): it is required with its placeholder, and the per-length setting it replaced is refused. */
  it("requires the bearer speed", () => {
    assert.equal(DEFAULT_RULESET.bearer_seconds_per_hop, 600);
    assert.throws(() => resolveRuleset({ bearer_seconds_per_hop: 0 }), /bearer_seconds_per_hop/);
    assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, bearer_seconds_per_length: 60 }), /unknown setting/);
  });

  /** Guards the terrain bound: rough ground may cost the same as open (100) but never less, and a value outside the general range is reported once. */
  it("requires rough_terrain_time_percent of at least 100", () => {
    assert.equal(resolveRuleset({ rough_terrain_time_percent: 100 }).rough_terrain_time_percent, 100);
    assert.throws(() => resolveRuleset({ rough_terrain_time_percent: 99 }), /rough_terrain_time_percent must be at least 100/);
    for (const value of [0, 99.5]) {
      assert.throws(
        () => resolveRuleset({ rough_terrain_time_percent: value }),
        (error: unknown) => error instanceof RulesetError && error.problems.length === 1,
      );
    }
  });

  /** Guards the road bound: a road may give no speed-up (100) but can never slow travel, and an oversized value is reported once. */
  it("limits road_time_percent to 100", () => {
    assert.equal(resolveRuleset({ road_time_percent: 100 }).road_time_percent, 100);
    assert.throws(() => resolveRuleset({ road_time_percent: 101 }), /road_time_percent must be at most 100/);
    assert.throws(
      () => resolveRuleset({ road_time_percent: 2_000_000 }),
      (error: unknown) => error instanceof RulesetError && error.problems.length === 1,
    );
  });
});

describe("reachable", () => {
  const hexes = { west: { q: 0, r: 0 }, ridge: { q: 1, r: 0 }, east: { q: 2, r: 0 } };
  const terrain = { ridge: "mountains" } as const;

  /**
   * Guards that there is no way across Mountains without a road, and that a road makes one. Route finding assumes
   * `reachable` is right: a way it wrongly reports would never be found, and the search for it would not end.
   */
  it("goes across Mountains only along a road", () => {
    assert.equal(new WorldMap(storedMapOf(hexes, terrain)).reachable("west", "east"), false);
    const roads = [
      ["west", "ridge", 100],
      ["ridge", "east", 100],
    ] as const;
    assert.equal(new WorldMap(storedMapOf(hexes, terrain, roads)).reachable("west", "east"), true);
  });
});

describe("map version", () => {
  /**
   * Guards that the version names the terrain: clients that send it back are spared the spaces and terrain, so a changed
   * terrain with the old version would leave them drawing the old map, and a version that differs for the same map
   * would make them fetch it every time.
   */
  it("changes with the terrain alone and is the same for the same map", () => {
    const hexes = { west: { q: 0, r: 0 }, east: { q: 1, r: 0 } };
    const version = (terrain: Parameters<typeof storedMapOf>[1]): string =>
      new WorldMap(storedMapOf(hexes, terrain)).version;
    assert.equal(version({ east: "forest" }), version({ east: "forest" }));
    assert.notEqual(version({ east: "forest" }), version({ east: "hills" }));
  });
});

describe("fixed map", () => {
  /** Guards the map data against the issue: nine spaces, eight edges carrying only their ends and road (#281), and every edge joining known spaces. */
  it("has the specified spaces and edges", () => {
    assert.deepEqual([...SPACES], ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold", "c1", "C_hold"]);
    assert.equal(EDGES.length, 8);
    for (const edge of EDGES) {
      assert.deepEqual(Object.keys(edge).sort(), ["from", "road", "to"]);
      assert.ok(SPACES.includes(edge.from) && SPACES.includes(edge.to));
    }
    assert.deepEqual(
      EDGES.map((edge) => `${edge.from}-${edge.to}`),
      ["A_hold-a1", "a1-a2", "a2-hub", "hub-b2", "b2-b1", "b1-B_hold", "hub-c1", "c1-C_hold"],
    );
  });

  /** Guards the seat-to-hold mapping (seat 0 A, seat 1 B, seat 2 C) and the error for a seat the map lacks. */
  it("maps seats to holds", () => {
    assert.deepEqual([...SEAT_HOLDS], ["A_hold", "B_hold", "C_hold"]);
    assert.equal(holdForSeat(2), "C_hold");
    assert.throws(() => holdForSeat(3), RangeError);
  });
});
