/**
 * Regression tests for what the QA create route, and the QA routes that take a space, refused before games got
 * generated maps (#334). They use only HTTP routes and pick inputs both the fixed map and a generated map refuse, so
 * they pass on the code before #334 too.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const TOKEN = "qa-token-0123456789-abcdef";

describe("QA create refusals kept from before #334", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let accountIds: string[];

  async function start(overrides: Partial<Config> = {}): Promise<void> {
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000, ...overrides }),
      pool: db.pool,
      wall: new FakeWallClock(),
    });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    await start();
    accountIds = [];
    for (const name of ["Alice", "Bob"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      accountIds.push(response.json<{ account_id: string }>().account_id);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const post = (url: string, payload: unknown, token: string | null = TOKEN): Promise<LightMyRequestResponse> =>
    app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json", ...(token === null ? {} : { "x-qa-token": token }) },
      payload: JSON.stringify(payload),
    });

  async function assertNoGame(): Promise<void> {
    for (const table of ["games", "seats", "events", "event_log", "units"]) {
      assert.equal((await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount, 0, table);
    }
  }

  /** Guards that the create route refuses a missing or wrong token with the same 401 and makes no game. */
  it("refuses to create without the QA token", async () => {
    const missing = await post("/qa/games", { accountIds }, null);
    const wrong = await post("/qa/games", { accountIds }, "x".repeat(TOKEN.length));
    assert.equal(missing.statusCode, 401);
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.body, missing.body);
    await assertNoGame();
  });

  /** Guards that the create route does not exist when QA is off or the token is too short. */
  it("has no create route without QA", async () => {
    for (const overrides of [{ qaEnabled: false }, { qaToken: null }, { qaToken: "short" }]) {
      await app.close();
      await start(overrides);
      assert.equal((await post("/qa/games", { accountIds })).statusCode, 404, JSON.stringify(overrides));
    }
    await assertNoGame();
  });

  /** Guards the QA rate limit on the create route, wrong tokens counted. */
  it("rate limits the create route", async () => {
    await app.close();
    await start({ qaRateLimit: 2 });
    await post("/qa/games", { accountIds }, "wrong-token-value");
    await post("/qa/games", { accountIds }, "wrong-token-value");
    assert.equal((await post("/qa/games", { accountIds })).statusCode, 429);
    await assertNoGame();
  });

  /** Guards the body checks of the create route: not an object, bad seats, bad account ids and bad seeds all answer 400 and leave no game. */
  it("refuses bad input and makes no game", async () => {
    const [first = "", second = ""] = accountIds;
    const many = Array.from({ length: 13 }, () => randomUUID());
    const bodies: unknown[] = [
      null,
      [],
      "text",
      5,
      {},
      { accountIds: [] },
      { accountIds: first },
      { accountIds: [first, "x"] },
      { accountIds: [1] },
      { accountIds: [first, first.toUpperCase()] },
      { accountIds: [first, randomUUID()] },
      { accountIds: many },
      { accountIds: [first], seats: 0 },
      { accountIds: [first], seats: -1 },
      { accountIds: [first], seats: 13 },
      { accountIds: [first], seats: 100 },
      { accountIds: [first], seats: 4.5 },
      { accountIds: [first], seats: "4" },
      { accountIds: [first], seats: null },
      { accountIds: [first, second], seed: -1 },
      { accountIds: [first], seed: 2 ** 32 },
      { accountIds: [first], seed: 1.5 },
      { accountIds: [first], seed: "1" },
      { accountIds: [first], seed: null },
    ];
    for (const body of bodies) {
      const response = await post("/qa/games", body);
      assert.equal(response.statusCode, 400, JSON.stringify(body));
    }
    await assertNoGame();
  });

  /** Guards that more accounts than seats are refused, every account real so no other check can be what refuses them. */
  it("refuses more accounts than seats", async () => {
    for (const name of ["Cy", "Dee", "Eve"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      accountIds.push(response.json<{ account_id: string }>().account_id);
    }
    for (const body of [{ accountIds }, { accountIds, seats: 4 }]) {
      const response = await post("/qa/games", body);
      assert.equal(response.statusCode, 400, JSON.stringify(body));
    }
    await assertNoGame();
  });

  /** Guards that a space that is not on the game's map is refused by spawn, enemy spawn, order and intel, and nothing changes. */
  it("refuses a space that is not on the map", async () => {
    const created = await post("/qa/games", { accountIds, seed: 1 });
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json<{ id: string }>().id;
    let unit = (await db.pool.query<{ id: string }>("SELECT id FROM units WHERE game_id = $1", [id])).rows[0]?.id;
    // A game without starting units gets one in a space its seat sees, so the order below has a unit.
    if (unit === undefined) {
      const view = await app.inject({ url: `/qa/games/${id}/view/0`, headers: { "x-qa-token": TOKEN } });
      const space = view.json<{ vision: string[] }>().vision[0];
      const spawned = await post(`/qa/games/${id}/units`, { kind: "scout", seat: 0, space });
      unit = spawned.json<{ unitId: string }>().unitId;
    }
    const count = async (): Promise<unknown> =>
      (
        await db.pool.query(
          `SELECT (SELECT count(*) FROM units) AS units, (SELECT count(*) FROM enemies) AS enemies,
             (SELECT count(*) FROM intel) AS intel, (SELECT count(*) FROM events) AS events`,
        )
      ).rows[0];
    const before = await count();
    for (const space of ["nowhere", "999,999", "0,0x", "", "__proto__", "constructor"]) {
      const calls: [string, unknown][] = [
        ["units", { kind: "scout", seat: 0, space }],
        ["units", { kind: "enemy", space }],
        ["intel", { seat: 0, space, percent: 50 }],
      ];
      for (const [route, body] of calls) {
        const response = await post(`/qa/games/${id}/${route}`, body);
        assert.equal(response.statusCode, 400, `${route} ${space} ${response.body}`);
        assert.equal(response.json<{ error: { code: string } }>().error.code, "unknown_space");
      }
    }
    assert.deepEqual(await count(), before);
    const order = await post(`/qa/games/${id}/units/${unit}/order`, { destination: "nowhere" });
    assert.equal(order.statusCode, 400, order.body);
    assert.equal(order.json<{ error: { code: string } }>().error.code, "unknown_space");
  });
});
