/** Covers units and movement: the hex layout of the fixed map, hop times from terrain, road and road condition, the least-time path rule, spawning, destinations and mid-hop changes, re-timing when a road changes before a hop starts, determinism, and that the per-seat view shows a seat its own units everywhere and no one else's. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, loadGame, scheduleEvent } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { EDGES, HEXES, SPACES, TERRAIN, sharesSide, FIXTURE_WORLD, worldOf, FIXTURE_MAP } from "./fixtures/map.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { currentEdges, hopTimeMs, nextHop, unitPace } from "../src/world/movement.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { UNIT_ARRIVE, setRoadCondition, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { buildView } from "../src/world/view.ts";
import type { SeatView, UnitState, WorldSnapshot } from "../src/world/view.ts";
import { createTestDatabase, testConfig, townNamesOf } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

/** Default numbers: an open hop without a road. Rough doubles it; an undamaged road halves it. */
const PLAIN_MS = 600_000;
const ROAD_MS = 300_000;
/** Into rough a2 along an undamaged road. */
const ROUGH_ROAD_MS = 600_000;

describe("fixed map hexes", () => {
  /** Guards the 2026-11-29 map rule: the edges are exactly the pairs of spaces whose hexes share a side, and no two spaces share a hex. */
  it("joins exactly the spaces whose hexes share a side", () => {
    const pairs: string[] = [];
    for (const [index, a] of SPACES.entries()) {
      for (const b of SPACES.slice(index + 1)) {
        assert.notDeepEqual(HEXES[a], HEXES[b]);
        if (sharesSide(HEXES[a], HEXES[b])) {
          pairs.push([a, b].sort().join("-"));
        }
      }
    }
    assert.deepEqual(pairs.sort(), EDGES.map((edge) => [edge.from, edge.to].sort().join("-")).sort());
  });

  /** Guards the neighbour test itself: a hex has exactly six neighbours, and neither itself nor a hex two away is one. */
  it("gives a hex six neighbours", () => {
    const found: string[] = [];
    for (let q = -2; q <= 2; q += 1) {
      for (let r = -2; r <= 2; r += 1) {
        if (sharesSide({ q: 0, r: 0 }, { q, r })) {
          found.push(`${String(q)},${String(r)}`);
        }
      }
    }
    assert.deepEqual(found.sort(), ["-1,0", "-1,1", "0,-1", "0,1", "1,-1", "1,0"]);
  });
});

describe("hop times and paths", () => {
  /** Guards the timing formula for each terrain against no road and a road at 0, 50 and 100: rough scales the time, and condition runs in a straight line from no speed-up to the full road figure. */
  it("times a hop from terrain, road and condition", () => {
    const cases: [("open" | "rough"), number | null, number][] = [
      ["open", null, 600_000], ["open", 0, 600_000], ["open", 50, 450_000], ["open", 100, 300_000],
      ["rough", null, 1_200_000], ["rough", 0, 1_200_000], ["rough", 50, 900_000], ["rough", 100, 600_000],
    ];
    for (const [terrain, condition, expected] of cases) {
      const road = condition === null ? null : { condition };
      assert.equal(hopTimeMs(unitPace(DEFAULT_RULESET), terrain, road), expected, `${terrain} ${String(condition)}`);
    }
  });

  /** Guards that the numbers come from the ruleset, and that no setting can produce a hop that takes no time. */
  it("uses the ruleset numbers and never returns zero", () => {
    const config = { seconds_per_hop: 100, rough_terrain_time_percent: 300, road_time_percent: 20 };
    assert.equal(hopTimeMs(config, "rough", { condition: 100 }), 60_000);
    assert.equal(hopTimeMs(config, "open", { condition: 25 }), 80_000);
    const tiny = { seconds_per_hop: 1, rough_terrain_time_percent: 1, road_time_percent: 1 };
    assert.equal(hopTimeMs(tiny, "rough", { condition: 100 }), 1);
  });

  /** Guards road overrides: a changed condition replaces the map's, leaves the map data itself alone, and cannot create a road where there is none. */
  it("applies changed road conditions to the map edges", () => {
    const edges = currentEdges(FIXTURE_WORLD, [
      { from: "a1", to: "a2", condition: 7 },
      { from: "c1", to: "C_hold", condition: 90 },
    ]);
    assert.deepEqual(edges[1]?.road, { condition: 7 });
    assert.equal(edges.some((edge) => edge.to === "C_hold"), false);
    assert.deepEqual(edges[0], EDGES[0]);
    assert.deepEqual(FIXTURE_WORLD.roads[1]?.road, { condition: 100 });
  });

  /** Guards the designer's rule (2026-11-29): the shortest path is the quickest one, even when it has more hops than another. */
  it("takes more hops when that is quicker", () => {
    // s and g share a side; the way round through m is by road.
    const hexes = { s: { q: 0, r: 0 }, g: { q: 1, r: 0 }, m: { q: 1, r: -1 } };
    const world = worldOf(hexes, { g: "forest" }, [["s", "m", 100], ["m", "g", 100]]);
    const pace = unitPace(DEFAULT_RULESET);
    assert.deepEqual(nextHop(pace, world, [], "s", "g"), { to: "m", durationMs: ROAD_MS });
    const damaged = [{ from: "s", to: "m", condition: 0 }, { from: "m", to: "g", condition: 0 }];
    assert.deepEqual(nextHop(pace, world, damaged, "s", "g"), { to: "g", durationMs: 1_200_000 });
  });

  /** Guards the edges of path finding: nowhere to go from the destination itself, ties go to the earlier-listed space, and unconnected spaces have no path. */
  it("breaks ties by listing order and reports no path", () => {
    const x = { x: { q: 1, r: 0 } };
    const y = { y: { q: 0, r: 1 } };
    const s = { s: { q: 0, r: 0 } };
    const rest = { g: { q: 1, r: 1 }, alone: { q: 5, r: 0 } };
    const pace = unitPace(DEFAULT_RULESET);
    assert.equal(nextHop(pace, worldOf({ ...s, ...x, ...y, ...rest }), [], "s", "g")?.to, "x");
    assert.equal(nextHop(pace, worldOf({ ...s, ...y, ...x, ...rest }), [], "s", "g")?.to, "y");
    assert.equal(nextHop(pace, FIXTURE_WORLD, [], "hub", "hub"), null);
    assert.equal(nextHop(pace, worldOf({ ...s, ...rest }), [], "s", "alone"), null);
  });
});

interface UnitRow {
  space: string;
  destination: string | null;
  next_space: string | null;
  departed_at: string | null;
  arrives_at: string | null;
}

describe("units in a game", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
  });
  afterEach(async () => {
    await db.close();
  });

  function spawn(space: SpaceId, seat = 0, kind: UnitKind = "soldier", game = gameId): Promise<string> {
    return spawnUnit(world, { gameId: game, seat, kind, space });
  }

  function order(unitId: string, destination: SpaceId, game = gameId): Promise<void> {
    return setUnitDestination(world, { gameId: game, unitId, destination });
  }

  async function unit(unitId: string): Promise<[string, string | null, string | null, number | null, number | null]> {
    const result = await db.pool.query<UnitRow>(
      "SELECT space, destination, next_space, departed_at, arrives_at FROM units WHERE id = $1",
      [unitId],
    );
    const found = result.rows[0] as UnitRow;
    const time = (value: string | null): number | null => (value === null ? null : Number(value));
    return [found.space, found.destination, found.next_space, time(found.departed_at), time(found.arrives_at)];
  }

  async function pending(): Promise<number[]> {
    const result = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = $2 ORDER BY due_at",
      [gameId, UNIT_ARRIVE],
    );
    return result.rows.map((found) => Number(found.due_at));
  }

  async function revision(): Promise<number> {
    return (await loadGame(db.pool, gameId))?.revision ?? -1;
  }

  async function advanceTo(gameMs: number): Promise<void> {
    wall.advance(gameMs - (await settle(world, gameId)).gameNow);
    await settle(world, gameId);
  }

  function rejects(promise: Promise<unknown>, code: string): Promise<void> {
    return assert.rejects(promise, (error: unknown) => error instanceof AppError && error.code === code);
  }

  /** Guards Q3 and the unit model: a new game has no units, and each kind spawns idle in its space for its seat, moving the revision. */
  it("spawns idle units, and none at game creation", async () => {
    assert.equal((await db.pool.query("SELECT 1 FROM units")).rowCount, 0);
    for (const [seat, kind] of (["soldier", "scout"] as const).entries()) {
      const before = await revision();
      const id = await spawn("hub", seat, kind);
      assert.deepEqual(await unit(id), ["hub", null, null, null, null]);
      assert.equal(await revision(), before + 1);
      const stored = await db.pool.query<{ seat: number; kind: string }>("SELECT seat, kind FROM units WHERE id = $1", [id]);
      assert.deepEqual(stored.rows[0], { seat, kind });
    }
    assert.deepEqual(await pending(), []);
  });

  /** Guards spawn validation: an unknown kind, space, seat or game, and a finished game, create nothing. */
  it("rejects a bad spawn", async () => {
    await rejects(spawn("hub", 0, "dragon" as UnitKind), "bad_request");
    await rejects(spawn("nowhere" as SpaceId), "unknown_space");
    for (const seat of [3, -1, 1.5, 100_000]) {
      await rejects(spawn("hub", seat), "seat_not_found");
    }
    await rejects(spawn("hub", 0, "scout", randomUUID()), "game_not_found");
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await rejects(spawn("hub"), "game_finished");
    assert.equal((await db.pool.query("SELECT 1 FROM units")).rowCount, 0);
  });

  /** Guards hop timing end to end for each terrain with and without a road: the arrival time stored when the hop starts matches the formula. */
  it("times a started hop by the terrain entered and the road", async () => {
    const cases: { from: SpaceId; to: SpaceId; expected: number; label: string }[] = [
      { from: "a2", to: "a1", expected: ROAD_MS, label: "open, road 100" },
      { from: "c1", to: "C_hold", expected: PLAIN_MS, label: "open, no road" },
      { from: "hub", to: "a2", expected: ROUGH_ROAD_MS, label: "rough, road 100" },
      { from: "hub", to: "c1", expected: 900_000, label: "rough, road 50" },
      { from: "C_hold", to: "c1", expected: 1_200_000, label: "rough, no road" },
    ];
    for (const { from, to, expected, label } of cases) {
      assert.equal(TERRAIN[to], label.split(",")[0], label);
      const id = await spawn(from);
      await order(id, to);
      assert.deepEqual(await unit(id), [from, to, to, 0, expected], label);
    }
  });

  /** Guards the per-game config (A4): a game created with other numbers moves its units by them. */
  it("uses the game's own movement numbers", async () => {
    const ruleset: CreateGameOptions["ruleset"] = { unit_seconds_per_hop: 100, rough_terrain_time_percent: 150 };
    const other = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset });
    const id = await spawn("C_hold", 0, "scout", other);
    await order(id, "c1", other);
    assert.equal((await unit(id))[4], 150_000);
  });

  /** Guards movement over several hops: the unit stays in the space it left until the arrival event, each next hop is timed from that moment, and it ends idle at the destination. */
  it("moves hop by hop and stops at the destination", async () => {
    const id = await spawn("hub");
    await order(id, "A_hold");
    await advanceTo(ROUGH_ROAD_MS - 1);
    assert.deepEqual(await unit(id), ["hub", "A_hold", "a2", 0, ROUGH_ROAD_MS]);
    await advanceTo(ROUGH_ROAD_MS);
    assert.deepEqual(await unit(id), ["a2", "A_hold", "a1", ROUGH_ROAD_MS, ROUGH_ROAD_MS + ROAD_MS]);
    await advanceTo(10 * PLAIN_MS);
    assert.deepEqual(await unit(id), ["A_hold", null, null, null, null]);
    assert.deepEqual(await pending(), []);
    const log = await db.pool.query<{ due_at: string; outcome: unknown }>(
      "SELECT due_at, outcome FROM event_log WHERE game_id = $1 AND kind = $2 ORDER BY due_at",
      [gameId, UNIT_ARRIVE],
    );
    assert.deepEqual(log.rows.map((entry) => [Number(entry.due_at), entry.outcome]), [
      [ROUGH_ROAD_MS, { unitId: id, at: "a2", result: "onward" }],
      [ROUGH_ROAD_MS + ROAD_MS, { unitId: id, at: "a1", result: "onward" }],
      [ROUGH_ROAD_MS + 2 * ROAD_MS, { unitId: id, at: "A_hold", result: "arrived" }],
    ]);
  });

  /** Guards re-timing: a road damaged during a hop leaves that hop alone but slows the next one on it, and a repair before a later hop speeds that one up. */
  it("times each hop from the road condition when it starts", async () => {
    const id = await spawn("hub");
    await order(id, "A_hold");
    await setRoadCondition(world, { gameId, between: ["a2", "hub"], condition: 0 });
    await setRoadCondition(world, { gameId, between: ["a2", "a1"], condition: 0 });
    assert.equal((await unit(id))[4], ROUGH_ROAD_MS, "the hop under way keeps its timing");
    await advanceTo(ROUGH_ROAD_MS);
    assert.equal((await unit(id))[4], ROUGH_ROAD_MS + PLAIN_MS, "the next hop uses the damaged road");
    await setRoadCondition(world, { gameId, between: ["a1", "A_hold"], condition: 50 });
    await advanceTo(ROUGH_ROAD_MS + PLAIN_MS);
    assert.equal((await unit(id))[4], ROUGH_ROAD_MS + PLAIN_MS + 450_000);
  });

  /** Guards a change that falls due in the same settle: arrivals processed late still start each hop at the arrival's own time. */
  it("times hops from the arrival time even when settled late", async () => {
    const id = await spawn("hub");
    await order(id, "A_hold");
    wall.advance(ROUGH_ROAD_MS + ROAD_MS / 2);
    await settle(world, gameId);
    assert.deepEqual(await unit(id), ["a2", "A_hold", "a1", ROUGH_ROAD_MS, ROUGH_ROAD_MS + ROAD_MS]);
  });

  /** Guards "move to my own space" (Q2): it cancels the hop at once, the pending arrival goes, and the unit stays where it was. */
  it("stops at once when sent to the space it is in", async () => {
    const id = await spawn("hub");
    const other = await spawn("hub");
    await order(id, "A_hold");
    await order(other, "C_hold");
    await advanceTo(1000);
    await order(id.toUpperCase(), "hub");
    assert.deepEqual(await unit(id), ["hub", null, null, null, null]);
    assert.deepEqual(await pending(), [900_000], "only the other unit's arrival is left");
    await advanceTo(10 * PLAIN_MS);
    assert.equal((await unit(id))[0], "hub");
    assert.equal((await unit(other))[0], "C_hold");
  });

  /** Guards a new destination along the same first hop: the hop keeps its departure and arrival, only the destination changes, and the unit goes on to it. */
  it("keeps the hop under way when the new path starts with it", async () => {
    const id = await spawn("hub");
    await order(id, "A_hold");
    await advanceTo(1000);
    await order(id, "a2");
    assert.deepEqual(await unit(id), ["hub", "a2", "a2", 0, ROUGH_ROAD_MS]);
    assert.deepEqual(await pending(), [ROUGH_ROAD_MS]);
    await advanceTo(ROUGH_ROAD_MS);
    assert.deepEqual(await unit(id), ["a2", null, null, null, null]);
  });

  /** Guards a new destination along another first hop: the old hop is dropped and the new one starts now, from the space the unit is in. */
  it("drops the hop and starts anew when the path turns away", async () => {
    const id = await spawn("hub");
    await order(id, "A_hold");
    await advanceTo(1000);
    await order(id, "C_hold");
    assert.deepEqual(await unit(id), ["hub", "C_hold", "c1", 1000, 901_000]);
    assert.deepEqual(await pending(), [901_000]);
  });

  /** Guards repeats: the destination it already has, with the same first hop, or its own space while idle, changes nothing and does not move the revision, even after the road under the hop changed. */
  it("ignores a repeated destination", async () => {
    const id = await spawn("hub");
    const idle = await revision();
    await order(id, "hub");
    assert.equal(await revision(), idle);
    await order(id, "A_hold");
    await setRoadCondition(world, { gameId, between: ["hub", "a2"], condition: 0 });
    await advanceTo(1000);
    const moving = await revision();
    await order(id, "A_hold");
    assert.equal(await revision(), moving);
    assert.deepEqual(await unit(id), ["hub", "A_hold", "a2", 0, ROUGH_ROAD_MS]);
  });

  /** Guards destination validation: an unknown space or unit, another game's unit, a malformed id and a finished game are refused. */
  it("rejects a bad destination", async () => {
    const id = await spawn("hub");
    const elsewhere = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await rejects(order(id, "nowhere" as SpaceId), "unknown_space");
    await rejects(order(randomUUID(), "a2"), "unit_not_found");
    await rejects(order("not-a-uuid", "a2"), "unit_not_found");
    await rejects(order(id, "a2", elsewhere), "unit_not_found");
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await rejects(order(id, "a2"), "game_finished");
    assert.deepEqual(await unit(id), ["hub", null, null, null, null]);
  });

  /** Guards road changes: either order of the ends names the road, a repeat does not move the revision, and a missing road or a value outside 0 to 100 is refused. */
  it("sets a road's condition and validates it", async () => {
    const set = (a: SpaceId, b: SpaceId, condition: number): Promise<void> =>
      setRoadCondition(world, { gameId, between: [a, b], condition });
    const start = await revision();
    await set("a2", "a1", 100);
    assert.equal(await revision(), start, "the map already says 100");
    await set("a2", "a1", 30);
    await set("a1", "a2", 30);
    assert.equal(await revision(), start + 1);
    await set("a1", "a2", 100);
    assert.equal(await revision(), start + 2);
    await rejects(set("c1", "C_hold", 50), "road_not_found");
    await rejects(set("A_hold", "hub", 50), "road_not_found");
    for (const condition of [-1, 101, 1.5, Number.NaN]) {
      await rejects(set("a1", "a2", condition), "bad_request");
    }
    const stored = await db.pool.query("SELECT from_space, to_space, condition FROM road_conditions");
    assert.deepEqual(stored.rows, [{ from_space: "a1", to_space: "a2", condition: 100 }]);
  });

  /** Guards against a silent bad state: an arrival for a unit that is not travelling, or does not exist, fails the settle. */
  it("fails the settle on an arrival with no hop", async () => {
    const id = await spawn("hub");
    for (const unitId of [id, randomUUID()]) {
      await scheduleEvent(db.pool, gameId, UNIT_ARRIVE, 0, { unitId });
      await assert.rejects(settle(world, gameId), /arrived but is not travelling/);
      await db.pool.query("DELETE FROM events");
    }
  });

  /** Guards determinism: the same commands give the same arrivals in the same order and the same end state, whether the game is settled once or in many small steps. */
  it("gives the same history however it is settled", async () => {
    async function play(step: number): Promise<unknown> {
      const clock = new FakeWallClock();
      const own: WorldDeps = { ...world, wall: clock };
      const game = await createGame(db.pool, clock, { map: FIXTURE_MAP, seed: 7 });
      const names = new Map<string, string>();
      const moves: [SpaceId, SpaceId][] = [["hub", "A_hold"], ["hub", "C_hold"], ["B_hold", "C_hold"], ["b2", "a1"]];
      for (const [index, [from, to]] of moves.entries()) {
        const unitId = await spawnUnit(own, { gameId: game, seat: index % 3, kind: "scout", space: from });
        names.set(unitId, `unit${String(index)}`);
        await setUnitDestination(own, { gameId: game, unitId, destination: to });
      }
      for (let elapsed = 0; elapsed < 6 * PLAIN_MS; elapsed += step) {
        clock.advance(step);
        await settle(own, game);
      }
      const log = await db.pool.query<{ due_at: string; outcome: { unitId: string } }>(
        "SELECT due_at, outcome FROM event_log WHERE game_id = $1 ORDER BY due_at, sequence",
        [game],
      );
      const units = await db.pool.query<{ id: string; space: string }>("SELECT id, space FROM units WHERE game_id = $1", [game]);
      return {
        log: log.rows.map((e) => [Number(e.due_at), { ...e.outcome, unitId: names.get(e.outcome.unitId) }]),
        units: units.rows.map((u) => `${String(names.get(u.id))}@${u.space}`).sort(),
      };
    }
    const once = await play(6 * PLAIN_MS);
    assert.deepEqual(await play(PLAIN_MS / 4), once);
  });

  describe("in the view", () => {
    let app: FastifyInstance;
    const tokens: string[] = [];

    beforeEach(async () => {
      app = await buildApp({ config: testConfig(), pool: db.pool, wall });
      tokens.length = 0;
      for (const [index, name] of ["Alice", "Bob", "Cy"].entries()) {
        const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
        const registered = response.json<{ account_id: string; token: string }>();
        tokens.push(registered.token);
        await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
          gameId, index, registered.account_id,
        ]);
      }
    });
    afterEach(async () => {
      await app.close();
    });

    async function view(seat: number): Promise<SeatView> {
      const response = await app.inject({
        method: "GET",
        url: `/games/${gameId}/view`,
        headers: { authorization: `Bearer ${tokens[seat] as string}` },
      });
      assert.equal(response.statusCode, 200);
      return response.json<SeatView>();
    }

    /** Guards the live view through the app's own handler table: a seat sees its unit far outside its hold's vision, moving and then arrived. */
    it("shows a seat its own units live, everywhere", async () => {
      const id = await spawn("B_hold", 0, "scout");
      await order(id, "b1");
      assert.deepEqual((await view(0)).units.own, [{
        id, kind: "scout", space: "B_hold",
        travel: { from: "B_hold", to: "b1", departedAt: 0, arrivesAt: ROAD_MS, destination: "b1" },
      }]);
      wall.advance(ROAD_MS);
      assert.deepEqual((await view(0)).units.own, [{ id, kind: "scout", space: "b1", travel: null }]);
    });

    /** Guards the fog: nothing about another seat's unit outside vision is in a view. */
    it("shows nothing about other seats' units outside vision", async () => {
      const before = await view(0);
      const theirs = await spawn("B_hold", 1, "scout");
      await order(theirs, "b1");
      const after = await view(0);
      assert.deepEqual(after.units, before.units);
      assert.equal(JSON.stringify(after).includes(theirs), false);
      // `training.units` is the price list every seat is sent (#508); it names the kinds, whoever has units.
      assert.deepEqual(after.training.units, before.training.units);
      assert.equal(JSON.stringify({ ...after, training: after.training.queue }).includes("scout"), false);
      assert.equal(JSON.stringify(await view(2)).includes(theirs), false);
      assert.deepEqual((await view(1)).units.own.map((u) => u.id), [theirs], "control: the owner sees it");
    });

    /** Guards "terrain and infrastructure are visible to everyone": every seat gets each space's terrain and each road's current condition. */
    it("shows every seat the terrain and current road conditions", async () => {
      await setRoadCondition(world, { gameId, between: ["c1", "hub"], condition: 5 });
      for (const seat of [0, 1, 2]) {
        const map = (await view(seat)).map;
        assert.deepEqual(map.terrain, FIXTURE_MAP.terrain);
        assert.deepEqual(map.edges[6], { from: "hub", to: "c1", road: { condition: 5 } });
        // The edge c1 to C_hold has no road, so it is not listed.
      assert.equal(map.edges.length, 7);
      }
    });
  });
});

describe("buildView with units", () => {
  const units: UnitState[] = SPACES.flatMap((space, index) =>
    [0, 1, 2].map((seat) => ({
      seat, id: `unit-${String(seat)}-${String(index)}`, kind: "soldier" as const, space,
      destination: null, nextSpace: null, departedAt: null, arrivesAt: null, damage: 0, heldDestination: null,
    })),
  );
  const world: WorldSnapshot = {
    serverTime: 0, clockSpeed: 1, clockPaused: false, revision: 0, refreshIntervalMs: null, config: DEFAULT_RULESET, map: FIXTURE_WORLD,
    bearers: [], units, builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], supply: [], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null, damaged: new Set(), damagedPlaces: [], roads: [], messages: [], sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null },
  };

  /** Guards the pure filter: with every space occupied by every seat, each seat's `own` list is exactly its units, and the others appear only as allies, never as the seat's own. */
  it("lists only the caller's units as its own", () => {
    for (const seat of [0, 1, 2]) {
      const view = buildView(world, seat);
      assert.deepEqual(
        view.units.own.map((u) => u.id),
        SPACES.map((_, index) => `unit-${String(seat)}-${String(index)}`),
      );
      assert.ok(view.units.allies.every((u) => u.seat !== seat && u.id.startsWith(`unit-${String(u.seat)}-`)));
      assert.equal(view.units.allies.length, 2 * SPACES.length);
      assert.deepEqual(view.units.others, []);
    }
  });
});
