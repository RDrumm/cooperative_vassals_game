/**
 * Covers Scout intel and enemy markers (issue #199, design MH-03): the level maths; and, against a real database,
 * which Scouts raise which spaces, rise and drain timing, the threshold events, cleanup of drained rows, the same
 * result however the game is settled, and an enemy appearing and vanishing in `GET /games/:id/view`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { spawnEnemy } from "../src/world/enemies.ts";
import { sendOrder } from "../src/world/orders.ts";
import { createGame, loadGame, scheduleEvent } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import {
  FULL_INTEL, INTEL_EMPTY_EVENT, intelChangesAt, intelLevelAt, riseTimeMs,
} from "../src/world/intel.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { DEFAULT_RULESET, parseRuleset, resolveRuleset } from "../src/world/ruleset.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setRoadCondition, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** Placeholder rates: an open space fills in an hour, a rough one in two, and a full level drains in two. */
const RISE = 3_600_000;
const ROUGH_RISE = 7_200_000;
const DRAIN = 7_200_000;

describe("intel levels (pure)", () => {
  /** Guards the configured rates: rough terrain takes the configured percentage longer to fill. */
  it("fills rough ground more slowly", () => {
    assert.equal(riseTimeMs(DEFAULT_RULESET, "open"), RISE);
    assert.equal(riseTimeMs(DEFAULT_RULESET, "rough"), ROUGH_RISE);
    const config = resolveRuleset({ intel_rise_seconds: 7, rough_intel_time_percent: 150 });
    assert.equal(riseTimeMs(config, "rough"), 10_500);
  });

  /** Guards the end times against the level function, for many starting levels and the longest configurable times: at `changesAt` the level is exactly at its end and 1 ms earlier it is not. */
  it("reaches full or empty exactly when it says", () => {
    const longest = resolveRuleset({
      intel_rise_seconds: 1_000_000, rough_intel_time_percent: 1_000_000, intel_drain_seconds: 999_999,
    });
    for (const config of [DEFAULT_RULESET, resolveRuleset({ intel_rise_seconds: 7, intel_drain_seconds: 3 }), longest]) {
      for (const terrain of ["open", "rough"] as const) {
        for (const level of [1, 2, 333_333, 500_000, FULL_INTEL - 1, FULL_INTEL]) {
          for (const rising of [true, false]) {
            const state = { level, since: 1000, rising };
            const end = intelChangesAt(config, terrain, state);
            if (rising && level === FULL_INTEL) {
              assert.equal(end, null);
              continue;
            }
            assert.ok(end !== null);
            const target = rising ? FULL_INTEL : 0;
            assert.equal(intelLevelAt(config, terrain, state, end), target);
            assert.notEqual(intelLevelAt(config, terrain, state, end - 1), target);
          }
        }
      }
    }
  });

  /** Guards the bounds: a level never passes full or 0, an earlier time changes nothing, and any drain at all leaves a full level below full. */
  it("stays between empty and full", () => {
    const full = { level: FULL_INTEL, since: 1000, rising: false };
    assert.equal(intelLevelAt(DEFAULT_RULESET, "open", full, 500), FULL_INTEL);
    assert.equal(intelLevelAt(DEFAULT_RULESET, "open", full, 1001), FULL_INTEL - 1);
    assert.equal(intelLevelAt(DEFAULT_RULESET, "open", full, 10 * DRAIN), 0);
    assert.equal(intelLevelAt(DEFAULT_RULESET, "open", { ...full, rising: true }, 10 * DRAIN), FULL_INTEL);
    assert.equal(intelChangesAt(DEFAULT_RULESET, "open", { level: 0, since: 7, rising: false }), 7);
  });

  /** Guards the intel settings of the current ruleset version: the unit vision range and the three intel numbers are required, configurable settings, and rough ground is never scouted faster than open. */
  it("takes its numbers from the ruleset", () => {
    const {
      version, unit_vision_radius_hops, intel_rise_seconds, rough_intel_time_percent, intel_drain_seconds,
    } = DEFAULT_RULESET;
    assert.deepEqual(
      [version, unit_vision_radius_hops, intel_rise_seconds, rough_intel_time_percent, intel_drain_seconds],
      [11, 1, 3600, 200, 7200],
    );
    for (const key of [
      "unit_vision_radius_hops", "intel_rise_seconds", "rough_intel_time_percent", "intel_drain_seconds",
    ] as const) {
      const partial = Object.fromEntries(Object.entries(DEFAULT_RULESET).filter(([name]) => name !== key));
      assert.throws(() => parseRuleset(partial), new RegExp(key));
      assert.throws(() => resolveRuleset({ [key]: 0 }), new RegExp(key));
    }
    assert.equal(resolveRuleset({ rough_intel_time_percent: 100 }).rough_intel_time_percent, 100);
    assert.throws(() => resolveRuleset({ rough_intel_time_percent: 99 }), /rough_intel_time_percent must be at least 100/);
  });
});

describe("scouting", () => {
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

  function spawn(space: SpaceId, seat = 0, kind: UnitKind = "scout"): Promise<string> {
    return spawnUnit(world, { gameId, seat, kind, space });
  }

  function order(unitId: string, destination: SpaceId): Promise<void> {
    return setUnitDestination(world, { gameId, unitId, destination });
  }

  async function advanceTo(gameMs: number): Promise<void> {
    wall.advance(gameMs - (await settle(world, gameId)).gameNow);
    await settle(world, gameId);
  }

  /** The stored rows as `[seat, space, level, since, rising]`. */
  async function rows(game = gameId): Promise<[number, string, number, number, boolean][]> {
    const result = await db.pool.query<{ seat: number; space: string; level: number; since: string; rising: boolean }>(
      "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1 ORDER BY seat, space COLLATE \"C\"",
      [game],
    );
    return result.rows.map((row) => [row.seat, row.space, row.level, Number(row.since), row.rising]);
  }

  async function row(space: string, seat = 0): Promise<[number, number, boolean] | undefined> {
    const found = (await rows()).find((entry) => entry[0] === seat && entry[1] === space);
    return found === undefined ? undefined : [found[2], found[3], found[4]];
  }

  /** The intel crossings in the event log, or still queued, as `time kind seat space`. */
  async function crossings(from: "event_log" | "events", game = gameId): Promise<string[]> {
    const result = await db.pool.query<{ due_at: string; kind: string; seat: string; space: string }>(
      `SELECT due_at, kind, payload->>'seat' AS seat, payload->>'space' AS space FROM ${from}
       WHERE game_id = $1 AND kind LIKE 'intel_%' ORDER BY due_at, (payload->>'space') COLLATE "C", seat, kind`,
      [game],
    );
    return result.rows.map((e) => `${e.due_at} ${e.kind} ${e.seat} ${e.space}`);
  }

  async function revision(): Promise<number> {
    return (await loadGame(db.pool, gameId))?.revision ?? -1;
  }

  /** Guards who scouts what: an idle Scout starts raising its own space and the adjacent ones for its seat only, with a full event queued at each space's own fill time; Soldiers and Builders raise nothing. */
  it("raises the Scout's own and adjacent spaces for its seat", async () => {
    await spawn("B_hold", 0, "soldier");
    await spawn("a1", 0, "builder");
    assert.deepEqual(await rows(), []);
    await spawn("hub", 1);
    assert.deepEqual(await rows(), ["a2", "b2", "c1", "hub"].map((space) => [1, space, 0, 0, true]));
    assert.deepEqual(await crossings("events"), [
      `${String(RISE)} intel_full 1 b2`, `${String(RISE)} intel_full 1 hub`,
      `${String(ROUGH_RISE)} intel_full 1 a2`, `${String(ROUGH_RISE)} intel_full 1 c1`,
    ]);
  });

  /** Guards the fill threshold: the full event runs exactly at the fill time, not 1 ms before, moves the revision so polling clients refetch, and a Scout that stays queues nothing more. */
  it("records reaching full exactly at the fill time", async () => {
    await spawn("hub");
    await advanceTo(RISE - 1);
    assert.deepEqual(await crossings("event_log"), []);
    const before = await revision();
    await advanceTo(RISE);
    assert.deepEqual(await crossings("event_log"), [`${String(RISE)} intel_full 0 b2`, `${String(RISE)} intel_full 0 hub`]);
    assert.ok((await revision()) > before);
    await advanceTo(10 * ROUGH_RISE);
    assert.equal((await crossings("event_log")).length, 4);
    assert.deepEqual(await crossings("events"), []);
    assert.deepEqual(await row("hub"), [0, 0, true], "held full without being rewritten");
  });

  /** Guards "Scouts do not stack": a second Scout on the same spaces changes no level or timing, and one leaving while the other stays drains nothing the other covers. */
  it("does not stack Scouts", async () => {
    const first = await spawn("hub");
    const queued = await crossings("events");
    await advanceTo(1000);
    await spawn("hub");
    assert.deepEqual(await crossings("events"), queued);
    const stored = await rows();
    await order(first, "C_hold");
    assert.deepEqual(await rows(), stored);
  });

  /** Guards "only while standing still" and the drain: leaving a full space records the loss 1 ms later, the level falls in a straight line, and the row is deleted exactly when it reaches 0. */
  it("drains after the Scout leaves and deletes the empty row", async () => {
    const scout = await spawn("hub");
    await advanceTo(ROUGH_RISE);
    await order(scout, "C_hold");
    const left = ROUGH_RISE;
    assert.deepEqual(await row("b2"), [FULL_INTEL, left, false]);
    assert.deepEqual((await crossings("events")).slice(0, 4), ["a2", "b2", "c1", "hub"].map((s) => `${String(left + 1)} intel_lost 0 ${s}`));
    await advanceTo(left + 1);
    assert.equal((await crossings("event_log")).filter((entry) => entry.includes("intel_lost")).length, 4);
    // A loss is rounded up, so a full level is empty 7 ms (one millionth of the drain) before the drain time.
    const empty = left + DRAIN - 7;
    await advanceTo(empty - 1);
    assert.ok((await row("b2")) !== undefined, "still draining");
    await advanceTo(empty);
    assert.equal(await row("b2"), undefined);
    assert.equal(await row("a2"), undefined);
    assert.ok((await crossings("event_log")).includes(`${String(empty)} intel_empty 0 b2`));
  });

  /** Guards partial levels: a level drains from where it was, resumes from where it fell to when a Scout is back, replaces the queued events, and never reports a loss it did not have. */
  it("drains and resumes a partial level", async () => {
    const scout = await spawn("hub");
    await advanceTo(RISE / 2);
    await order(scout, "C_hold");
    assert.deepEqual(await row("hub"), [500_000, RISE / 2, false]);
    assert.ok((await crossings("events")).every((entry) => entry.includes("intel_empty")));
    const back = RISE / 2 + 600_000;
    await advanceTo(back);
    await order(scout, "hub");
    // 500000 less 600000 ms of a 7200000 ms drain, the loss rounded up.
    assert.deepEqual(await row("hub"), [416_666, back, true]);
    const full = back + Math.ceil(((FULL_INTEL - 416_666) * RISE) / FULL_INTEL);
    assert.ok((await crossings("events")).includes(`${String(full)} intel_full 0 hub`));
    assert.ok((await crossings("events")).every((entry) => !entry.includes("intel_empty 0 hub")));
  });

  /** Guards the same-instant case: a Scout sent away and stopped again at one moment keeps its full spaces full, with no loss recorded and no second full event. */
  it("loses nothing when a Scout is turned back at once", async () => {
    const scout = await spawn("hub");
    await advanceTo(ROUGH_RISE);
    const logged = await crossings("event_log");
    await order(scout, "C_hold");
    await order(scout, "hub");
    assert.deepEqual(await row("hub"), [FULL_INTEL, ROUGH_RISE, true]);
    assert.deepEqual(await crossings("events"), []);
    await advanceTo(ROUGH_RISE + 10);
    assert.deepEqual(await crossings("event_log"), logged);
  });

  /** Guards arrival: a Scout starts scouting the new place when it stops there, not while passing through, and spaces it still covers rise again. */
  it("scouts again only where it stops", async () => {
    const scout = await spawn("C_hold");
    await order(scout, "a2");
    // Into rough c1 with no road 1200000 ms, then c1>hub 450000 ms, then into rough a2 on a road 600000 ms.
    await advanceTo(1_200_000 + 450_000);
    assert.deepEqual(await rows(), [], "passing through hub scouts nothing, and levels left at 0 are gone");
    await advanceTo(1_200_000 + 450_000 + 600_000);
    assert.deepEqual(await rows(), ["a1", "a2", "hub"].map((space) => [0, space, 0, 2_250_000, true]));
  });

  /** Guards the stale-event check: an empty event for a level that is rising, or gone, deletes nothing and does not fail the settle. */
  it("ignores an empty event that no longer applies", async () => {
    await spawn("hub");
    await scheduleEvent(db.pool, gameId, INTEL_EMPTY_EVENT, 0, { seat: 0, space: "hub" });
    await scheduleEvent(db.pool, gameId, INTEL_EMPTY_EVENT, 0, { seat: 0, space: "b1" });
    await settle(world, gameId);
    assert.equal((await rows()).length, 4);
  });

  /** Guards determinism: the same commands give the same levels and the same crossings whether the game is settled once or in many small steps. */
  it("gives the same intel however it is settled", async () => {
    async function play(step: number): Promise<unknown> {
      const clock = new FakeWallClock();
      const own: WorldDeps = { ...world, wall: clock };
      const game = await createGame(db.pool, clock, { map: FIXTURE_MAP, seed: 7 });
      const scout = await spawnUnit(own, { gameId: game, seat: 0, kind: "scout", space: "hub" });
      await spawnUnit(own, { gameId: game, seat: 1, kind: "scout", space: "a1" });
      const run = async (duration: number): Promise<void> => {
        for (let elapsed = 0; elapsed < duration; elapsed += step) {
          clock.advance(Math.min(step, duration - elapsed));
          await settle(own, game);
        }
      };
      await run(5_000_000);
      await setUnitDestination(own, { gameId: game, unitId: scout, destination: "C_hold" });
      await run(20_000_000);
      return { log: await crossings("event_log", game), rows: await rows(game) };
    }
    const once = await play(20_000_000);
    assert.deepEqual(await play(333_337), once);
  });

  describe("when an order moves a Scout", () => {
    /** A bearer's hop along an undamaged road into open ground, as from A_hold to a1. */
    const BEARER_HOP = 300_000;

    function send(unitId: string, destination: SpaceId): Promise<unknown> {
      return sendOrder(world, { gameId, fromSeat: 0, unitId, destination, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    }

    const rising = async (): Promise<[string, boolean][]> => (await rows()).map((entry) => [entry[1], entry[4]]);

    /** Guards orders and scouting together: an order on its way changes nothing; the bearer's arrival moves the Scout, which stops scouting then; a later order to the space it is in stops it, and it scouts again. */
    it("stops scouting when the bearer arrives and starts again when ordered to stop", async () => {
      // A ruined road makes the Scout's first hop (into rough a2) outlast the second bearer's trip to a1.
      await setRoadCondition(world, { gameId, between: ["a1", "a2"], condition: 0 });
      const scout = await spawn("a1");
      await advanceTo(ROUGH_RISE);
      await send(scout, "C_hold");
      const delivered = ROUGH_RISE + BEARER_HOP;
      await advanceTo(delivered - 1);
      assert.ok((await rows()).every((entry) => entry[4]), "still scouting while the order travels");
      await advanceTo(delivered);
      assert.deepEqual(await rows(), ["A_hold", "a1", "a2"].map((s) => [0, s, FULL_INTEL, delivered, false]));
      await advanceTo(delivered + 1);
      assert.equal((await crossings("event_log")).filter((entry) => entry.includes("intel_lost")).length, 3);
      // The Scout is still on its first hop, so it counts as in a1.
      await send(scout, "a1");
      const stopped = delivered + 1 + BEARER_HOP;
      await advanceTo(stopped);
      assert.deepEqual((await rows()).map((entry) => [entry[1], entry[3], entry[4]]), [
        ["A_hold", stopped, true], ["a1", stopped, true], ["a2", stopped, true],
      ]);
    });

    /** Guards the order handed over at send: a Scout in the sender's hold stops scouting in the same instant, and the logged order event, which carries a seat, passes the database rule. */
    it("stops scouting at once for an order given in the hold", async () => {
      const scout = await spawn("A_hold");
      await advanceTo(RISE);
      await send(scout, "a1");
      assert.deepEqual(await rows(), ["A_hold", "a1"].map((s) => [0, s, FULL_INTEL, RISE, false]));
      const logged = await db.pool.query("SELECT payload->>'seat' AS seat FROM event_log WHERE kind = 'order_at_hold'");
      assert.deepEqual(logged.rows, [{ seat: "0" }]);
    });

    /** Guards the other meeting: when the Scout walks into its waiting bearer's space, the order moves it on in the same settle, so the space it entered is not left scouting. */
    it("keeps no space scouting when the order is handed over on the Scout's arrival", async () => {
      const scout = await spawn("hub");
      await send(scout, "C_hold");
      await advanceTo(800_000);
      await order(scout, "a2");
      await advanceTo(1_400_000);
      const units = await db.pool.query<{ destination: string }>("SELECT destination FROM units");
      assert.deepEqual(units.rows, [{ destination: "C_hold" }]);
      assert.ok((await rows()).length > 0, "what was scouted before is draining");
      assert.deepEqual((await rising()).filter(([, up]) => up), []);
      assert.ok((await crossings("events")).every((entry) => entry.includes("intel_empty")));
    });
  });

  /** Guards the enemy-marker command: it needs a running game and a real space, and adds nothing when refused. */
  it("spawns enemy markers only on the map of a running game", async () => {
    const rejects = (promise: Promise<unknown>, code: string): Promise<void> =>
      assert.rejects(promise, (error: unknown) => error instanceof AppError && error.code === code);
    const before = await revision();
    await spawnEnemy(world, { gameId, space: "b1" });
    assert.equal(await revision(), before + 1);
    await rejects(spawnEnemy(world, { gameId, space: "nowhere" }), "unknown_space");
    await rejects(spawnEnemy(world, { gameId: randomUUID(), space: "b1" }), "game_not_found");
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await rejects(spawnEnemy(world, { gameId, space: "b1" }), "game_finished");
    assert.equal((await db.pool.query("SELECT 1 FROM enemies")).rowCount, 1);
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

    /** Guards the whole slice end to end: an enemy appears to the scouting seat exactly when its space fills, to no other seat even with that space in vision, and vanishes 1 ms after the Scout leaves although the space is still in vision. */
    it("shows an enemy from full intel until the Scout leaves", async () => {
      const enemy = await spawnEnemy(world, { gameId, space: "b2" });
      const scout = await spawn("hub", 0);
      await spawn("b2", 1, "soldier");
      await advanceTo(RISE - 1);
      assert.deepEqual((await view(0)).units.enemies, []);
      assert.equal(JSON.stringify(await view(0)).includes(enemy), false);
      await advanceTo(RISE);
      const seen = await view(0);
      assert.deepEqual(seen.units.enemies, [{ id: enemy, space: "b2" }]);
      assert.deepEqual(seen.intel.find((entry) => entry.space === "b2"), {
        space: "b2", level: FULL_INTEL, rising: true, changesAt: null,
      });
      for (const seat of [1, 2]) {
        const other = await view(seat);
        assert.equal(JSON.stringify(other).includes(enemy), false);
        assert.deepEqual(other.intel, []);
      }
      await order(scout, "C_hold");
      await advanceTo(RISE + 1);
      const after = await view(0);
      assert.equal(after.intel.find((entry) => entry.space === "b2")?.level, FULL_INTEL - 1);
      assert.deepEqual(after.units.enemies, []);
    });

    /** Guards the rising entries: a space is listed from the moment a Scout starts on it, still at 0, and keeps the time it will be full until it is, after which it has none. */
    it("lists a rising space from 0 with its full time", async () => {
      await spawn("hub");
      const hub = async (): Promise<unknown> => (await view(0)).intel.find((entry) => entry.space === "hub");
      assert.deepEqual(await hub(), { space: "hub", level: 0, rising: true, changesAt: RISE });
      await advanceTo(RISE / 2);
      assert.deepEqual(await hub(), { space: "hub", level: 500_000, rising: true, changesAt: RISE });
      await advanceTo(RISE);
      assert.deepEqual(await hub(), { space: "hub", level: FULL_INTEL, rising: true, changesAt: null });
    });

    /** Guards the combined vision end to end: another seat's unit appears with its destination while the viewer's unit is next to it, and goes once that unit is no longer near. */
    it("shows an ally only while a unit is near it", async () => {
      const theirs = await spawn("b1", 1, "soldier");
      await order(theirs, "B_hold");
      assert.deepEqual((await view(0)).units.allies, []);
      const mine = await spawn("b2", 0, "builder");
      assert.deepEqual((await view(0)).units.allies.map((u) => [u.id, u.travel?.destination]), [[theirs, "B_hold"]]);
      await order(mine, "a2");
      await advanceTo(3_000_000);
      assert.deepEqual((await view(0)).units.allies, []);
    });
  });
});
