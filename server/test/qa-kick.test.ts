/** Covers the QA tools for kicks and frozen seats (#303): the forced kick, setting when a seat's account last opened the game, the frozen-seat list, what each refuses, how each is logged, and the CLI commands. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { HELP, runCli } from "../src/qa-cli.ts";
import type { FetchLike } from "../src/qa-cli.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { DAY_MS } from "../src/world/inactivity.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { SeatView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
const GRACE_MS = DEFAULT_RULESET.inactivity_kick_days * DAY_MS;

type Call = readonly ["GET" | "POST", string, object?];

/** The routes added by #303, with a valid body each. */
const kickCalls = (id: string): Call[] => [
  ["POST", `/qa/games/${id}/seats/0/kick`, {}],
  ["POST", `/qa/games/${id}/seats/0/last-opened`, { idleMs: 0 }],
  ["GET", `/qa/games/${id}/frozen-seats`],
];

interface FrozenList {
  gameId: string;
  frozenSeats: { seat: number; reason: string }[];
}

describe("QA tools for kicks and frozen seats", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  async function start(overrides: Partial<Config> = {}): Promise<void> {
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 10_000, ...overrides }),
      pool: db.pool,
      wall,
    });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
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

  const asQa = (...call: Call): Promise<LightMyRequestResponse> => send(call, { "x-qa-token": TOKEN });

  function game(sandbox = true, accounts: readonly string[] = accountIds): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds: accounts });
  }

  async function ok<T>(...call: Call): Promise<T> {
    const response = await asQa(...call);
    assert.equal(response.statusCode, 200, `${call[1]}: ${response.body}`);
    return response.json<T>();
  }

  const kick = (id: string, seat: number): Promise<unknown> => ok("POST", `/qa/games/${id}/seats/${String(seat)}/kick`, {});
  const opened = (id: string, seat: number, idleMs: number): Promise<unknown> =>
    ok("POST", `/qa/games/${id}/seats/${String(seat)}/last-opened`, { idleMs });
  const frozen = async (id: string): Promise<FrozenList["frozenSeats"]> =>
    (await ok<FrozenList>("GET", `/qa/games/${id}/frozen-seats`)).frozenSeats;
  const advance = (id: string, durationMs: number): Promise<unknown> =>
    ok("POST", `/qa/games/${id}/advance`, { durationMs });

  async function assertRefused(call: Call, headers: Record<string, string>, status: number, code: string): Promise<void> {
    const response = await send(call, headers);
    assert.equal(response.statusCode, status, `${call[1]} ${JSON.stringify(call[2])}: ${response.body}`);
    assert.equal(response.json<{ error: { code: string } }>().error.code, code, call[1]);
  }

  async function state(gameId: string): Promise<unknown> {
    const tables: Record<string, unknown> = {};
    for (const table of ["seats", "kicked_accounts", "events", "event_log", "bearers"]) {
      const rows = await db.pool.query(`SELECT * FROM ${table} WHERE game_id = $1 ORDER BY 1, 2, 3`, [gameId]);
      tables[table] = rows.rows;
    }
    tables["games"] = (await db.pool.query("SELECT * FROM games WHERE id = $1", [gameId])).rows;
    return tables;
  }

  async function seatRow(id: string, seat: number): Promise<{ account_id: string | null; frozen_reason: string | null; last_opened_at: string }> {
    const result = await db.pool.query<{ account_id: string | null; frozen_reason: string | null; last_opened_at: string }>(
      "SELECT account_id, frozen_reason, last_opened_at FROM seats WHERE game_id = $1 AND index = $2",
      [id, seat],
    );
    const row = result.rows[0];
    assert.ok(row !== undefined);
    return row;
  }

  /** The due times of the seat's pending inactivity checks. */
  async function checks(id: string, seat: number): Promise<number[]> {
    const result = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'seat_inactivity' AND payload->>'seat' = $2",
      [id, String(seat)],
    );
    return result.rows.map((row) => Number(row.due_at));
  }

  async function log(id: string, kind: string): Promise<{ actor: string; outcome: Record<string, unknown> }[]> {
    const result = await db.pool.query<{ actor: string; outcome: Record<string, unknown> }>(
      "SELECT actor, outcome FROM event_log WHERE game_id = $1 AND kind = $2 ORDER BY sequence",
      [id, kind],
    );
    return result.rows;
  }

  /** Guards the forced kick: the account is off the seat for good, the seat is frozen as "qa" for the others, its pending check is gone and the action is logged as qa. */
  it("kicks a seat and freezes it with the reason qa", async () => {
    const id = await game();
    await kick(id, 0);
    const row = await seatRow(id, 0);
    assert.deepEqual([row.account_id, row.frozen_reason], [null, "qa"]);
    assert.equal((await db.pool.query("SELECT 1 FROM kicked_accounts WHERE game_id = $1 AND account_id = $2", [id, accountIds[0]])).rowCount, 1);
    assert.deepEqual(await checks(id, 0), []);
    assert.deepEqual(await frozen(id), [{ seat: 0, reason: "qa" }]);
    const seen = await ok<SeatView>("GET", `/qa/games/${id}/view/1`);
    assert.deepEqual(seen.frozenSeats, [{ seat: 0, reason: "qa" }]);
    const gone = await send(["GET", `/games/${id}/view`], { authorization: `Bearer ${tokens[0] as string}` });
    assert.equal(gone.statusCode, 404);
    const [entry] = await log(id, "qa_kick_seat");
    assert.equal(entry?.actor, "qa");
    assert.deepEqual(entry.outcome, { seat: 0, accountId: accountIds[0] });
  });

  /** Guards the refusals about the seat: an empty or already kicked seat is 409 seat_empty and an unknown one 404, with nothing changed or logged. */
  it("refuses a kick or an opened time for a seat with no account or no such seat", async () => {
    const id = await game(true, accountIds.slice(0, 2));
    await kick(id, 0);
    const before = await state(id);
    for (const seat of [0, 2]) {
      await assertRefused(["POST", `/qa/games/${id}/seats/${String(seat)}/kick`, {}], { "x-qa-token": TOKEN }, 409, "seat_empty");
      await assertRefused(["POST", `/qa/games/${id}/seats/${String(seat)}/last-opened`, { idleMs: 0 }], { "x-qa-token": TOKEN }, 409, "seat_empty");
    }
    await assertRefused(["POST", `/qa/games/${id}/seats/3/kick`, {}], { "x-qa-token": TOKEN }, 404, "seat_not_found");
    await assertRefused(["POST", `/qa/games/${id}/seats/3/last-opened`, { idleMs: 0 }], { "x-qa-token": TOKEN }, 404, "seat_not_found");
    await assertRefused(["POST", `/qa/games/${id}/seats/x/kick`, {}], { "x-qa-token": TOKEN }, 400, "bad_request");
    assert.deepEqual(await state(id), before);
  });

  /** Guards the timer being moved: an idle time under the grace sets the time and moves the check to it plus the grace, and the usual system check kicks then, as inactivity. */
  it("moves the pending check to the set time plus the grace", async () => {
    const id = await game();
    await advance(id, 5 * DAY_MS);
    await opened(id, 0, DAY_MS);
    assert.equal(Number((await seatRow(id, 0)).last_opened_at), 4 * DAY_MS);
    assert.deepEqual(await checks(id, 0), [4 * DAY_MS + GRACE_MS]);
    assert.deepEqual(await frozen(id), []);
    wall.advance(GRACE_MS - DAY_MS - 1);
    assert.deepEqual(await frozen(id), []);
    wall.advance(1);
    assert.deepEqual(await frozen(id), [{ seat: 0, reason: "inactivity" }]);
    assert.equal((await log(id, "qa_set_last_opened"))[0]?.actor, "qa");
  });

  /** Guards the designer's rule that an overdue seat is kicked in the same call, by the usual system check: idle exactly the grace is already overdue. */
  it("kicks an overdue seat in the same call", async () => {
    const id = await game();
    await advance(id, GRACE_MS + DAY_MS);
    await opened(id, 1, GRACE_MS);
    const row = await seatRow(id, 1);
    assert.deepEqual([row.account_id, row.frozen_reason], [null, "inactivity"]);
    const check = (await log(id, "seat_inactivity")).at(-1);
    assert.ok(check !== undefined);
    assert.equal(check.actor, "system");
    assert.equal(check.outcome["kicked"], true);
    assert.deepEqual(await frozen(id), [{ seat: 1, reason: "inactivity" }]);
  });

  /** Guards that the time can move the other way too: opening "now" puts off a kick that was nearly due. */
  it("puts off a nearly due kick when the seat is set to have just opened the game", async () => {
    const id = await game();
    wall.advance(GRACE_MS - 1);
    await opened(id, 0, 0);
    wall.advance(1);
    assert.deepEqual(await frozen(id), [{ seat: 1, reason: "inactivity" }, { seat: 2, reason: "inactivity" }]);
    assert.deepEqual(await checks(id, 0), [GRACE_MS - 1 + GRACE_MS]);
  });

  /** Guards the bounds on idleMs: longer than the game has existed is refused with nothing changed, as is anything but a whole non-negative number; the game's whole age is accepted. */
  it("refuses an idle time longer than the game or not a whole number", async () => {
    const id = await game();
    await advance(id, DAY_MS);
    const before = await state(id);
    const url = `/qa/games/${id}/seats/0/last-opened`;
    await assertRefused(["POST", url, { idleMs: DAY_MS + 1 }], { "x-qa-token": TOKEN }, 400, "idle_too_long");
    for (const body of [{}, { idleMs: -1 }, { idleMs: 1.5 }, { idleMs: "1" }, { idleMs: null }]) {
      await assertRefused(["POST", url, body], { "x-qa-token": TOKEN }, 400, "bad_request");
    }
    assert.deepEqual(await state(id), before);
    await opened(id, 0, DAY_MS);
    assert.equal(Number((await seatRow(id, 0)).last_opened_at), 0);
  });

  /** Guards the list: it settles first, so a kick that is due shows without any other request. */
  it("lists a kick that is due but not yet settled", async () => {
    const id = await game();
    assert.deepEqual(await frozen(id), []);
    wall.advance(GRACE_MS);
    assert.deepEqual(await frozen(id), [0, 1, 2].map((seat) => ({ seat, reason: "inactivity" })));
  });

  /** Guards Must 4: each new route refuses a real game (403) and a finished one (409), with nothing changed. */
  it("refuses real and finished games on every new route", async () => {
    for (const [sandbox, status, code] of [[false, 403, "not_sandbox"], [true, 409, "game_finished"]] as const) {
      const id = await game(sandbox);
      if (sandbox) {
        await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
      }
      wall.advance(GRACE_MS);
      const before = await state(id);
      for (const call of kickCalls(id)) {
        await assertRefused(call, { "x-qa-token": TOKEN }, status, code);
      }
      assert.deepEqual(await state(id), before);
    }
    for (const id of [randomUUID(), "not-a-uuid"]) {
      for (const call of kickCalls(id)) {
        await assertRefused(call, { "x-qa-token": TOKEN }, 404, "game_not_found");
      }
    }
  });

  /** Guards Must 4: without the token, with a wrong one or with a player's, each new route answers 401 and changes nothing. */
  it("refuses every new route without the QA token", async () => {
    const id = await game();
    const before = await state(id);
    const player = tokens[0] as string;
    for (const call of kickCalls(id)) {
      for (const headers of [{}, { "x-qa-token": "x".repeat(TOKEN.length) }, { "x-qa-token": player }, { authorization: `Bearer ${player}` }, { authorization: `Bearer ${TOKEN}` }] as Record<string, string>[]) {
        await assertRefused(call, headers, 401, "unauthorized");
      }
    }
    assert.deepEqual(await state(id), before);
  });

  /** Guards that with QA off none of the new routes exists, even with the right token. */
  it("serves none of the new routes when QA is off", async () => {
    const id = await game();
    await app.close();
    await start({ qaEnabled: false });
    for (const call of kickCalls(id)) {
      await assertRefused(call, { "x-qa-token": TOKEN }, 404, "not_found");
    }
  });

  async function cli(args: readonly string[], token: string = TOKEN): Promise<{ code: number; out: string; err: string }> {
    const fetchViaInject: FetchLike = async (url, init) => {
      const response = await app.inject({
        method: init.method as "GET" | "POST",
        url: url.replace("http://qa.test", ""),
        headers: init.headers,
        ...(init.body === undefined ? {} : { payload: init.body }),
      });
      return { status: response.statusCode, text: () => Promise.resolve(response.body) };
    };
    let out = "";
    let err = "";
    const code = await runCli(args, {
      env: { QA_URL: "http://qa.test", QA_TOKEN: token },
      fetch: fetchViaInject,
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
    });
    return { code, out, err };
  }

  /** Guards the CLI commands against the real routes: opened takes a duration, kick kicks and frozen prints the list. */
  it("runs kick, opened and frozen from the CLI", async () => {
    const id = await game();
    await advance(id, DAY_MS);
    assert.equal((await cli(["opened", id, "1", "1d"])).code, 0);
    assert.equal(Number((await seatRow(id, 1)).last_opened_at), 0);
    assert.equal((await cli(["kick", id, "0"])).code, 0);
    const listed = await cli(["frozen", id]);
    assert.equal(listed.code, 0);
    assert.deepEqual((JSON.parse(listed.out) as FrozenList).frozenSeats, [{ seat: 0, reason: "qa" }]);
    for (const name of ["kick", "opened", "frozen"]) {
      assert.ok(HELP.includes(`  ${name} <game>`), name);
    }
  });

  /** Guards Must 4 for the CLI: each command fails on a real game and with a wrong token, and bad arguments never reach the server. */
  it("fails from the CLI on a real game, a wrong token and bad arguments", async () => {
    const real = await game(false);
    const commands = [["kick", real, "0"], ["opened", real, "0", "1s"], ["frozen", real]];
    for (const args of commands) {
      for (const [token, code] of [[TOKEN, "not_sandbox"], ["y".repeat(20), "unauthorized"]] as const) {
        const result = await cli(args, token);
        assert.equal(result.code, 1, args.join(" "));
        assert.equal((JSON.parse(result.err) as { error: { code: string } }).error.code, code, args.join(" "));
      }
    }
    for (const args of [["kick", real], ["kick", real, "a"], ["opened", real, "0"], ["opened", real, "0", "soon"], ["frozen"]]) {
      assert.equal((await cli(args)).code, 2, args.join(" "));
    }
  });
});
