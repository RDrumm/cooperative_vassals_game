/**
 * Regression tests for the refusals on the three game routes (view, messages, orders) that must survive the
 * inactivity kick (#299): bad credentials, non-members, other games' and other seats' things, unknown and malformed
 * ids, a seat with no account, and a finished game. They are written to pass both before and after that change.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const NOT_FOUND = { error: { code: "game_not_found", message: "That game does not exist." } };

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

describe("refusals on the game routes", () => {
  let db: TestDatabase;
  let world: WorldDeps;
  let app: FastifyInstance;
  let gameId: string;
  let otherGameId: string;
  /** Holds seat 0 of the game. */
  let alice: string;
  /** Holds seat 1 of the game. */
  let bob: string;
  /** Holds seat 0 of the other game only. */
  let mallory: string;

  async function account(name: string, game: string, seat: number): Promise<string> {
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
    const registered = response.json<{ account_id: string; token: string }>();
    await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
      game, seat, registered.account_id,
    ]);
    return registered.token;
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    otherGameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    alice = await account("Alice", gameId, 0);
    bob = await account("Bob", gameId, 1);
    mallory = await account("Mallory", otherGameId, 0);
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function call(route: "view" | "messages" | "orders", id: string, token: string | null, payload?: Record<string, unknown>): Promise<Reply> {
    const response = await app.inject({
      method: route === "view" ? "GET" : "POST",
      url: `/games/${id}/${route}`,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      ...(route === "view" ? {} : { payload: payload ?? {} }),
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  }

  const message = (): Record<string, unknown> => ({ toSeat: 1, body: "hello", idempotencyKey: randomUUID() });
  const order = (unitId: string): Record<string, unknown> => ({ unitId, destination: "hub", idempotencyKey: randomUUID() });
  const routes = ["view", "messages", "orders"] as const;

  async function assertAllNotFound(id: string, token: string, label: string): Promise<void> {
    for (const route of routes) {
      const reply = await call(route, id, token, route === "messages" ? message() : order(randomUUID()));
      assert.equal(reply.status, 404, `${label}: ${route}`);
      assert.deepEqual(reply.body, NOT_FOUND, `${label}: ${route}`);
    }
  }

  /** Guards authentication: no token and an unknown token are both 401 on all three routes. */
  it("refuses a missing or unknown token", async () => {
    for (const route of routes) {
      for (const token of [null, "A".repeat(43)]) {
        assert.equal((await call(route, gameId, token)).status, 401, route);
      }
    }
  });

  /** Guards membership: a member of another game, an unknown game id and a malformed one all get the same 404. */
  it("refuses another game's member, unknown ids and malformed ids with one 404", async () => {
    await assertAllNotFound(gameId, mallory, "another game's member");
    await assertAllNotFound(randomUUID(), alice, "unknown game");
    await assertAllNotFound("not-a-uuid", alice, "malformed id");
    await assertAllNotFound(otherGameId, alice, "a game the caller is not in");
  });

  /** Guards that a seat with no account gives its former holder nothing. A kick relies on exactly this. */
  it("refuses an account whose seat was cleared", async () => {
    assert.equal((await call("view", gameId, alice)).status, 200);
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1 AND index = 0", [gameId]);
    await assertAllNotFound(gameId, alice, "cleared seat");
  });

  /** Guards ownership: an order for another seat's unit is answered like an unknown game and creates nothing. */
  it("refuses an order for another seat's unit", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
    const reply = await call("orders", gameId, bob, order(unitId));
    assert.equal(reply.status, 404);
    assert.deepEqual(reply.body, NOT_FOUND);
    assert.equal((await db.pool.query("SELECT 1 FROM orders")).rowCount, 0);
  });

  /** Guards finished games: a member can still read the view but can neither send nor order. */
  it("refuses new messages and orders in a finished game", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    assert.equal((await call("view", gameId, alice)).status, 200);
    for (const [route, payload] of [["messages", message()], ["orders", order(unitId)]] as const) {
      const reply = await call(route, gameId, alice, payload);
      assert.equal(reply.status, 409, route);
      assert.equal((reply.body["error"] as { code: string }).code, "game_finished", route);
    }
  });
});
