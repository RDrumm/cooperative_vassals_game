/**
 * Games on generated maps (#334): creation with 4 or 8 seats and what it stores, settings the generator refuses, and
 * what Mountains, River and Lake do to movement, orders, spawning and scouting.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { loadMap } from "../src/world/game-map.ts";
import type { Edge, WorldMap } from "../src/world/game-map.ts";
import { createGame, loadGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { generateMap } from "../src/world/map-pick.ts";
import { MAP_GENERATOR_VERSION, hexDistance, parseSpaceId } from "../src/world/mapgen.ts";
import type { MapTerrain } from "../src/world/mapgen.ts";
import { fastestRoute, hopTimeMs, nextHop, unitPace } from "../src/world/movement.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaOrder, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET, defaultRuleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setRoadCondition, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import { cheapestPath, storedMapOf, worldOf } from "./fixtures/map.ts";
import { createTestDatabase } from "./helpers.ts";
import { loadTownNames } from "../src/world/town-name-store.ts";
import type { TestDatabase } from "./helpers.ts";

/** A hop into rough ground along an undamaged road, and the same with the road at 0. */
const ROUGH_ROAD_MS = 600_000;
const ROUGH_MS = 1_200_000;

const refusedWith =
  (status: number, code: string) =>
  (error: unknown): boolean =>
    error instanceof AppError && error.statusCode === status && error.code === code;

/**
 * A row of spaces: a (seat 0's hold), water r with a road on both sides, b (seat 1's hold), then a wall m without a
 * road, and x, open ground that only m leads to.
 */
const rowMap = (water: MapTerrain, wall: MapTerrain): ReturnType<typeof storedMapOf> =>
  storedMapOf(
    {
      a: { q: 0, r: 0 },
      r: { q: 1, r: 0 },
      b: { q: 2, r: 0 },
      m: { q: 3, r: 0 },
      x: { q: 4, r: 0 },
    },
    { r: water, m: wall },
    [["a", "r", 100], ["r", "b", 100]],
    ["a", "b"],
  );
const RIVER = rowMap("river", "mountains");
/** River and Lake share their rules, so each rule about water is checked with both. */
const WATERS = [
  { water: "river", wall: "mountains" },
  { water: "lake", wall: "lake" },
] as const;

describe("games on generated maps", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
  });
  afterEach(async () => {
    await db.close();
  });

  const create = (options: Partial<CreateGameOptions> = {}): Promise<string> =>
    createGame(db.pool, wall, { seed: 11, ...options });

  async function count(table: string): Promise<number> {
    return (await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount ?? 0;
  }

  /** Guards creation at 4 and 8 seats: the stored map is the generator's for the seed and that size's settings, seats hold their domain's hold, and every seat, empty ones too, starts with its domain's units. */
  it("creates a game with 4 and 8 seats", async () => {
    const account = await createAccount(db.pool, "Ann", 100);
    assert.ok(account !== null);
    for (const seats of [4, 8] as const) {
      const id = await create({ seats, accountIds: [account.accountId] });
      const expected = generateMap(11, seats, defaultRuleset(seats));
      const stored = await db.pool.query<{ map: unknown; generator_version: number }>(
        "SELECT map, generator_version FROM game_maps WHERE game_id = $1",
        [id],
      );
      assert.deepEqual(stored.rows[0], { map: expected, generator_version: MAP_GENERATOR_VERSION });
      assert.deepEqual((await loadGame(db.pool, id))?.config, defaultRuleset(seats));
      const holds = await db.pool.query<{ hold_space: string }>(
        "SELECT hold_space FROM seats WHERE game_id = $1 ORDER BY index",
        [id],
      );
      assert.deepEqual(holds.rows.map((row) => row.hold_space), expected.domains.map((domain) => domain.hold));
      const units = await db.pool.query<{ seat: number; kind: string; space: string }>(
        "SELECT seat, kind, space FROM units WHERE game_id = $1 ORDER BY seat, kind",
        [id],
      );
      assert.equal(units.rowCount, 2 * seats);
      const wanted = expected.domains.flatMap((domain) =>
        domain.units.map((unit) => ({ seat: domain.seat, kind: unit.kind, space: unit.space })),
      );
      const key = (unit: { seat: number; kind: string }): string => `${String(unit.seat).padStart(2)} ${unit.kind}`;
      assert.deepEqual(units.rows, wanted.toSorted((left, right) => (key(left) < key(right) ? -1 : 1)));
    }
  });

  /** Guards that a game stored with another ruleset version is refused as a whole, by version, and left untouched. */
  it("refuses a game stored with an older ruleset version", async () => {
    const id = await create();
    await db.pool.query("UPDATE games SET config = config || '{\"version\": 9}'::jsonb WHERE id = $1", [id]);
    await assert.rejects(loadGame(db.pool, id), /ruleset version 9 is not supported/);
    wall.advance(60_000);
    await assert.rejects(settle(world, id), /ruleset version 9 is not supported/);
  });

  /** Guards that a game made with no seat count has four seats, and that its Scouts are scouting from the start. */
  it("defaults to four seats and starts intel at creation", async () => {
    const id = await create();
    assert.equal((await db.pool.query("SELECT 1 FROM seats WHERE game_id = $1", [id])).rowCount, 4);
    const rising = await db.pool.query("SELECT 1 FROM intel WHERE game_id = $1 AND rising", [id]);
    assert.ok((rising.rowCount ?? 0) > 0);
  });

  /** Guards that a game on a generated map has exactly 4 or 8 seats. */
  it("refuses a seat count the generator has no map for", async () => {
    for (const seats of [0, 1, 3, 5, 6, 7, 9, 12, 4.5]) {
      await assert.rejects(create({ seats }), RangeError, String(seats));
    }
    assert.equal(await count("games"), 0);
  });

  /** Guards that settings the ruleset accepts but the generator cannot build are a 400 invalid_map_settings, not a server error, and store nothing. */
  it("refuses map settings the generator cannot build", async () => {
    for (const ruleset of [
      { map_hold_spacing_hexes: 2 },
      { map_capital_radius_hexes: 20 },
      { map_towns_per_domain: 6, map_town_distance_hexes: 2, map_hold_spacing_hexes: 4, map_capital_radius_hexes: 0 },
    ]) {
      await assert.rejects(create({ ruleset }), refusedWith(400, "invalid_map_settings"), JSON.stringify(ruleset));
    }
    for (const table of ["games", "game_maps", "seats", "units", "events"]) {
      assert.equal(await count(table), 0, table);
    }
  });

  /** Guards that a game no fair map is found for is refused, saying so, with nothing stored. */
  it("creates no game when no fair map is found", async () => {
    const ruleset = { map_candidates: 1, map_candidates_max: 2, map_fair_edge_percent: 0 };
    await assert.rejects(create({ seats: 8, ruleset }), (error: unknown) => {
      return refusedWith(400, "invalid_map_settings")(error) && /no fair map was found/.test((error as Error).message);
    });
    for (const table of ["games", "game_maps", "seats", "units", "events"]) {
      assert.equal(await count(table), 0, table);
    }
  });

  /** Guards that a game's map is written once: an update is refused by the database. */
  it("does not let a stored map change", async () => {
    await create();
    await assert.rejects(db.pool.query("UPDATE game_maps SET generator_version = 2"), /written once/);
  });

  /** Guards the view on a generated map: every space and its terrain, only edges with a road, and vision counted in hex steps. */
  it("shows the generated map in a seat's view", async () => {
    const id = await create();
    const map = generateMap(11, 4, DEFAULT_RULESET);
    const view = await loadView(world, id, 0, NO_PLAYER);
    assert.ok(view !== null);
    assert.deepEqual(view.map.spaces, map.spaces);
    assert.deepEqual(view.map.terrain, map.terrain);
    // Every seat sees every deposit, wherever its vision is (#395).
    assert.ok(Object.keys(map.deposits).length > 0);
    assert.deepEqual(view.map.deposits, map.deposits);
    assert.deepEqual(view.map.edges, map.roads.map(({ from, to, condition }) => ({ from, to, road: { condition } })));
    const hold = parseSpaceId(map.domains[0]?.hold ?? "");
    for (const space of map.spaces.filter((id2) => hexDistance(hold, parseSpaceId(id2)) <= 2)) {
      assert.ok(view.vision.includes(space), space);
    }
  });

  /** Guards what `map.places` holds: the market, the capital, every seat's hold, towns and unclaimed outer towns, and the road exits, in the same view for every seat, and nothing else. */
  it("sends the public map places to every seat", async () => {
    for (const seats of [4, 8] as const) {
      const id = await create({ seats });
      const map = generateMap(11, seats, defaultRuleset(seats));
      const places = {
        market: map.market,
        capital: map.capital,
        holds: map.domains.map((domain) => ({ seat: domain.seat, space: domain.hold })),
        towns: map.domains.flatMap(({ seat, towns, outerTowns }) => [
          ...towns.map((space) => ({ seat, space, reservedFor: seat })),
          ...outerTowns.map((space) => ({ seat: null, space, reservedFor: seat })),
        ]),
        roadExits: map.roadExits,
      };
      for (const { seat } of map.domains) {
        const view = await loadView(world, id, seat, NO_PLAYER);
        assert.ok(view !== null);
        const stored = new Map((await loadTownNames(db.pool, id)).map((town) => [town.space, town.name]));
        const named = places.towns.map((town) => ({ ...town, name: stored.get(town.space) }));
        assert.deepEqual(view.map.places, { ...places, towns: named }, `seat ${String(seat)}`);
        assert.deepEqual(Object.keys(view.map.places).sort(), ["capital", "holds", "market", "roadExits", "towns"]);
      }
      assert.equal(places.holds.length, seats);
      assert.equal(places.towns.filter((town) => town.seat === null).length, 2 * seats, "2 unclaimed towns for each seat");
      assert.equal(places.towns.filter((town) => town.seat === town.reservedFor).length, 2 * seats, "2 starting towns each");
    }
  });

  /** Guards the faster route search: on a generated map it gives the path the plain search gives, ties included. */
  it("finds the same routes as a plain search", async () => {
    const id = await create({ seats: 4 });
    const map: WorldMap = await loadMap(db.pool, id);
    const edges: Edge[] = map.spaces.flatMap((space) =>
      map
        .neighbours(space)
        .filter(({ to, edge }) => map.indexOf(space) < map.indexOf(to) && map.crossable(edge))
        .map(({ edge }) => edge),
    );
    const pace = unitPace(DEFAULT_RULESET);
    const holds = [0, 1, 2, 3].map((seat) => map.holdForSeat(seat));
    const ends = [...holds, map.spaces[0] as string, "0,0"].filter((space) => map.reachable(holds[0] as string, space));
    for (const from of ends) {
      for (const to of ends.filter((space) => space !== from)) {
        const plain = cheapestPath({ spaces: map.spaces, edges }, from, to, (edge, into) =>
          hopTimeMs(pace, map.groundOf(into), edge.road),
        );
        assert.deepEqual(fastestRoute(pace, map, [], from, to)?.path, plain, `${from} ${to}`);
      }
    }
  });

  for (const { water, wall: barrier } of WATERS) {
    /** Guards the designer's road rules (2026-12-14, 2026-12-15): a road crosses water as fast as rough ground, a destroyed road is slower but never blocks, and no step off a road into or out of Mountains or water exists. */
    it(`crosses a ${water} only along a road`, async () => {
      const id = await create({ map: rowMap(water, barrier), sandbox: true });
      const unit = await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a" });
      await setUnitDestination(world, { gameId: id, unitId: unit, destination: "b" });
      const first = await db.pool.query<{ next_space: string; arrives_at: string }>(
        "SELECT next_space, arrives_at FROM units WHERE id = $1",
        [unit],
      );
      assert.deepEqual(first.rows[0], { next_space: "r", arrives_at: String(ROUGH_ROAD_MS) });
      await setRoadCondition(world, { gameId: id, between: ["a", "r"], condition: 0 });
      const map = await loadMap(db.pool, id);
      const damaged = [{ from: "a", to: "r", condition: 0 }];
      assert.equal(nextHop(unitPace(DEFAULT_RULESET), map, damaged, "a", "b")?.durationMs, ROUGH_MS);
      wall.advance(2 * ROUGH_MS);
      await settle(world, id);
      const at = await db.pool.query<{ space: string }>("SELECT space FROM units WHERE id = $1", [unit]);
      assert.equal(at.rows[0]?.space, "b");

      const offRoad = worldOf(
        { from: { q: 0, r: 0 }, river: { q: 1, r: 0 }, beside: { q: 0, r: 1 } },
        { river: water },
        [["from", "river", 100]],
      );
      assert.equal(offRoad.reachable("river", "beside"), true);
      assert.deepEqual(fastestRoute(unitPace(DEFAULT_RULESET), offRoad, [], "river", "beside")?.path, [
        "river",
        "from",
        "beside",
      ]);
    });
  }

  /** Guards that a unit cannot be sent, by any order, to a space with no way to it, and that nothing changes: no bearer leaves and no order is stored. */
  it("refuses an order across mountains with no road", async () => {
    const account = await createAccount(db.pool, "Ann", 100);
    assert.ok(account !== null);
    const id = await create({ map: RIVER, sandbox: true, accountIds: [account.accountId] });
    const unit = await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "r" });
    for (const destination of ["m", "x"]) {
      const calls = [
        (): Promise<unknown> => setUnitDestination(world, { gameId: id, unitId: unit, destination }),
        (): Promise<unknown> => qaOrder(world, id, unit, destination),
        (): Promise<unknown> =>
          sendOrder(world, {
            gameId: id,
            fromSeat: 0,
            unitId: unit,
            destination,
            accountId: account.accountId,
            idempotencyKey: randomUUID(),
          }),
      ];
      for (const call of calls) {
        await assert.rejects(call(), refusedWith(400, "unreachable_space"), destination);
      }
    }
    assert.equal(await count("orders"), 0);
    assert.equal((await db.pool.query("SELECT 1 FROM bearers WHERE state <> 'at_hold'")).rowCount, 0);
    const idle = await db.pool.query<{ destination: string | null }>("SELECT destination FROM units WHERE id = $1", [unit]);
    assert.equal(idle.rows[0]?.destination, null);
  });

  for (const { water, wall: barrier } of WATERS) {
    /** Guards that no unit is put on Mountains or water without a road. */
    it(`refuses to spawn a unit beside a ${water} on roadless ${barrier}`, async () => {
      const id = await create({ map: rowMap(water, barrier), sandbox: true });
      await assert.rejects(
        spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "m" }),
        refusedWith(400, "impassable_space"),
      );
      assert.equal(await count("units"), 0);
      await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "r" });
    });
  }

  /** Guards that no unit is put in a pocket the seat's hold has no way to, where an order could not reach it: a 400, never a server error later. */
  it("refuses to spawn a unit in a pocket no hold reaches", async () => {
    const id = await create({ map: RIVER, sandbox: true });
    await assert.rejects(
      spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "x" }),
      refusedWith(400, "unreachable_space"),
    );
    await assert.rejects(qaSpawnUnit(world, id, { kind: "scout", seat: 0, space: "x" }), refusedWith(400, "unreachable_space"));
    assert.equal(await count("units"), 0);
  });

  for (const { water, wall: barrier } of WATERS) {
    /** Guards the scouting rule (designer, 2026-12-15): water with a road rises at the rough rate, Mountains or water without one never rise. */
    it(`scouts a ${water} and ${barrier} only where there is a road`, async () => {
      const id = await create({ map: rowMap(water, barrier), sandbox: true });
      await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "r" });
      await spawnUnit(world, { gameId: id, seat: 1, kind: "scout", space: "b" });
      const intel = await db.pool.query<{ seat: number; space: string }>(
        "SELECT seat, space FROM intel WHERE game_id = $1 ORDER BY seat, space",
        [id],
      );
      assert.deepEqual(intel.rows, [
        { seat: 0, space: "a" },
        { seat: 0, space: "b" },
        { seat: 0, space: "r" },
        { seat: 1, space: "b" },
        { seat: 1, space: "r" },
      ]);
      const due = await db.pool.query<{ due_at: string }>(
        "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'intel_full' AND payload->>'space' = 'r' LIMIT 1",
        [id],
      );
      const game = await loadGame(db.pool, id);
      assert.equal(Number(due.rows[0]?.due_at), (game?.config.intel_rise_seconds ?? 0) * 2000);
    });
  }

  /** Guards that a bearer's message takes the road across the river. */
  it("carries a message across a river", async () => {
    const id = await create({ map: RIVER });
    await sendMessage(world, {
      gameId: id,
      fromSeat: 0,
      toSeat: 1,
      body: "over the water",
      accountId: NO_PLAYER,
      idempotencyKey: randomUUID(),
    });
    const bearer = await db.pool.query<{ route: string[] }>("SELECT route FROM bearers WHERE state = 'outbound'");
    assert.deepEqual(bearer.rows[0]?.route, ["a", "r", "b"]);
  });
});
