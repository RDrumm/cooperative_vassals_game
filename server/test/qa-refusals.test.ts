/**
 * Regression tests for what the QA API and the player routes refused or hid before the QA unit, order and fog tools
 * (#200): the token, the sandbox rule, finished and unknown games, QA being off, and what a player view and view-as
 * leave out. They use only the routes and server functions that existed before #200, so they pass on that code too.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { spawnEnemy } from "../src/world/enemies.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
const SECRET = "the-secret-body";

type Call = readonly ["GET" | "POST", string, object?];

/** Every route that names a game. */
const gameCalls = (id: string): Call[] => [
  ["POST", `/qa/games/${id}/pause`, {}],
  ["POST", `/qa/games/${id}/resume`, {}],
  ["POST", `/qa/games/${id}/speed`, { speed: 2 }],
  ["POST", `/qa/games/${id}/refresh`, { seconds: 2 }],
  ["POST", `/qa/games/${id}/advance`, { durationMs: 1000 }],
  ["POST", `/qa/games/${id}/deliver`, { seat: 0, slot: 0 }],
  ["GET", `/qa/games/${id}/view/0`],
  ["POST", `/qa/games/${id}/seats/0/supply`, { good: "gold", amount: 1 }],
];

describe("QA and player refusals kept from before #200", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  async function start(overrides: Partial<Config> = {}): Promise<void> {
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000, ...overrides }),
      pool: db.pool,
      wall,
    });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    await start();
    accountIds = [];
    tokens = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accountIds.push(registered.account_id);
      tokens.push(registered.token);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  function send(call: Call, headers: Record<string, string>): Promise<LightMyRequestResponse> {
    const [method, url, payload] = call;
    return app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  }

  const asQa = (call: Call): Promise<LightMyRequestResponse> => send(call, { "x-qa-token": TOKEN });

  function game(sandbox: boolean): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds });
  }

  /** Everything a refused call must leave alone. */
  async function state(gameId: string): Promise<unknown> {
    const tables: Record<string, unknown> = {};
    for (const table of ["stores", "units", "enemies", "intel", "orders", "bearers", "events", "event_log", "messages"]) {
      const rows = await db.pool.query(`SELECT * FROM ${table} WHERE game_id = $1 ORDER BY 1, 2, 3`, [gameId]);
      tables[table] = rows.rows;
    }
    tables["games"] = (await db.pool.query("SELECT * FROM games WHERE id = $1", [gameId])).rows;
    return tables;
  }

  async function assertRefused(call: Call, headers: Record<string, string>, status: number, code: string): Promise<void> {
    const response = await send(call, headers);
    assert.equal(response.statusCode, status, call[1]);
    assert.equal(response.json<{ error: { code: string } }>().error.code, code, call[1]);
  }

  /** Guards the token on every QA route: none, a wrong one and a signed-in player's session token (as a bearer header or as the QA token) all get the same 401, and nothing changes. */
  it("refuses every QA route without the QA token, a player's token included", async () => {
    const id = await game(true);
    const player = tokens[0] as string;
    const before = await state(id);
    const calls: Call[] = [...gameCalls(id), ["GET", "/qa/games"], ["POST", "/qa/games", { accountIds }]];
    for (const call of calls) {
      const missing = await send(call, {});
      assert.equal(missing.statusCode, 401, call[1]);
      for (const headers of [
        { "x-qa-token": "x".repeat(TOKEN.length) },
        { authorization: `Bearer ${player}` },
        { "x-qa-token": player },
        { authorization: `Bearer ${TOKEN}` },
      ] as Record<string, string>[]) {
        const refused = await send(call, headers);
        assert.equal(refused.statusCode, 401, call[1]);
        assert.equal(refused.body, missing.body, call[1]);
      }
    }
    assert.deepEqual(await state(id), before);
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 1);
  });

  /** Guards the sandbox rule on every route that names a game: a real game answers 403 not_sandbox and nothing in it changes. */
  it("refuses a real game on every QA game route", async () => {
    const id = await game(false);
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "A_hold" });
    wall.advance(1000);
    const before = await state(id);
    for (const call of gameCalls(id)) {
      await assertRefused(call, { "x-qa-token": TOKEN }, 403, "not_sandbox");
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards finished games: every QA game route on a finished sandbox game answers 409 game_finished and nothing changes. */
  it("refuses a finished sandbox game on every QA game route", async () => {
    const id = await game(true);
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
    const before = await state(id);
    for (const call of gameCalls(id)) {
      await assertRefused(call, { "x-qa-token": TOKEN }, 409, "game_finished");
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards unknown and malformed game ids: both get 404 game_not_found on every QA game route. */
  it("answers 404 for an unknown or malformed game on every QA game route", async () => {
    for (const id of [randomUUID(), "not-a-uuid"]) {
      for (const call of gameCalls(id)) {
        await assertRefused(call, { "x-qa-token": TOKEN }, 404, "game_not_found");
      }
    }
  });

  /** Guards that with QA off no route under /qa/games answers, whatever token is sent. */
  it("serves no QA route when QA is off", async () => {
    const id = await game(true);
    await app.close();
    await start({ qaEnabled: false });
    for (const call of [...gameCalls(id), ["GET", "/qa/games"] as Call]) {
      await assertRefused(call, { "x-qa-token": TOKEN }, 404, "not_found");
    }
  });

  /** A world with something of seat 1's and seat 2's for seat 0 not to see: units, a raider far away, scouting and a message in flight. */
  async function crowded(): Promise<{ id: string; hidden: string[] }> {
    const id = await game(true);
    const hidden = [
      await spawnUnit(world, { gameId: id, seat: 1, kind: "scout", space: "B_hold" }),
      await spawnUnit(world, { gameId: id, seat: 2, kind: "soldier", space: "C_hold" }),
      await spawnEnemy(world, { gameId: id, space: "b1" }),
      // Inside seat 0's vision, but seat 0 has no intel on it.
      await spawnEnemy(world, { gameId: id, space: "a1" }),
    ];
    await sendMessage(world, { gameId: id, fromSeat: 1, toSeat: 2, body: SECRET, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    return { id, hidden };
  }

  /** Guards that a player view and view-as of one seat show none of what that seat may not know: other seats' far units, enemies without vision and full intel, other seats' intel and messages. */
  it("keeps hidden things out of a player view and view-as", async () => {
    const { id, hidden } = await crowded();
    for (const response of [
      await send(["GET", `/games/${id}/view`], { authorization: `Bearer ${tokens[0] as string}` }),
      await asQa(["GET", `/qa/games/${id}/view/0`]),
    ]) {
      assert.equal(response.statusCode, 200);
      const view = response.json<SeatView>();
      assert.deepEqual([view.units.own, view.units.allies, view.units.enemies, view.intel, view.messages], [[], [], [], [], []]);
      assert.deepEqual(view.training.queue, []);
      assert.deepEqual(view.sendQueue.items, []);
      assert.deepEqual(Object.keys(view).sort(), ["buildings", "builds", "clockPaused", "clockSpeed", "fights", "frozenSeats", "intel", "inviteCode", "isHost", "kickVotes", "losses", "map", "messages", "refreshIntervalMs", "requestChoices", "revision", "seat", "sendQueue", "serverTime", "supply", "towns", "training", "units", "upkeep", "vision", "wagons"]);
      for (const secret of [...hidden, SECRET]) {
        assert.equal(response.body.includes(secret), false, secret);
      }
    }
  });

  /** Guards that nothing a player adds to the view request widens it: query switches, the QA token header or another seat number leave the body as it was. */
  it("gives a player the same view whatever they add to the request", async () => {
    const { id } = await crowded();
    const auth = { authorization: `Bearer ${tokens[0] as string}` };
    const plain = await send(["GET", `/games/${id}/view`], auth);
    assert.equal(plain.statusCode, 200);
    for (const query of ["?reveal=1", "?all=true&seat=1", "?reveal=true"]) {
      const response = await send(["GET", `/games/${id}/view${query}`], { ...auth, "x-qa-token": TOKEN });
      assert.equal(response.body, plain.body, query);
    }
    for (const url of [`/games/${id}/reveal`, `/games/${id}/view/1`]) {
      await assertRefused(["GET", url], { ...auth, "x-qa-token": TOKEN }, 404, "not_found");
    }
  });

  /** Guards that the QA token is no player credential: the player view refuses it, with or without being sent as a session token. */
  it("refuses the QA token on the player view", async () => {
    const { id } = await crowded();
    for (const headers of [{ "x-qa-token": TOKEN }, { authorization: `Bearer ${TOKEN}` }] as Record<string, string>[]) {
      await assertRefused(["GET", `/games/${id}/view`], headers, 401, "unauthorized");
    }
  });
});
