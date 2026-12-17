/**
 * Regression tests for what was already refused around a kicked and frozen seat before it could be claimed (#302): the
 * kicked account, outsiders and the account a seat was taken from, the frozen seat's commands, and the database rules.
 * They are written to pass both before and after that change, so they use only what existed before it.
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
import { DAY_MS } from "../src/world/inactivity.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

interface Account {
  id: string;
  token: string;
}

describe("refusals around a frozen seat", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  /** Seat 0's account, kicked before each test. */
  let alice: Account;
  /** Holds seat 1. */
  let bob: Account;
  /** Holds no seat. */
  let mallory: Account;
  let gameId: string;

  async function register(name: string): Promise<Account> {
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
    const registered = response.json<{ account_id: string; token: string }>();
    return { id: registered.account_id, token: registered.token };
  }

  async function status(route: string, account: Account, payload?: Record<string, unknown>): Promise<number> {
    const response = await app.inject({
      method: payload === undefined ? "GET" : "POST",
      url: `/games/${gameId}/${route}`,
      headers: { authorization: `Bearer ${account.token}` },
      ...(payload === undefined ? {} : { payload }),
    });
    return response.statusCode;
  }

  const seatUpdate = (seat: number, accountId: string): Promise<unknown> =>
    db.pool.query("UPDATE seats SET account_id = $3, frozen_reason = NULL WHERE game_id = $1 AND index = $2", [
      gameId,
      seat,
      accountId,
    ]);

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    alice = await register("Alice");
    bob = await register("Bob");
    mallory = await register("Mallory");
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, accountIds: [alice.id, bob.id] });
    // Bob opens the game, so only Alice's time runs out.
    wall.advance((DEFAULT_RULESET.inactivity_kick_days - 1) * DAY_MS);
    assert.equal(await status("view", bob), 200);
    wall.advance(2 * DAY_MS);
    await settle(world, gameId);
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** Guards the kick itself: the kicked account and an outsider are refused on every game route. */
  it("answers 404 to the kicked account and an outsider on every game route", async () => {
    for (const account of [alice, mallory]) {
      assert.equal(await status("view", account), 404);
      assert.equal(await status("messages", account, { toSeat: 1, body: "hi", idempotencyKey: randomUUID() }), 404);
      assert.equal(await status("orders", account, { unitId: randomUUID(), destination: "hub", idempotencyKey: randomUUID() }), 404);
      assert.equal(await status("kick-votes", account, { targetSeat: 1, idempotencyKey: randomUUID() }), 404);
    }
  });

  /** Guards the database rule that keeps a kicked account out, even when the write also unfreezes the seat. */
  it("refuses to seat the kicked account again", async () => {
    await assert.rejects(seatUpdate(0, alice.id), /kicked/);
  });

  /** Guards one seat per account: an account that already holds a seat cannot take a second one. */
  it("refuses a second seat for one account", async () => {
    await assert.rejects(seatUpdate(0, bob.id), /seats_one_per_account/);
  });

  /** Guards the freeze: a frozen seat sends nothing. */
  it("refuses a message from the frozen seat", async () => {
    await assert.rejects(
      sendMessage(world, { gameId, fromSeat: 0, accountId: NO_PLAYER, toSeat: 1, body: "hi", idempotencyKey: randomUUID() }),
      { code: "seat_frozen" },
    );
  });

  /** Guards a replaced seat: the account it was taken from gets the outsider's 404, and the new one is let in. */
  it("answers 404 to the account a seat was taken from", async () => {
    await seatUpdate(0, mallory.id);
    assert.equal(await status("view", mallory), 200);
    assert.equal(await status("view", alice), 404);
    assert.equal(await status("messages", alice, { toSeat: 1, body: "hi", idempotencyKey: randomUUID() }), 404);
  });
});
