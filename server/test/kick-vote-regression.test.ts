/**
 * Regression tests for what a kick already refused and hid before the ally vote (#300), which changes `kickSeat` and
 * the view. They are written to pass both before and after that change, so they use only the calls that existed before
 * it. The refusals on messages and orders are in `frozen-regression.test.ts`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { Json } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { kickSeat } from "../src/world/inactivity.ts";
import { runCommand } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";

interface Account {
  id: string;
  name: string;
  token: string;
}

describe("what a kick refused and hid before the vote", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  /** Seats 0, 1 and 2, in order. */
  let accounts: Account[];
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    accounts = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accounts.push({ id: registered.account_id, name, token: registered.token });
    }
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, accountIds: accounts.map((account) => account.id) });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  function kick(seat: number): Promise<string | null> {
    return runCommand(world, gameId, async ({ client, game, now }) => {
      const schedule = (kind: string, dueAt: number, payload?: Json): Promise<void> =>
        scheduleEvent(client, gameId, kind, dueAt, payload);
      const kicked = await kickSeat({ client, gameId, config: game.config, map: FIXTURE_WORLD, now, schedule }, seat, "vote");
      return { value: kicked, changed: true };
    });
  }

  async function view(seat: number): Promise<{ status: number; body: string }> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${gameId}/view`,
      headers: { authorization: `Bearer ${(accounts[seat] as Account).token}` },
    });
    return { status: response.statusCode, body: response.body };
  }

  async function holders(): Promise<(string | null)[]> {
    const seats = await db.pool.query<{ account_id: string | null }>(
      "SELECT account_id FROM seats WHERE game_id = $1 ORDER BY index",
      [gameId],
    );
    return seats.rows.map((row) => row.account_id);
  }

  /** Guards the blast radius: one kick removes one seat's account, and a repeat does nothing. */
  it("kicks only the seat asked for, once", async () => {
    const [alice, bob, cy] = accounts as [Account, Account, Account];
    assert.equal(await kick(0), alice.id);
    assert.equal(await kick(0), null);
    assert.deepEqual(await holders(), [null, bob.id, cy.id]);
    const checks = await db.pool.query<{ seat: number }>(
      "SELECT (payload->>'seat')::int AS seat FROM events WHERE game_id = $1 AND kind = 'seat_inactivity' ORDER BY 1",
      [gameId],
    );
    assert.deepEqual(checks.rows, [{ seat: 1 }, { seat: 2 }]);
  });

  /** Guards the permanence of a kick: the account gets the non-member 404 and the database refuses to seat it again. */
  it("keeps a kicked account out for good", async () => {
    await kick(0);
    const gone = await view(0);
    assert.equal(gone.status, 404);
    assert.match(gone.body, /game_not_found/);
    await assert.rejects(
      db.pool.query("UPDATE seats SET account_id = $2 WHERE game_id = $1 AND index = 0", [
        gameId,
        (accounts[0] as Account).id,
      ]),
      { constraint: "seats_no_kicked_account" },
    );
  });

  /** Guards what the other seats are told: the frozen seat's number and reason, and no account id, name or token. */
  it("tells the other seats only the seat and the reason", async () => {
    await kick(0);
    for (const seat of [1, 2]) {
      const seen = await view(seat);
      assert.equal(seen.status, 200);
      assert.deepEqual((JSON.parse(seen.body) as { frozenSeats: unknown }).frozenSeats, [{ seat: 0, reason: "vote" }]);
      for (const account of accounts) {
        for (const secret of [account.id, account.name, account.token, randomUUID()]) {
          assert.equal(seen.body.includes(secret), false, secret);
        }
      }
    }
  });
});
