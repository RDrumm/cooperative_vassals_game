/** Covers orders through bearers (`POST /games/:id/orders`, issue #198): the access checks and identical 404s, validation, idempotent replay, the free-bearer limit, a bearer chasing a moving unit and walking home, the newest-send-wins rule in both arrival orders, removed units, destroyed bearers, and what each seat's view shows of an order bearer. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { destroyBearer, sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, loadGame, loadSeats } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { qaPause } from "../src/world/qa.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** One bearer hop on flat ground (`FLAT_GROUND`). */
const HOP = 600_000;
const NOT_FOUND = { error: { code: "game_not_found", message: "That game does not exist." } };

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface Bearer {
  state: string;
  route: string[] | null;
  from_index: number | null;
  to_index: number | null;
  order_id: string | null;
}

const AT_HOLD: Bearer = { state: "at_hold", route: null, from_index: null, to_index: null, order_id: null };

describe("orders through bearers", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let gameId: string;
  const tokens: string[] = [];
  let eve = "";

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset: FLAT_GROUND });
    tokens.length = 0;
    for (const [index, name] of ["Alice", "Bob", "Cy"].entries()) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId, index, registered.account_id,
      ]);
    }
    const stranger = await app.inject({ method: "POST", url: "/accounts", payload: { name: "Eve" } });
    eve = stranger.json<{ token: string }>().token;
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const spawn = (space: SpaceId, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId, seat, kind: "soldier", space });

  async function post(token: string | null, id: string, payload: unknown): Promise<Reply> {
    const response = await app.inject({
      method: "POST",
      url: `/games/${id}/orders`,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  }

  const payload = (unitId: string, destination: string, idempotencyKey: string = randomUUID()): Record<string, string> => ({
    unitId, destination, idempotencyKey,
  });

  /** Sends seat 0's order and returns its id. */
  async function send(unitId: string, destination: SpaceId): Promise<string> {
    const sent = await post(tokens[0] as string, gameId, payload(unitId, destination));
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    return sent.body["orderId"] as string;
  }

  async function advanceTo(gameMs: number): Promise<void> {
    wall.advance(gameMs - (await settle(world, gameId)).gameNow);
    await settle(world, gameId);
  }

  async function unit(unitId: string): Promise<{ space: string; destination: string | null }> {
    const result = await db.pool.query<{ space: string; destination: string | null }>(
      "SELECT space, destination FROM units WHERE id = $1",
      [unitId],
    );
    return result.rows[0] as { space: string; destination: string | null };
  }

  /** Puts an idle unit somewhere else without waiting for it to walk there. */
  async function teleport(unitId: string, space: SpaceId): Promise<void> {
    await db.pool.query("UPDATE units SET space = $2 WHERE id = $1", [unitId, space]);
  }

  async function bearer(slot = 0, seat = 0): Promise<Bearer> {
    const result = await db.pool.query<Bearer>(
      "SELECT state, route, from_index, to_index, order_id FROM bearers WHERE game_id = $1 AND seat = $2 AND slot = $3",
      [gameId, seat, slot],
    );
    return result.rows[0] as Bearer;
  }

  async function count(table: "orders" | "events"): Promise<number> {
    const result = await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE game_id = $1`, [gameId]);
    // Every game has its next daily healing queued (#416).
    const standing = table === "events" ? 1 : 0;
    return Number(result.rows[0]?.n) - standing;
  }

  /** What became of each order when its bearer met its unit, whichever of the two arrived, in the order it happened. */
  async function results(): Promise<string[]> {
    const log = await db.pool.query<{ result: string }>(
      `SELECT result FROM (
         SELECT outcome->>'result' AS result, due_at, sequence FROM event_log
           WHERE game_id = $1 AND kind = 'bearer_arrive'
         UNION ALL
         SELECT handed->>'result', due_at, sequence FROM event_log,
           jsonb_array_elements(outcome::jsonb->'orders') AS handed
           WHERE game_id = $1 AND kind = 'unit_arrive'
       ) AS met WHERE result IN ('applied', 'ignored', 'unit_gone') ORDER BY due_at, sequence`,
      [gameId],
    );
    return log.rows.map((row) => row.result);
  }

  async function viewOf(seat: number): Promise<SeatView> {
    const response = await app.inject({
      method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    return response.json<SeatView>();
  }

  /** Guards the whole trip: the unit does nothing until the bearer reaches it, then obeys; the bearer walks home and is free again. */
  it("applies the order when the bearer arrives, then the bearer walks home", async () => {
    const id = await spawn("a2");
    const sent = await post(tokens[0] as string, gameId, payload(id, "hub"));
    assert.equal(sent.status, 200);
    assert.match(sent.body["orderId"] as string, /^[0-9a-f-]{36}$/);
    assert.equal(sent.body["sentAt"], 0);
    assert.deepEqual(await bearer(), {
      state: "outbound", route: ["A_hold", "a1", "a2"], from_index: 0, to_index: 1, order_id: sent.body["orderId"],
    });
    await advanceTo(2 * HOP - 1);
    assert.deepEqual(await unit(id), { space: "a2", destination: null });
    await advanceTo(2 * HOP);
    assert.deepEqual(await unit(id), { space: "a2", destination: "hub" });
    assert.deepEqual(await bearer(), {
      state: "returning", route: ["A_hold", "a1", "a2"], from_index: 2, to_index: 1, order_id: sent.body["orderId"],
    });
    await advanceTo(4 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
    assert.deepEqual(await unit(id), { space: "hub", destination: null });
    assert.deepEqual(await results(), ["applied"]);
  });

  /** Guards Q1: at every hop the bearer heads for the space its moving unit is in now, delivers where it catches up, and takes the shortest path home. */
  it("chases a moving unit, re-routing at each hop", async () => {
    const id = await spawn("a2");
    await setUnitDestination(world, { gameId, unitId: id, destination: "C_hold" });
    await send(id, "hub");
    assert.deepEqual((await bearer()).route, ["A_hold", "a1", "a2"]);
    const routes: [number, string[]][] = [
      [HOP, ["a1", "a2", "hub"]],
      [2 * HOP, ["a2", "hub", "c1", "C_hold"]],
      [3 * HOP, ["hub", "c1", "C_hold"]],
      [4 * HOP, ["c1", "C_hold"]],
    ];
    for (const [time, route] of routes) {
      await advanceTo(time);
      const now = await bearer();
      assert.deepEqual([now.state, now.route, now.from_index, now.to_index], ["outbound", route, 0, 1], String(time));
    }
    await advanceTo(5 * HOP);
    assert.deepEqual(await unit(id), { space: "C_hold", destination: "hub" });
    const home = await bearer();
    assert.deepEqual([home.state, home.route, home.from_index], ["returning", ["A_hold", "a1", "a2", "hub", "c1", "C_hold"], 5]);
    await advanceTo(10 * HOP - 1);
    assert.equal((await bearer()).state, "returning");
    await advanceTo(10 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
  });

  /**
   * Guards the head-on meeting (designer, 2026-11-29): a unit walking towards its bearer enters the space the bearer is
   * leaving and gets the order there and then; it turns from there, and the bearer drops its hop and walks home.
   */
  it("delivers when a unit walking head-on enters the bearer's space", async () => {
    const id = await spawn("B_hold");
    const orderId = await send(id, "c1");
    // The unit sets off just under half a hop later, so it enters a2 while the bearer is on its way out of it.
    const left = 299_000;
    await advanceTo(left);
    await setUnitDestination(world, { gameId, unitId: id, destination: "A_hold" });
    const met = left + 1_200_000;
    await advanceTo(met - 1);
    assert.deepEqual([(await bearer()).route, await results()], [["a2", "hub"], []]);
    await advanceTo(met);
    assert.deepEqual(await unit(id), { space: "a2", destination: "c1" });
    assert.deepEqual(await bearer(), {
      state: "returning", route: ["A_hold", "a1", "a2"], from_index: 2, to_index: 1, order_id: orderId,
    });
    const log = await db.pool.query<{ outcome: unknown }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'unit_arrive' AND due_at = $2",
      [gameId, met],
    );
    assert.deepEqual(log.rows.map((row) => row.outcome), [
      { unitId: id, at: "a2", result: "onward", orders: [{ seat: 0, slot: 0, orderId, result: "applied" }] },
    ]);
    const arrivals = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'bearer_arrive'",
      [gameId],
    );
    assert.deepEqual(arrivals.rows.map((row) => Number(row.due_at)), [met + HOP], "only the hop home is queued");
    await advanceTo(met + 2 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
    await advanceTo(20 * HOP);
    assert.deepEqual(await unit(id), { space: "c1", destination: null });
  });

  /** Guards the other side of a head-on meeting: a bearer arriving in the space an oncoming unit has not yet left delivers on arrival. */
  it("delivers when the bearer enters the space an oncoming unit is still in", async () => {
    const id = await spawn("a1");
    await send(id, "hub");
    await advanceTo(HOP - 100_000);
    await setUnitDestination(world, { gameId, unitId: id, destination: "A_hold" });
    await advanceTo(HOP);
    assert.deepEqual(await unit(id), { space: "a1", destination: "hub" });
    assert.deepEqual(await results(), ["applied"]);
  });

  /** Guards a unit arriving into the sender's hold while the bearer is still on its first hop out: the order is handed over and the bearer is free at once, and another seat's bearer is untouched. */
  it("delivers at once when the unit arrives into the bearer's space", async () => {
    const id = await spawn("a1");
    const other = await spawn("b1", 1);
    await send(id, "hub");
    assert.equal((await post(tokens[1] as string, gameId, payload(other, "hub"))).status, 200);
    await setUnitDestination(world, { gameId, unitId: id, destination: "A_hold" });
    await advanceTo(300_000);
    assert.deepEqual(await bearer(), AT_HOLD);
    assert.deepEqual(await unit(id), { space: "A_hold", destination: "hub" });
    assert.equal((await bearer(0, 1)).state, "outbound");
    assert.deepEqual(await unit(other), { space: "b1", destination: null });
  });

  /** Guards two orders waiting in the space a unit walks into: both are handed over in send order, so the newer one stands, and both bearers are free. */
  it("hands over every waiting order when the unit arrives, newest last", async () => {
    const id = await spawn("a1");
    await send(id, "hub");
    await send(id, "c1");
    await setUnitDestination(world, { gameId, unitId: id, destination: "A_hold" });
    await advanceTo(300_000);
    assert.deepEqual(await unit(id), { space: "A_hold", destination: "c1" });
    assert.deepEqual([await bearer(0), await bearer(1)], [AT_HOLD, AT_HOLD]);
    const log = await db.pool.query<{ results: string[] }>(
      `SELECT jsonb_path_query_array(outcome::jsonb, '$.orders[*].result') AS results FROM event_log
       WHERE game_id = $1 AND kind = 'unit_arrive'`,
      [gameId],
    );
    assert.deepEqual(log.rows.map((row) => row.results), [["applied", "applied"]]);
  });

  /** Guards that only an outbound bearer hands over: a unit walking into the space of its bearer on the way home changes nothing about that bearer. */
  it("leaves a returning bearer alone when its unit arrives into its space", async () => {
    const id = await spawn("a1");
    await send(id, "a1");
    await advanceTo(HOP);
    const before = await bearer();
    assert.equal(before.state, "returning");
    await teleport(id, "a2");
    await setUnitDestination(world, { gameId, unitId: id, destination: "a1" });
    await advanceTo(HOP + 300_000);
    assert.deepEqual(await unit(id), { space: "a1", destination: null });
    assert.deepEqual(await bearer(), before);
    assert.deepEqual(await results(), ["applied"]);
  });

  /** Guards the ownership check at arrival (C2): a unit that is no longer the sender's when the bearer next stops never gets the order. */
  it("drops an order whose unit has changed seat", async () => {
    const id = await spawn("hub");
    await send(id, "a2");
    await db.pool.query("UPDATE units SET seat = 1 WHERE id = $1", [id]);
    await advanceTo(HOP);
    assert.deepEqual(await results(), ["unit_gone"]);
    assert.deepEqual(await unit(id), { space: "hub", destination: null });
    await advanceTo(2 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
  });

  /** Guards a catch-up in the sender's own hold: a unit that reaches the hold while its bearer is out gets the order there, and the bearer is free at once. */
  it("rests at the hold when it catches the unit there", async () => {
    const id = await spawn("a1");
    await send(id, "a2");
    await teleport(id, "A_hold");
    await advanceTo(HOP);
    assert.deepEqual((await bearer()).route, ["a1", "A_hold"]);
    await advanceTo(2 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
    assert.equal((await unit(id)).destination, "a2");
  });

  /** Guards a unit in the sender's hold: no distance, so the order applies at send and the bearer never leaves; a bearer must still be free. */
  it("applies at once to a unit in the sender's hold, but still needs a free bearer", async () => {
    const id = await spawn("A_hold");
    await send(id, "a2");
    assert.deepEqual(await unit(id), { space: "A_hold", destination: "a2" });
    assert.deepEqual(await bearer(), AT_HOLD);
    const stored = await db.pool.query<{ order_seq: string }>("SELECT order_seq FROM units WHERE id = $1", [id]);
    assert.equal(stored.rows[0]?.order_seq, "0");
    for (const body of ["one", "two"]) {
      await sendMessage(world, { gameId, fromSeat: 0, toSeat: 1, body, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    }
    const refused = await post(tokens[0] as string, gameId, payload(id, "A_hold"));
    assert.equal(refused.status, 409);
    assert.equal((refused.body["error"] as { code: string }).code, "no_bearer_available");
    assert.equal((await unit(id)).destination, "a2");
  });

  /** Guards the record of an order handed over at send: with no bearer arrival, its outcome still reaches the event log once, even when the key is repeated. */
  it("logs an order applied at send in the hold", async () => {
    const id = await spawn("A_hold");
    await advanceTo(1000);
    const body = payload(id, "a2");
    const orderId = (await post(tokens[0] as string, gameId, body)).body["orderId"];
    await post(tokens[0] as string, gameId, body);
    const log = await db.pool.query<{ due_at: string; payload: unknown; outcome: unknown; actor: string }>(
      "SELECT due_at, payload, outcome, actor FROM event_log WHERE game_id = $1 AND kind = 'order_at_hold'",
      [gameId],
    );
    assert.deepEqual(log.rows, [{
      due_at: "1000",
      payload: { seat: 0, slot: 0, orderId },
      outcome: { seat: 0, slot: 0, at: "A_hold", result: "applied" },
      actor: "system",
    }]);
  });

  /** Guards Q2: an order naming the space a moving unit is in when it arrives stops the unit there and cancels its hop. */
  it("stops a unit sent to the space it is in", async () => {
    const id = await spawn("a1");
    await send(id, "a1");
    await advanceTo(HOP - 100_000);
    await setUnitDestination(world, { gameId, unitId: id, destination: "B_hold" });
    await advanceTo(HOP);
    assert.deepEqual(await unit(id), { space: "a1", destination: null });
    await advanceTo(20 * HOP);
    assert.deepEqual(await unit(id), { space: "a1", destination: null });
    assert.equal(await count("events"), 0);
  });

  /** Guards C2 when orders arrive in send order: A takes effect, then B replaces it. */
  it("applies A then B when A arrives first", async () => {
    const id = await spawn("hub");
    await send(id, "a2");
    await advanceTo(1000);
    await send(id, "c1");
    await advanceTo(3 * HOP);
    assert.deepEqual(await results(), ["applied"]);
    await advanceTo(3 * HOP + 1000);
    assert.deepEqual(await results(), ["applied", "applied"]);
    await advanceTo(20 * HOP);
    assert.deepEqual(await unit(id), { space: "c1", destination: null });
  });

  /**
   * Sends A to a unit far away, brings the unit next to the hold, then sends B, which therefore arrives first. A's
   * bearer is three hops out by then and has to walk back.
   */
  async function sendOutOfOrder(): Promise<string> {
    const id = await spawn("B_hold");
    await send(id, "C_hold");
    await advanceTo(3 * HOP - 1000);
    await teleport(id, "a1");
    await send(id, "a2");
    return id;
  }

  /** Guards C2 when the newer order arrives first: it is applied, and the older one is ignored when it arrives; both bearers come home. */
  it("ignores A when B arrived first", async () => {
    const id = await sendOutOfOrder();
    await advanceTo(4 * HOP - 1000);
    assert.deepEqual(await results(), ["applied"]);
    assert.equal((await unit(id)).destination, "a2");
    await db.pool.query("UPDATE events SET due_at = due_at + $2 WHERE game_id = $1 AND kind = 'unit_arrive'", [
      gameId, 5 * HOP,
    ]);
    await advanceTo(6 * HOP);
    assert.deepEqual(await results(), ["applied", "ignored"]);
    assert.deepEqual(await unit(id), { space: "a1", destination: "a2" });
    await advanceTo(20 * HOP);
    assert.deepEqual([await bearer(0), await bearer(1)], [AT_HOLD, AT_HOLD]);
  });

  /** Guards that the comparison is against the newest order received: an old order arriving after a newer one has finished does not restart anything. */
  it("ignores an old order after a newer one has finished", async () => {
    const id = await sendOutOfOrder();
    await advanceTo(5 * HOP - 1000);
    assert.deepEqual(await unit(id), { space: "a2", destination: null });
    await advanceTo(20 * HOP);
    assert.deepEqual(await results(), ["applied", "ignored"]);
    assert.deepEqual(await unit(id), { space: "a2", destination: null });
  });

  /** Guards the sequence number when game time stands still: two orders sent while the clock is paused still have an order, so the second wins. */
  it("numbers orders sent at the same game time in send order", async () => {
    // Only a sandbox game can be paused (QA), so this test plays in one, with the same accounts in the same seats.
    const accountIds = (await loadSeats(db.pool, gameId)).map((seat) => seat.accountId as string);
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, accountIds });
    await qaPause(world, gameId);
    const id = await spawn("A_hold");
    await send(id, "a2");
    await send(id, "A_hold");
    await send(id, "hub");
    const stored = await db.pool.query<{ seq: string; sent_at: string }>("SELECT seq, sent_at FROM orders ORDER BY seq");
    assert.deepEqual(stored.rows.map((row) => [Number(row.seq), Number(row.sent_at)]), [[0, 0], [1, 0], [2, 0]]);
    assert.equal((await unit(id)).destination, "hub");
  });

  /** Guards that numbers are per unit: orders to different units never block each other. */
  it("keeps orders to different units independent", async () => {
    const first = await spawn("A_hold");
    const second = await spawn("a1");
    await send(second, "a2");
    await send(first, "a1");
    await advanceTo(HOP);
    assert.deepEqual(await results(), ["applied"]);
    assert.equal((await unit(second)).destination, "a2");
  });

  /** Guards validation at application: a unit removed while the bearer is out loses the order, the bearer turns home at its next stop, and the sender can send nothing more to it. */
  it("drops an order whose unit has been removed", async () => {
    const id = await spawn("hub");
    await send(id, "a2");
    await db.pool.query("DELETE FROM units WHERE id = $1", [id]);
    await advanceTo(HOP);
    assert.deepEqual(await results(), ["unit_gone"]);
    assert.equal((await bearer()).state, "returning");
    await advanceTo(2 * HOP);
    assert.deepEqual(await bearer(), AT_HOLD);
    const again = await post(tokens[0] as string, gameId, payload(id, "a2"));
    assert.deepEqual(again, { status: 404, body: NOT_FOUND });
  });

  /** Guards F2: a repeated key returns the first result and launches nothing, even in another case, with no bearer free and the unit gone. */
  it("replays an idempotency key without sending twice", async () => {
    const id = await spawn("hub");
    const key = randomUUID();
    const first = await post(tokens[0] as string, gameId, payload(id, "a2", key));
    await send(id, "c1");
    await db.pool.query("DELETE FROM units WHERE id = $1", [id]);
    const before = (await loadGame(db.pool, gameId))?.revision;
    const repeat = await post(tokens[0] as string, gameId, payload(id, "b1", key.toUpperCase()));
    assert.deepEqual(repeat, first);
    assert.equal(await count("orders"), 2);
    assert.equal((await loadGame(db.pool, gameId))?.revision, before);
  });

  /** Guards that a key belongs to one seat: another seat using the same key sends its own order. */
  it("scopes idempotency keys to the sending seat", async () => {
    const key = randomUUID();
    const mine = await post(tokens[0] as string, gameId, payload(await spawn("hub"), "a2", key));
    const theirs = await post(tokens[1] as string, gameId, payload(await spawn("hub", 1), "b2", key));
    assert.equal(theirs.status, 200);
    assert.notEqual(theirs.body["orderId"], mine.body["orderId"]);
  });

  /** Guards access: no token is a 401; another seat's unit, an unknown or malformed unit, a non-member, an unknown and a malformed game all get the identical 404 and create nothing. */
  it("answers another seat's unit exactly like a game the caller is not in", async () => {
    const mine = await spawn("hub");
    const theirs = await spawn("hub", 1);
    assert.equal((await post(null, gameId, payload(mine, "a2"))).status, 401);
    const alice = tokens[0] as string;
    const attempts = [
      await post(alice, gameId, payload(theirs, "a2")),
      await post(alice, gameId, payload(theirs, "nowhere")),
      await post(alice, gameId, payload(randomUUID(), "a2")),
      await post(alice, gameId, payload("not-a-unit", "a2")),
      await post(eve, gameId, payload(mine, "a2")),
      await post(alice, randomUUID(), payload(mine, "a2")),
      await post(alice, "not-a-uuid", payload(mine, "a2")),
    ];
    for (const attempt of attempts) {
      assert.deepEqual(attempt, { status: 404, body: NOT_FOUND });
    }
    assert.equal(await count("orders"), 0);
    assert.deepEqual(await bearer(), AT_HOLD);
  });

  /** Guards validation: missing or mistyped fields, a bad key, a space not on the map and a finished game create nothing. */
  it("rejects invalid input with a stable error", async () => {
    const id = await spawn("hub");
    const token = tokens[0] as string;
    const cases: [unknown, number, string][] = [
      [undefined, 400, "bad_request"],
      [{ destination: "a2", idempotencyKey: randomUUID() }, 400, "bad_request"],
      [{ unitId: id, destination: 5, idempotencyKey: randomUUID() }, 400, "bad_request"],
      [{ unitId: id, destination: "a2" }, 400, "bad_request"],
      [payload(id, "a2", "nope"), 400, "bad_request"],
      [payload(id, "nowhere"), 400, "unknown_space"],
      [payload(id, "a\u0000"), 400, "unknown_space"],
    ];
    const check = async (body: unknown, status: number, code: string): Promise<void> => {
      const result = await post(token, gameId, body);
      assert.equal(result.status, status, code);
      assert.equal((result.body["error"] as { code: string }).code, code);
    };
    for (const [body, status, code] of cases) {
      await check(body, status, code);
    }
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await check(payload(id, "a2"), 409, "game_finished");
    assert.equal(await count("orders"), 0);
  });

  /** Guards the destruction path: a destroyed bearer's order is lost, its arrival is cancelled, and the unit never changes. */
  it("loses the order of a destroyed bearer", async () => {
    const id = await spawn("hub");
    await send(id, "a2");
    const before = (await loadGame(db.pool, gameId))?.revision ?? 0;
    await destroyBearer(world, { gameId, seat: 0, slot: 0 });
    assert.equal((await loadGame(db.pool, gameId))?.revision, before + 1);
    assert.equal(await count("events"), 0);
    assert.equal(await bearer(), undefined);
    await advanceTo(20 * HOP);
    assert.deepEqual(await unit(id), { space: "hub", destination: null });
    assert.deepEqual(await results(), []);
  });

  /** Guards that destroying one bearer touches only it: another seat's bearer in the same slot still delivers, and a destroyed message bearer's message stays undelivered. */
  it("destroys only the named bearer, message or order", async () => {
    for (const [fromSeat, toSeat] of [[0, 1], [1, 0]] as const) {
      await sendMessage(world, { gameId, fromSeat, toSeat, body: "hello", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    }
    await destroyBearer(world, { gameId, seat: 0, slot: 0 });
    await advanceTo(20 * HOP);
    const delivered = await db.pool.query<{ sender_seat: number; delivered: boolean }>(
      "SELECT sender_seat, delivered_at IS NOT NULL AS delivered FROM messages ORDER BY sender_seat",
    );
    assert.deepEqual(delivered.rows, [{ sender_seat: 0, delivered: false }, { sender_seat: 1, delivered: true }]);
  });

  /** Guards the destroy command's refusals: an unknown bearer, a finished game and an unknown game. */
  it("refuses to destroy what is not there", async () => {
    const rejects = (promise: Promise<unknown>, code: string): Promise<void> =>
      assert.rejects(promise, (error: unknown) => error instanceof AppError && error.code === code);
    await rejects(destroyBearer(world, { gameId, seat: 0, slot: 9 }), "bearer_not_found");
    await rejects(destroyBearer(world, { gameId: randomUUID(), seat: 0, slot: 0 }), "game_not_found");
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await rejects(destroyBearer(world, { gameId, seat: 0, slot: 0 }), "game_finished");
  });

  /** Guards the 2026-11-29 fog rule: another seat that sees an outbound order bearer gets only its next space as the destination, while the owner gets the unit's space; going home it shows the sender's hold; a bearer entry names neither the order nor the unit. The unit itself is listed only as an ally, here because it stands in seat 2's hold (#199). */
  it("hides where an order bearer is heading from other seats", async () => {
    const id = await spawn("C_hold");
    const orderId = await send(id, "c1");
    await advanceTo(3 * HOP);
    const watcher = await viewOf(2);
    assert.deepEqual(watcher.units.others.map((other) => other.travel), [
      { from: "hub", to: "c1", departedAt: 3 * HOP, arrivesAt: 4 * HOP, destination: "c1" },
    ]);
    const text = JSON.stringify(watcher);
    assert.ok(!text.includes(orderId));
    assert.ok(!JSON.stringify(watcher.units.others).includes(id));
    assert.deepEqual(watcher.units.allies.map((ally) => ally.id), [id], "in vision, so seen as a unit");
    await advanceTo(HOP * 5 - 1);
    assert.equal((await viewOf(2)).units.others[0]?.travel.destination, "C_hold");
    await advanceTo(HOP * 7);
    assert.deepEqual((await viewOf(2)).units.others.map((other) => other.travel.destination), ["A_hold"]);
  });

  /** Guards the owner's side: an own order bearer looks like any other own bearer, with the real destination, no message and no new field. */
  it("shows the owner the real destination and nothing about the order", async () => {
    const id = await spawn("hub");
    const orderId = await send(id, "a2");
    const view = await viewOf(0);
    assert.deepEqual(view.units.bearers[0], {
      slot: 0,
      state: "outbound",
      messageId: null,
      travel: { from: "A_hold", to: "a1", departedAt: 0, arrivesAt: HOP, destination: "hub" },
    });
    assert.deepEqual(Object.keys(view.units.own[0] ?? {}).sort(), ["fighting", "health", "heldDestination", "id", "kind", "space", "travel"]);
    assert.ok(!JSON.stringify(view).includes(orderId));
  });
});
