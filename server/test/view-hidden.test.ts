/**
 * Regression tests for what `GET /games/:id/view` must keep hidden (issue #199): units, bearers and messages of other
 * seats outside the viewer's vision, and never their slots, message ids, bodies, counts or bearers waiting at a hold.
 * Written to pass both before and after unit vision and Scout intel, so they use only the HTTP view and old commands.
 * Seat 0's hold vision (radius 2) is A_hold, a1 and a2; every "outside vision" case stays away from those and from
 * the neighbours of seat 0's units.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { SpaceId } from "./fixtures/map.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** The clock step, equal to the base `bearer_seconds_per_hop` (600 game seconds). A hop varies with terrain and road. */
const BEARER_HOP_MS = 600_000;
const SECRET = "the-hidden-body";
const VIEW_KEYS_FOR_BEARER = ["seat", "travel"];

describe("what the view keeps hidden", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let gameId: string;
  const tokens: string[] = [];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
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
    await db.close();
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

  /** A view without the two fields that move whenever anything at all happens. */
  async function stable(seat: number): Promise<Omit<SeatView, "revision" | "serverTime">> {
    const rest: Partial<SeatView> = await view(seat);
    delete rest.revision;
    delete rest.serverTime;
    return rest as Omit<SeatView, "revision" | "serverTime">;
  }

  function spawn(space: SpaceId, seat: number, kind: UnitKind): Promise<string> {
    return spawnUnit(world, { gameId, seat, kind, space });
  }

  function send(fromSeat: number, toSeat: number): Promise<{ messageId: string }> {
    return sendMessage(world, { gameId, fromSeat, toSeat, body: SECRET, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
  }

  /** Guards "everything outside your vision is hidden": other seats' units of every kind, idle and moving, far from seat 0's hold and units, leave seat 0's view exactly as it was, so neither they nor their number can be read from it. */
  it("is unchanged by other seats' units outside vision", async () => {
    await spawn("A_hold", 0, "soldier");
    const before = await stable(0);
    const ids: string[] = [];
    for (const space of ["hub", "b2", "b1", "B_hold", "c1", "C_hold"] as const) {
      for (const kind of ["soldier", "scout", "builder"] as const) {
        ids.push(await spawn(space, 1, kind), await spawn(space, 2, kind));
      }
    }
    const moving = await spawn("C_hold", 2, "soldier");
    await setUnitDestination(world, { gameId, unitId: moving, destination: "B_hold" });
    assert.deepEqual(await stable(0), before);
    const text = JSON.stringify(await view(0));
    for (const id of [...ids, moving]) {
      assert.equal(text.includes(id), false);
    }
    assert.ok(JSON.stringify(await view(2)).includes(moving), "control: the owner sees it");
  });

  /** Guards the intel secret: another seat's Scout scouting for hours, long enough to fill any intel, changes nothing in a view whose seat cannot see it. */
  it("is unchanged by another seat's scouting", async () => {
    const before = await stable(0);
    await spawn("B_hold", 1, "scout");
    wall.advance(24 * 60 * 60 * 1000);
    assert.deepEqual(await stable(0), before);
  });

  /** Guards the message secret through a bearer's whole trip from seat 1 to seat 2: the third seat never gets the message id or body, the recipient gets neither before delivery, and any foreign bearer it does see carries only a seat and its travel. */
  it("never shows a foreign message id, body or bearer slot", async () => {
    const { messageId } = await send(1, 2);
    for (let hop = 0; hop <= 10; hop += 1) {
      for (const seat of [0, 2]) {
        const seen = await view(seat);
        const text = JSON.stringify(seen);
        const delivered = seat === 2 && seen.messages.length > 0;
        if (!delivered) {
          assert.equal(text.includes(messageId), false, `seat ${String(seat)}, hop ${String(hop)}`);
          assert.equal(text.includes(SECRET), false, `seat ${String(seat)}, hop ${String(hop)}`);
        }
        for (const bearer of seen.units.others) {
          assert.deepEqual(Object.keys(bearer).sort(), VIEW_KEYS_FOR_BEARER);
        }
        assert.ok(seen.units.bearers.every((bearer) => bearer.messageId === null || bearer.messageId !== messageId));
      }
      wall.advance(BEARER_HOP_MS);
    }
    assert.equal((await view(2)).messages.length, 1, "control: it was delivered");
    assert.equal((await view(0)).messages.length, 0);
  });

  /** Guards the bearer fog: a foreign bearer on a road outside seat 0's vision is not in its view, even with seat 0's own unit at its hold. */
  it("hides a foreign bearer outside vision", async () => {
    await spawn("A_hold", 0, "scout");
    await send(1, 2);
    wall.advance(BEARER_HOP_MS);
    assert.deepEqual((await view(0)).units.others, []);
    assert.equal((await view(1)).units.bearers.length, 2, "control: the bearer exists and its owner sees it nearby");
  });

  /** Guards the bearer-count secret: seat 1's bearers waiting at its hold are listed to nobody, even while a seat 0 unit stands in or next to that hold. */
  it("never shows another seat's bearers waiting at their hold", async () => {
    await spawn("B_hold", 0, "scout");
    await spawn("b1", 0, "soldier");
    const seen = await view(0);
    assert.deepEqual(seen.units.others, []);
    assert.deepEqual(seen.units.bearers.map((bearer) => bearer.slot), [0, 1], "only seat 0's own two");
  });
});
