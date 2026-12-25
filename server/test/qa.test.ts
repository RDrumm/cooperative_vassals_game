/** Covers the QA API and CLI against a real Postgres: routes absent unless enabled with a long token, token checks, rate limiting, sandbox-only enforcement, each command, and that every QA mutation is logged with actor qa. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { qaRoutesEnabled, tokensMatch } from "../src/qa-routes.ts";
import { HELP, parseDuration, runCli } from "../src/qa-cli.ts";
import type { FetchLike } from "../src/qa-cli.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { bearerHandlers } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { AppError } from "../src/errors.ts";
import { loadView } from "../src/world/view.ts";
import { createSandboxGame, qaHandlers, qaSetRefresh } from "../src/world/qa.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, LogCapture, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
/** A bearer hop along an undamaged road into open ground. */
const HOP_MS = 300_000;
/** Six road hops, one of them into rough ground. */
const A_TO_B_MS = 7 * HOP_MS;
const IDEMPOTENCY_KEY = "11111111-1111-4111-8111-111111111111";

interface LogRow {
  kind: string;
  actor: string;
  due_at: string;
  payload: unknown;
  outcome: unknown;
}

describe("QA API", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let logs: LogCapture;
  let app: FastifyInstance | undefined;
  let accountIds: string[];

  async function start(overrides: Partial<Config> = {}): Promise<FastifyInstance> {
    const built = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, ...overrides }),
      pool: db.pool,
      logStream: logs,
      wall,
    });
    app = built;
    return built;
  }

  function world(): WorldDeps {
    return { pool: db.pool, wall, handlers: { ...bearerHandlers, ...qaHandlers } };
  }

  async function qa(
    method: "GET" | "POST",
    url: string,
    payload?: object,
    token: string | null = TOKEN,
  ): Promise<LightMyRequestResponse> {
    const server = app ?? (await start());
    const headers: Record<string, string> = {};
    if (token !== null) {
      headers["x-qa-token"] = token;
    }
    return server.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  }

  /** A sandbox game on the fixture map, whose distances the command tests rely on; the route makes generated maps. */
  async function makeGame(): Promise<string> {
    return (await createSandboxGame(world(), accountIds, 3, 7, FIXTURE_MAP)).id;
  }

  async function qaLog(gameId: string): Promise<LogRow[]> {
    const result = await db.pool.query<LogRow>(
      "SELECT kind, actor, due_at, payload, outcome FROM event_log WHERE game_id = $1 ORDER BY due_at, sequence",
      [gameId],
    );
    return result.rows;
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    logs = new LogCapture();
    app = undefined;
    accountIds = [];
    for (const name of ["Ann", "Bo", "Cy"]) {
      const created = await createAccount(db.pool, name, 100);
      assert.ok(created !== null);
      accountIds.push(created.accountId);
    }
  });
  afterEach(async () => {
    await app?.close();
    await db.close();
  });

  /** Guards that with QA disabled, or enabled with a token under 16 characters, no /qa route exists (404 even with the right token). */
  it("does not register the routes unless enabled with a long enough token", async () => {
    for (const overrides of [
      { qaEnabled: false, qaToken: TOKEN },
      { qaEnabled: true, qaToken: "123456789012345" },
      { qaEnabled: true, qaToken: null },
    ]) {
      const server = await start(overrides);
      const response = await server.inject({ method: "GET", url: "/qa/games", headers: { "x-qa-token": overrides.qaToken ?? "" } });
      assert.equal(response.statusCode, 404);
      assert.equal((response.json<{ error: { code: string } }>()).error.code, "not_found");
      await server.close();
      app = undefined;
    }
  });

  /** Guards the token-length boundary of `qaRoutesEnabled` and of app registration: a token of exactly 16 characters enables the routes (they answer 200 to that token) and one of 15 does not (404). Fails if the check becomes `> 16` or `>= 15`. (The `parseConfig` copy of the rule is pinned at 15/16 in config.test.ts.) */
  it("enables the routes at exactly 16 characters and not at 15", async () => {
    const sixteen = "0123456789abcdef";
    const fifteen = sixteen.slice(0, 15);
    assert.equal(qaRoutesEnabled(testConfig({ qaEnabled: true, qaToken: sixteen })), true);
    assert.equal(qaRoutesEnabled(testConfig({ qaEnabled: true, qaToken: fifteen })), false);
    const on = await start({ qaToken: sixteen });
    const enabled = await on.inject({ method: "GET", url: "/qa/games", headers: { "x-qa-token": sixteen } });
    assert.equal(enabled.statusCode, 200);
    await on.close();
    app = undefined;
    const off = await start({ qaToken: fifteen });
    const refused = await off.inject({ method: "GET", url: "/qa/games", headers: { "x-qa-token": fifteen } });
    assert.equal(refused.statusCode, 404);
  });

  /** Guards the token compare: 3000 distinct wrong tokens of the right length are all rejected (`tokensMatch` returns false; no route is involved), so a truncated or one-byte compare (which lets about 1 in 256 through) fails; the right token still passes. */
  it("refuses every wrong token of the right length", () => {
    for (let i = 0; i < 3000; i += 1) {
      const wrong = `wrong-${String(i)}-`.padEnd(TOKEN.length, "x");
      assert.equal(wrong.length, TOKEN.length);
      assert.equal(tokensMatch(TOKEN, wrong), false, wrong);
    }
    assert.equal(tokensMatch(TOKEN, TOKEN), true);
  });

  /** Guards that the same account id in a different letter case on `POST /qa/games` is the duplicate it is: 400, and no game is created. Fails if the ids are not lower-cased before the duplicate check (the error must be the duplicate rule, not a later unknown_account). */
  it("rejects a duplicate account id that differs only in case", async () => {
    const id = accountIds[0] ?? "";
    const response = await qa("POST", "/qa/games", { accountIds: [id, id.toUpperCase()] });
    assert.equal(response.statusCode, 400);
    const error = response.json<{ error: { code: string; message: string } }>().error;
    // Without the lower-casing the pair slips past the duplicate check and fails later as "unknown_account".
    assert.equal(error.code, "bad_request");
    assert.match(error.message, /only one seat/);
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 0);
  });

  /** Guards that a missing token and a wrong token (including one of a different length) are indistinguishable. */
  it("answers a missing and a wrong token identically", async () => {
    const missing = await qa("GET", "/qa/games", undefined, null);
    const wrong = await qa("GET", "/qa/games", undefined, "x".repeat(TOKEN.length));
    const shorter = await qa("GET", "/qa/games", undefined, "x");
    assert.equal(missing.statusCode, 401);
    for (const other of [wrong, shorter]) {
      assert.equal(other.statusCode, missing.statusCode);
      assert.equal(other.body, missing.body);
      assert.deepEqual(other.headers["cache-control"], missing.headers["cache-control"]);
    }
    const created = await qa("POST", "/qa/games", { accountIds }, "nope");
    assert.equal(created.statusCode, 401);
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 0);
  });

  /** Guards that the token is never logged or echoed, whether the call succeeds or fails. */
  it("never logs or echoes the token", async () => {
    const ok = await qa("GET", "/qa/games");
    const bad = await qa("GET", "/qa/games", undefined, `${TOKEN}-wrong`);
    assert.ok(!ok.body.includes(TOKEN));
    assert.ok(!bad.body.includes(TOKEN));
    assert.ok(!JSON.stringify(ok.headers).includes(TOKEN));
    assert.ok(logs.text.length > 0);
    assert.ok(!logs.text.includes(TOKEN));
    assert.ok(!logs.text.includes("wrong"));
  });

  /** Guards the logger's redaction list: even a log call that carries request headers hides the QA token. */
  it("redacts the QA token header if a log call ever includes headers", async () => {
    const server = await start();
    server.log.info({ req: { headers: { "x-qa-token": TOKEN } }, headers: { "x-qa-token": TOKEN } }, "probe");
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(logs.text.includes("probe"));
    assert.ok(!logs.text.includes(TOKEN));
  });

  /** Guards that the QA routes are rate limited per client IP, and that wrong-token guesses count. */
  it("rate limits the QA routes", async () => {
    await start({ rateLimitEnabled: true, qaRateLimit: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await qa("GET", "/qa/games", undefined, "wrong-token-value")).statusCode);
    }
    assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
  });

  /** Guards that the QA limiter works even when the general rate limiter is switched off. */
  it("rate limits the QA routes when RATE_LIMIT_ENABLED is false", async () => {
    await start({ rateLimitEnabled: false, qaRateLimit: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await qa("GET", "/qa/games")).statusCode);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
    const limited = await qa("GET", "/qa/games", undefined, "wrong-token-value");
    assert.equal(limited.statusCode, 429);
    assert.ok(!limited.body.includes(TOKEN));
  });

  /** Guards that creating a sandbox game makes four seats by default, seats the accounts in order, is logged as a qa event, and rejects bad input. */
  it("creates a sandbox game with four seats", async () => {
    const response = await qa("POST", "/qa/games", { accountIds, seed: 42 });
    assert.equal(response.statusCode, 201);
    const game = response.json<{ id: string; sandbox: boolean; seats: { index: number; accountId: string }[] }>();
    assert.equal(game.sandbox, true);
    assert.deepEqual(game.seats, [...accountIds, null].map((accountId, index) => ({ index, accountId })));
    const row = await db.pool.query<{ sandbox: boolean; seed: string }>("SELECT sandbox, seed FROM games WHERE id = $1", [game.id]);
    assert.deepEqual(row.rows[0], { sandbox: true, seed: "42" });
    const log = await qaLog(game.id);
    assert.equal(log.length, 1);
    assert.equal(log[0]?.kind, "qa_create_game");
    assert.equal(log[0].actor, "qa");

    const [first, second] = accountIds;
    const bad: object[] = [
      {},
      { accountIds: [] },
      { accountIds: [...accountIds, "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"] },
      { accountIds: [first, "x"] },
      { accountIds: first },
      { accountIds: [first, first, second] },
      { accountIds: [first, second, "not-a-uuid"] },
      { accountIds: [first, second, "22222222-2222-4222-8222-222222222222"] },
      { accountIds, seed: -1 },
    ];
    for (const payload of bad) {
      const rejected = await qa("POST", "/qa/games", payload);
      assert.equal(rejected.statusCode, 400, JSON.stringify(payload));
    }
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, 1);
  });

  /** Guards `seats` independent of players: 4 or 8 seats, unfilled seats keep their hold and are viewable, and bad seat/account counts are refused. */
  it("creates games with a chosen seat count and fewer players than seats", async () => {
    const [first = "", second = ""] = accountIds;
    const cases: { seats: number | undefined; players: string[]; expectSeats: number }[] = [
      { seats: 4, players: [first], expectSeats: 4 },
      { seats: 8, players: [first, second], expectSeats: 8 },
      { seats: undefined, players: [first, second], expectSeats: 4 },
    ];
    for (const { seats, players, expectSeats } of cases) {
      const label = JSON.stringify({ seats, players });
      const response = await qa("POST", "/qa/games", { accountIds: players, seats, seed: 3 });
      assert.equal(response.statusCode, 201, label);
      const game = response.json<{ id: string; seats: { index: number; accountId: string | null }[] }>();
      assert.deepEqual(
        game.seats,
        Array.from({ length: expectSeats }, (_, index) => ({ index, accountId: players[index] ?? null })),
        label,
      );
      const holds = await db.pool.query<{ hold_space: string }>("SELECT hold_space FROM seats WHERE game_id = $1", [game.id]);
      assert.equal(holds.rowCount, expectSeats);
      assert.equal(new Set(holds.rows.map((row) => row.hold_space)).size, expectSeats, label);
      assert.equal((await qaLog(game.id)).length, 1);
      for (let seat = 0; seat < expectSeats; seat++) {
        const view = await qa("GET", `/qa/games/${game.id}/view/${String(seat)}`);
        assert.equal(view.statusCode, 200, label);
        assert.equal(view.json<{ seat: number }>().seat, seat);
      }
      assert.equal((await qa("GET", `/qa/games/${game.id}/view/${String(expectSeats)}`)).statusCode, 404);
    }
    const before = (await db.pool.query("SELECT 1 FROM games")).rowCount;
    const bad: object[] = [
      { accountIds: [first], seats: 1 },
      { accountIds: [first], seats: 3 },
      { accountIds: [first], seats: 6 },
      { accountIds: [first], seats: 12 },
      { accountIds: [first], seats: 4.5 },
      { accountIds: [first], seats: "4" },
      { accountIds: [], seats: 4 },
      { accountIds: [first, first], seats: 4 },
    ];
    for (const payload of bad) {
      assert.equal((await qa("POST", "/qa/games", payload)).statusCode, 400, JSON.stringify(payload));
    }
    assert.equal((await db.pool.query("SELECT 1 FROM games")).rowCount, before);
  });

  /** Guards that every command refuses a real (non-sandbox) game without changing it, and that list leaves it out. */
  it("refuses games that are not sandbox games", async () => {
    const real = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: false });
    await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2, sandbox: true });
    const calls: [string, string, object?][] = [
      ["POST", `/qa/games/${real}/pause`],
      ["POST", `/qa/games/${real}/resume`],
      ["POST", `/qa/games/${real}/speed`, { speed: 2 }],
      ["POST", `/qa/games/${real}/refresh`, { seconds: 2 }],
      ["POST", `/qa/games/${real}/advance`, { durationMs: 1000 }],
      ["POST", `/qa/games/${real}/deliver`, { seat: 0, slot: 0 }],
      ["GET", `/qa/games/${real}/view/0`],
    ];
    for (const [method, url, payload] of calls) {
      const response = await qa(method as "GET" | "POST", url, payload ?? (method === "POST" ? {} : undefined));
      assert.equal(response.statusCode, 403, url);
      assert.equal((response.json<{ error: { code: string } }>()).error.code, "not_sandbox");
    }
    const after = await db.pool.query<{ revision: string; paused: boolean }>(
      "SELECT revision, clock_paused AS paused FROM games WHERE id = $1",
      [real],
    );
    assert.deepEqual(after.rows[0], { revision: "0", paused: false });
    assert.equal((await qaLog(real)).length, 0);
    const listed = (await qa("GET", "/qa/games")).json<{ games: { id: string }[] }>();
    assert.equal(listed.games.length, 1);
    assert.ok(listed.games.every((game) => game.id !== real));
  });

  /** Guards that the sandbox flag cannot be changed after creation, in either direction. */
  it("does not let the sandbox flag change", async () => {
    const real = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: false });
    const sandbox = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true });
    await assert.rejects(db.pool.query("UPDATE games SET sandbox = true WHERE id = $1", [real]), /cannot be changed/);
    await assert.rejects(db.pool.query("UPDATE games SET sandbox = false WHERE id = $1", [sandbox]), /cannot be changed/);
  });

  /** Guards unknown and malformed game ids (404), bad bodies (400) and an unknown seat (404). */
  it("rejects unknown games and bad input", async () => {
    const id = await makeGame();
    assert.equal((await qa("POST", "/qa/games/not-a-uuid/pause", {})).statusCode, 404);
    assert.equal((await qa("POST", "/qa/games/33333333-3333-4333-8333-333333333333/pause", {})).statusCode, 404);
    for (const payload of [{}, { speed: 0 }, { speed: -1 }, { speed: "fast" }, { speed: 100_001 }, { speed: 1e9 }]) {
      assert.equal((await qa("POST", `/qa/games/${id}/speed`, payload)).statusCode, 400, JSON.stringify(payload));
    }
    assert.equal((await qa("POST", `/qa/games/${id}/speed`, { speed: 100_000 })).statusCode, 200, "the cap itself");
    for (const payload of [{}, { durationMs: 0 }, { durationMs: 1.5 }, { durationMs: 1e12 }, { durationMs: "5" }]) {
      assert.equal((await qa("POST", `/qa/games/${id}/advance`, payload)).statusCode, 400, JSON.stringify(payload));
    }
    assert.equal((await qa("GET", `/qa/games/${id}/view/9`)).statusCode, 404);
    assert.equal((await qa("GET", `/qa/games/${id}/view/x`)).statusCode, 400);
  });

  /** Guards the refresh route's validation: only numbers from 0.5 to 60 seconds, or null to clear, are accepted; everything else is a 400 and changes nothing. */
  it("accepts only a refresh interval from 0.5 to 60 seconds", async () => {
    const id = await makeGame();
    const bad: unknown[] = [{}, { seconds: 0.4 }, { seconds: 0 }, { seconds: -1 }, { seconds: 61 }, { seconds: 1e9 }, { seconds: "5" }, { seconds: true }, { seconds: [] }, { seconds: {} }];
    for (const payload of bad) {
      const response = await qa("POST", `/qa/games/${id}/refresh`, payload as object);
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
      assert.equal(response.json<{ error: { code: string } }>().error.code, "bad_request");
    }
    // JSON cannot carry NaN or Infinity, so a raw body with them is not a valid object at all.
    for (const raw of ['{"seconds":NaN}', '{"seconds":Infinity}', '[1]', "null"]) {
      const response = await app?.inject({
        method: "POST",
        url: `/qa/games/${id}/refresh`,
        headers: { "x-qa-token": TOKEN, "content-type": "application/json" },
        payload: raw,
      });
      assert.equal(response?.statusCode, 400, raw);
    }
    const stored = await db.pool.query<{ refresh_interval_ms: number | null }>("SELECT refresh_interval_ms FROM games WHERE id = $1", [id]);
    assert.equal(stored.rows[0]?.refresh_interval_ms, null);
    assert.equal((await qa("POST", `/qa/games/${id}/refresh`, { seconds: 0.5 })).statusCode, 200);
    assert.equal((await qa("POST", `/qa/games/${id}/refresh`, { seconds: 60 })).statusCode, 200);
  });

  /** Guards the refresh override end to end: it needs the token and a sandbox game, shows in the seat view, bumps the revision, is logged with actor qa, and null clears it. */
  it("sets and clears the refresh interval, shown in the view and logged", async () => {
    const id = await makeGame();
    assert.equal((await qa("POST", `/qa/games/${id}/refresh`, { seconds: 2 }, null)).statusCode, 401);
    assert.equal((await qa("POST", "/qa/games/not-a-uuid/refresh", { seconds: 2 })).statusCode, 404);
    assert.equal((await qa("POST", "/qa/games/33333333-3333-4333-8333-333333333333/refresh", { seconds: 2 })).statusCode, 404);
    const before = (await qa("GET", `/qa/games/${id}/view/0`)).json<{ revision: number; refreshIntervalMs: number | null }>();
    assert.equal(before.refreshIntervalMs, null);
    const set = (await qa("POST", `/qa/games/${id}/refresh`, { seconds: 1.25 })).json<{ refreshIntervalMs: number; revision: number }>();
    assert.equal(set.refreshIntervalMs, 1250);
    assert.equal(set.revision, before.revision + 1);
    const after = (await qa("GET", `/qa/games/${id}/view/1`)).json<{ revision: number; refreshIntervalMs: number | null }>();
    assert.deepEqual([after.revision, after.refreshIntervalMs], [set.revision, 1250]);
    const cleared = (await qa("POST", `/qa/games/${id}/refresh`, { seconds: null })).json<{ refreshIntervalMs: number | null }>();
    assert.equal(cleared.refreshIntervalMs, null);
    assert.equal((await qa("GET", `/qa/games/${id}/view/0`)).json<{ refreshIntervalMs: number | null }>().refreshIntervalMs, null);
    const rows = (await qaLog(id)).filter((row) => row.kind === "qa_set_refresh");
    assert.deepEqual(rows.map((row) => [row.actor, row.payload]), [
      ["qa", { refreshIntervalMs: 1250 }],
      ["qa", { refreshIntervalMs: null }],
    ]);
  });

  /** Guards the finished-game race: if the game finishes after the sandbox check but before the lock, qaSetRefresh throws 409 game_finished, saves nothing and logs nothing. */
  it("refuses to save a refresh interval on a game that finished mid-call", async () => {
    const id = await makeGame();
    const racing = new Proxy(db.pool, {
      get(target, property): unknown {
        if (property === "query") {
          return async (...args: Parameters<typeof target.query>): Promise<unknown> => {
            const answer = await (target.query as (...a: unknown[]) => Promise<unknown>)(...args);
            await target.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
            return answer;
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    await assert.rejects(
      qaSetRefresh({ ...world(), pool: racing }, id, 2),
      (error: unknown) => error instanceof AppError && error.statusCode === 409 && error.code === "game_finished",
    );
    const stored = await db.pool.query<{ refresh_interval_ms: number | null }>("SELECT refresh_interval_ms FROM games WHERE id = $1", [id]);
    assert.equal(stored.rows[0]?.refresh_interval_ms, null);
    assert.equal((await qaLog(id)).filter((row) => row.kind === "qa_set_refresh").length, 0);
  });

  /** Guards the refresh route on a game that is already over: 409 game_finished. */
  it("answers 409 game_finished for refresh on a finished game", async () => {
    const id = await makeGame();
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
    const response = await qa("POST", `/qa/games/${id}/refresh`, { seconds: 2 });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json<{ error: { code: string } }>().error.code, "game_finished");
  });

  /** Guards the database tie: a non-sandbox game row cannot carry a refresh interval, and the range check holds. */
  it("rejects a refresh interval on a non-sandbox game or out of range, in SQL", async () => {
    const real = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: false });
    const sandbox = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2, sandbox: true });
    await assert.rejects(db.pool.query("UPDATE games SET refresh_interval_ms = 1000 WHERE id = $1", [real]), /games_refresh_interval_sandbox_only/);
    await assert.rejects(db.pool.query("UPDATE games SET refresh_interval_ms = 100 WHERE id = $1", [sandbox]), /check/);
    await db.pool.query("UPDATE games SET refresh_interval_ms = 1000 WHERE id = $1", [sandbox]);
  });

  /** Guards pause, resume and set-speed: the clock changes through the settle path and each is logged with actor qa. */
  it("pauses, resumes and changes speed, logging each", async () => {
    const id = await makeGame();
    wall.advance(1000);
    const start = (await loadView(world(), id, 0, NO_PLAYER))?.revision ?? -1;
    const paused = (await qa("POST", `/qa/games/${id}/pause`, {})).json<{ gameNow: number }>();
    assert.equal(paused.gameNow, 1000);
    const afterPause = (await loadView(world(), id, 0, NO_PLAYER))?.revision;
    assert.equal(afterPause, start + 1, "a pause moves the revision, so a client polling with since sees it");
    wall.advance(5000);
    assert.equal(((await qa("POST", `/qa/games/${id}/speed`, { speed: 10 })).json<{ gameNow: number }>()).gameNow, 1000);
    const held = await loadView(world(), id, 0, NO_PLAYER);
    assert.ok(held !== null);
    assert.equal(held.revision, start + 2, "a speed change moves the revision too");
    assert.deepEqual([held.clockSpeed, held.clockPaused], [10, true]);
    await qa("POST", `/qa/games/${id}/resume`, {});
    wall.advance(1000);
    const view = (await qa("GET", `/qa/games/${id}/view/0`)).json<{ serverTime: number }>();
    assert.equal(view.serverTime, 11_000);
    const kinds = (await qaLog(id)).map((row) => `${row.kind}:${row.actor}`);
    assert.deepEqual(new Set(kinds), new Set(["qa_create_game:qa", "qa_pause:qa", "qa_set_speed:qa", "qa_resume:qa"]));
    const after = await loadView(world(), id, 0, NO_PLAYER);
    assert.deepEqual([after?.clockSpeed, after?.clockPaused], [10, false]);
    const speedRow = (await qaLog(id)).find((row) => row.kind === "qa_set_speed");
    assert.deepEqual(speedRow?.payload, { speed: 10 });
  });

  /** Guards advance: game time jumps, a bearer's arrivals settle in order, and the advance itself is logged with actor qa. */
  it("advances game time and settles what became due", async () => {
    const id = await makeGame();
    await sendMessage(world(), { gameId: id, fromSeat: 0, toSeat: 1, body: "hello", accountId: NO_PLAYER, idempotencyKey: IDEMPOTENCY_KEY });
    const result = (await qa("POST", `/qa/games/${id}/advance`, { durationMs: A_TO_B_MS })).json<{
      gameNow: number;
      processedEvents: number;
    }>();
    assert.equal(result.gameNow, A_TO_B_MS);
    assert.equal(result.processedEvents, 6);
    const delivered = await db.pool.query<{ delivered_at: string }>("SELECT delivered_at FROM messages WHERE game_id = $1", [id]);
    assert.equal(Number(delivered.rows[0]?.delivered_at), A_TO_B_MS);
    const log = await qaLog(id);
    const advance = log.find((row) => row.kind === "qa_advance");
    assert.equal(advance?.actor, "qa");
    assert.deepEqual(advance.payload, { durationMs: A_TO_B_MS });
    assert.equal(Number(advance.due_at), 0);
    assert.equal(log.filter((row) => row.actor === "system").length, 6);
  });

  /** Guards view-as: each seat gets its own view, an undelivered message is hidden from the recipient, and it appears once delivered. */
  it("shows any seat's view with the normal fog rules", async () => {
    const id = await makeGame();
    await sendMessage(world(), { gameId: id, fromSeat: 0, toSeat: 1, body: "secret plan", accountId: NO_PLAYER, idempotencyKey: IDEMPOTENCY_KEY });
    const sender = (await qa("GET", `/qa/games/${id}/view/0`)).json<{ seat: number; messages: unknown[] }>();
    const recipient = (await qa("GET", `/qa/games/${id}/view/1`)).json<{ seat: number; messages: unknown[] }>();
    assert.equal(sender.seat, 0);
    assert.equal(sender.messages.length, 1);
    assert.equal(recipient.seat, 1);
    assert.equal(recipient.messages.length, 0);
    await qa("POST", `/qa/games/${id}/advance`, { durationMs: A_TO_B_MS });
    const later = (await qa("GET", `/qa/games/${id}/view/1`)).json<{ messages: { body: string }[] }>();
    assert.deepEqual(later.messages.map((message) => message.body), ["secret plan"]);
  });

  /** Guards deliver-now: the message arrives at once, the stale arrival event is gone, the bearer heads home, and the event is logged with actor qa. */
  it("delivers a bearer's message now", async () => {
    const id = await makeGame();
    await sendMessage(world(), { gameId: id, fromSeat: 0, toSeat: 1, body: "now please", accountId: NO_PLAYER, idempotencyKey: IDEMPOTENCY_KEY });
    wall.advance(1000);
    const result = (await qa("POST", `/qa/games/${id}/deliver`, { seat: 0, slot: 0 })).json<{ gameNow: number }>();
    assert.equal(result.gameNow, 1000);
    const message = await db.pool.query<{ delivered_at: string }>("SELECT delivered_at FROM messages WHERE game_id = $1", [id]);
    assert.equal(Number(message.rows[0]?.delivered_at), 1000);
    const bearer = await db.pool.query<{ state: string; arrives_at: string }>(
      "SELECT state, arrives_at FROM bearers WHERE game_id = $1 AND seat = 0 AND slot = 0",
      [id],
    );
    assert.equal(bearer.rows[0]?.state, "returning");
    assert.equal(Number(bearer.rows[0].arrives_at), 1000 + HOP_MS);
    const pending = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind NOT IN ('seat_inactivity', 'daily_heal')", [id]);
    assert.equal(pending.rowCount, 1);
    const recipient = (await qa("GET", `/qa/games/${id}/view/1`)).json<{ messages: { body: string }[] }>();
    assert.deepEqual(recipient.messages.map((m) => m.body), ["now please"]);
    const entry = (await qaLog(id)).find((row) => row.kind === "qa_deliver_now");
    assert.equal(entry?.actor, "qa");
    assert.equal((entry.outcome as { result: string }).result, "delivered");
    await qa("POST", `/qa/games/${id}/advance`, { durationMs: 10 * HOP_MS });
    const home = await db.pool.query<{ state: string }>("SELECT state FROM bearers WHERE game_id = $1 AND seat = 0 AND slot = 0", [id]);
    assert.equal(home.rows[0]?.state, "at_hold");
  });

  /** Guards that delivering for a bearer that carries nothing, or does not exist, fails and changes nothing. */
  it("refuses to deliver for an idle or unknown bearer", async () => {
    const id = await makeGame();
    const idle = await qa("POST", `/qa/games/${id}/deliver`, { seat: 0, slot: 0 });
    assert.equal(idle.statusCode, 409);
    assert.equal((idle.json<{ error: { code: string } }>()).error.code, "nothing_to_deliver");
    const unknown = await qa("POST", `/qa/games/${id}/deliver`, { seat: 0, slot: 99 });
    assert.equal(unknown.statusCode, 404);
    assert.equal((await qaLog(id)).length, 1);
    const revision = await db.pool.query<{ revision: string }>("SELECT revision FROM games WHERE id = $1", [id]);
    assert.equal(revision.rows[0]?.revision, "1");
  });

  /** Guards that deliver-now on a bearer that is already returning home (its message delivered at the end of its route, not at its hold) answers 409 nothing_to_deliver and leaves the message's `deliveredAt` untouched. Fails if a returning bearer can be delivered again. */
  it("refuses to deliver for a returning bearer and keeps deliveredAt", async () => {
    const id = await makeGame();
    await sendMessage(world(), { gameId: id, fromSeat: 0, toSeat: 1, body: "once", accountId: NO_PLAYER, idempotencyKey: IDEMPOTENCY_KEY });
    await qa("POST", `/qa/games/${id}/advance`, { durationMs: A_TO_B_MS + HOP_MS });
    const bearer = await db.pool.query<{ state: string }>("SELECT state FROM bearers WHERE game_id = $1 AND seat = 0 AND slot = 0", [id]);
    assert.equal(bearer.rows[0]?.state, "returning");
    const before = await db.pool.query<{ delivered_at: string }>("SELECT delivered_at FROM messages WHERE game_id = $1", [id]);
    assert.equal(Number(before.rows[0]?.delivered_at), A_TO_B_MS);
    const response = await qa("POST", `/qa/games/${id}/deliver`, { seat: 0, slot: 0 });
    assert.equal(response.statusCode, 409);
    assert.equal((response.json<{ error: { code: string } }>()).error.code, "nothing_to_deliver");
    const after = await db.pool.query<{ delivered_at: string }>("SELECT delivered_at FROM messages WHERE game_id = $1", [id]);
    assert.equal(after.rows[0]?.delivered_at, before.rows[0]?.delivered_at);
  });

  /** Guards list: sandbox games appear with their seats. */
  it("lists sandbox games", async () => {
    const id = await makeGame();
    const body = (await qa("GET", "/qa/games")).json<{ games: { id: string; seats: unknown[] }[] }>();
    assert.deepEqual(body.games.map((game) => game.id), [id]);
    assert.equal(body.games[0]?.seats.length, 3);
  });

  /** Guards the CLI against the real app: help lists every command, and each command prints the API's JSON. */
  it("drives the API from the command-line tool", async () => {
    const server = await start();
    const fetchViaInject: FetchLike = async (url, init) => {
      const path = url.replace("http://qa.test", "");
      const response = await server.inject({
        method: init.method as "GET" | "POST",
        url: path,
        headers: init.headers,
        ...(init.body === undefined ? {} : { payload: init.body }),
      });
      return { status: response.statusCode, text: () => Promise.resolve(response.body) };
    };
    const run = async (
      args: string[],
      env: Record<string, string> = { QA_URL: "http://qa.test/", QA_TOKEN: TOKEN },
    ): Promise<{ code: number; out: string; err: string }> => {
      let out = "";
      let err = "";
      const code = await runCli(args, { env, fetch: fetchViaInject, out: (t) => { out += t; }, err: (t) => { err += t; } });
      return { code, out, err };
    };

    const help = await run(["--help"], {});
    assert.equal(help.code, 0);
    for (const command of ["list", "create", "pause", "resume", "speed", "refresh", "advance", "view", "deliver"]) {
      assert.ok(help.out.includes(`  ${command} `) || help.out.includes(`  ${command}\n`), command);
    }
    assert.equal(help.out, HELP);

    const created = await run(["create", ...accountIds, "--seed", "5"]);
    assert.equal(created.code, 0);
    const game = JSON.parse(created.out) as { id: string; sandbox: boolean };
    assert.equal(game.sandbox, true);
    const small = await run(["create", accountIds[0] ?? "", "--seed", "5"]);
    assert.equal(small.code, 0);
    assert.equal((JSON.parse(small.out) as { seats: unknown[] }).seats.length, 4);
    const two = await run(["create", accountIds[0] ?? "", "--seats", "8"]);
    assert.equal(two.code, 0);
    assert.deepEqual((JSON.parse(two.out) as { seats: { accountId: string | null }[] }).seats.map((s) => s.accountId), [accountIds[0], ...Array<null>(7).fill(null)]);
    assert.equal((await run(["create", accountIds[0] ?? "", "--seats"])).code, 2);
    assert.equal((await run(["create", accountIds[0] ?? "", "--bogus"])).code, 2);
    assert.equal((await run(["create", accountIds[0] ?? "", "--seats", "1", "--seats", "2"])).code, 2);
    assert.equal((await run(["create", accountIds[0] ?? "", accountIds[1] ?? "", "--seats", "1"])).code, 1);
    assert.equal((await run(["create"])).code, 2);
    assert.equal((await run(["create", ...Array<string>(13).fill(accountIds[0] ?? "")])).code, 2);
    assert.equal((JSON.parse((await run(["list"])).out) as { games: unknown[] }).games.length, 3);
    assert.equal((JSON.parse((await run(["pause", game.id])).out) as { gameNow: number }).gameNow, 0);
    assert.equal((JSON.parse((await run(["speed", game.id, "2"])).out) as { gameId: string }).gameId, game.id);
    const refreshed = JSON.parse((await run(["refresh", game.id, "1.5"])).out) as { refreshIntervalMs: number | null };
    assert.equal(refreshed.refreshIntervalMs, 1500);
    assert.equal((JSON.parse((await run(["view", game.id, "0"])).out) as { refreshIntervalMs: number | null }).refreshIntervalMs, 1500);
    const cleared = JSON.parse((await run(["refresh", game.id, "default"])).out) as { refreshIntervalMs: number | null };
    assert.equal(cleared.refreshIntervalMs, null);
    for (const bad of ["abc", "-1", "NaN", "1e9", "", "0x10"]) {
      assert.equal((await run(["refresh", game.id, bad])).code, 2, bad);
    }
    assert.equal((await run(["refresh", game.id, "61"])).code, 1);
    assert.equal((await run(["refresh", game.id])).code, 2);
    await run(["resume", game.id]);
    assert.equal((JSON.parse((await run(["advance", game.id, "90s"])).out) as { gameNow: number }).gameNow >= 90_000, true);
    assert.equal((JSON.parse((await run(["view", game.id, "2"])).out) as { seat: number }).seat, 2);
    await sendMessage(world(), { gameId: game.id, fromSeat: 0, toSeat: 2, body: "hi", accountId: NO_PLAYER, idempotencyKey: IDEMPOTENCY_KEY });
    assert.equal((JSON.parse((await run(["deliver", game.id, "0", "0"])).out) as { gameId: string }).gameId, game.id);

    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [game.id]);
    const finished = await run(["refresh", game.id, "2"]);
    assert.equal(finished.code, 1);
    assert.equal((JSON.parse(finished.err) as { error: { code: string } }).error.code, "game_finished");

    const failed = await run(["pause", "not-a-uuid"]);
    assert.equal(failed.code, 1);
    assert.equal((JSON.parse(failed.err) as { error: { code: string } }).error.code, "game_not_found");
    const badToken = await run(["list"], { QA_URL: "http://qa.test", QA_TOKEN: "wrong-".repeat(4) });
    assert.equal(badToken.code, 1);
    assert.ok(!badToken.err.includes("wrong-wrong"));
    assert.equal((await run(["list"], {})).code, 2);
    assert.equal((await run(["bogus"])).code, 2);
    assert.equal((await run(["advance", game.id, "soon"])).code, 2);
  });
});

describe("QA CLI redirects", () => {
  const env = { QA_URL: "http://qa.test", QA_TOKEN: TOKEN };

  async function run(fetchImpl: FetchLike): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const code = await runCli(["list"], {
      env,
      fetch: fetchImpl,
      out: (t) => {
        out += t;
      },
      err: (t) => {
        err += t;
      },
    });
    return { code, out, err };
  }

  /** Guards that the CLI asks fetch to refuse redirects, so the token header cannot follow one to another origin. */
  it("sends every request with redirect: error", async () => {
    let seen: string | undefined;
    await run((_url, init) => {
      seen = init.redirect;
      return Promise.resolve({ status: 200, text: () => Promise.resolve("{}") });
    });
    assert.equal(seen, "error");
  });

  /** Guards that a redirect answer, or fetch refusing one, fails with a clear message and never prints the token. */
  it("fails clearly on a redirect", async () => {
    const answered = await run(() => Promise.resolve({ status: 302, text: () => Promise.resolve("") }));
    assert.equal(answered.code, 1);
    assert.equal((JSON.parse(answered.err) as { error: { code: string } }).error.code, "redirect_refused");
    const refused = await run(() => Promise.reject(new TypeError("fetch failed", { cause: new Error("unexpected redirect") })));
    assert.equal(refused.code, 1);
    assert.equal((JSON.parse(refused.err) as { error: { code: string } }).error.code, "redirect_refused");
    assert.ok(!answered.err.includes(TOKEN) && !refused.err.includes(TOKEN));
  });
});

describe("QA CLI helpers", () => {
  /** Guards duration parsing: bare milliseconds and the s, m, h, d suffixes; anything else is a usage error. */
  it("parses durations", () => {
    assert.equal(parseDuration("1500"), 1500);
    assert.equal(parseDuration("90s"), 90_000);
    assert.equal(parseDuration("10m"), 600_000);
    assert.equal(parseDuration("2h"), 7_200_000);
    assert.equal(parseDuration("1d"), 86_400_000);
    assert.throws(() => parseDuration("-5"));
    assert.throws(() => parseDuration("1.5h"));
  });
});
