/**
 * The route table (issue #201, #114 proposal 4): every route the app registers is listed here with how it is guarded,
 * and each is driven for real. A route that needs an account answers 401 (one identical body) to no, malformed, wrong
 * or unknown credentials; a route about one game answers the same 404 to an account that holds no seat, an unknown
 * game and a malformed id, even when the body is bad, so existence is not revealed; the QA routes answer 401 without
 * the QA token. The registered routes come from the running app, so a route added without a row fails the "every
 * registered route is in the table" test, and that check is itself shown to fail on an unlisted route.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const QA_TOKEN = "q".repeat(40);

type Guard = "public" | "account" | "member" | "qa";

interface Row {
  method: "GET" | "POST" | "DELETE";
  path: string;
  guard: Guard;
}

/** Every route. `member` routes are about one game (`:id`) and need an account too; `public` ones need nothing. */
const TABLE: readonly Row[] = [
  { method: "GET", path: "/health", guard: "public" },
  { method: "POST", path: "/accounts", guard: "public" },
  { method: "GET", path: "/games", guard: "account" },
  { method: "POST", path: "/devices", guard: "account" },
  { method: "DELETE", path: "/devices", guard: "account" },
  { method: "POST", path: "/claims", guard: "account" },
  { method: "GET", path: "/games/:id/view", guard: "member" },
  { method: "GET", path: "/games/:id/fights", guard: "member" },
  { method: "POST", path: "/games/:id/messages", guard: "member" },
  { method: "POST", path: "/games/:id/orders", guard: "member" },
  { method: "POST", path: "/games/:id/queued/:itemId/move", guard: "member" },
  { method: "POST", path: "/games/:id/queued/:itemId/remove", guard: "member" },
  { method: "POST", path: "/games/:id/builds", guard: "member" },
  { method: "POST", path: "/games/:id/builds/:jobId/move", guard: "member" },
  { method: "POST", path: "/games/:id/builds/:jobId/remove", guard: "member" },
  { method: "POST", path: "/games/:id/builds/:jobId/resume", guard: "member" },
  { method: "GET", path: "/games/:id/builds/preview", guard: "member" },
  { method: "POST", path: "/games/:id/buildings/:space/remove", guard: "member" },
  { method: "POST", path: "/games/:id/training", guard: "member" },
  { method: "POST", path: "/games/:id/training/:jobId/cancel", guard: "member" },
  { method: "POST", path: "/games/:id/kick-votes", guard: "member" },
  { method: "POST", path: "/games/:id/kick-votes/:voteId/yes", guard: "member" },
  { method: "POST", path: "/games/:id/kick-votes/:voteId/withdraw", guard: "member" },
  { method: "POST", path: "/games/:id/towns/:space/request", guard: "member" },
  { method: "POST", path: "/games/:id/towns/:space/disable", guard: "member" },
  { method: "GET", path: "/games/:id/towns/:space/claim", guard: "member" },
  { method: "POST", path: "/games/:id/towns/:space/claim", guard: "member" },
  { method: "POST", path: "/qa/games", guard: "qa" },
  { method: "GET", path: "/qa/games", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/pause", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/resume", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/refresh", guard: "qa" },
  { method: "GET", path: "/qa/games/:id/reveal", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/speed", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/advance", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/deliver", guard: "qa" },
  { method: "GET", path: "/qa/games/:id/view/:seat", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/units", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/units/:unit/remove", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/units/:unit/order", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/units/:unit/raid", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/seats/:seat/supply", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/seats/:seat/town", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/seats/:seat/wagon", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/intel", guard: "qa" },
  { method: "GET", path: "/qa/games/:id/camps", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/camps", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/camps/:camp/ruin", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/seats/:seat/kick", guard: "qa" },
  { method: "POST", path: "/qa/games/:id/seats/:seat/last-opened", guard: "qa" },
  { method: "GET", path: "/qa/games/:id/frozen-seats", guard: "qa" },
];

/** Reads the `METHOD path` of every route out of Fastify's route tree (one line per path, indented by depth). HEAD is the automatic twin of GET and is left out. */
function registeredRoutes(app: FastifyInstance): string[] {
  const routes: string[] = [];
  const prefixes: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split("\n")) {
    if (line === "") {
      continue;
    }
    const match = /^((?:│ {3}| {4})*)[├└]── (.+) \(([A-Z, ]+)\)$/.exec(line);
    // A line this cannot read must fail the test: a skipped route would escape the table check.
    assert.ok(match !== null, `printRoutes line not understood: ${line}`);
    const depth = (match[1] ?? "").length / 4;
    prefixes.length = depth;
    const path = prefixes.join("") + (match[2] ?? "");
    prefixes.push(match[2] ?? "");
    for (const method of (match[3] ?? "").split(", ")) {
      if (method !== "HEAD") {
        routes.push(`${method} ${path}`);
      }
    }
  }
  return routes.sort();
}

/** The registered routes that are missing from `TABLE`, and the table rows nothing registers. */
function tableGaps(app: FastifyInstance, table: readonly Row[]): { unlisted: string[]; stale: string[] } {
  const listed = new Set(table.map((row) => `${row.method} ${row.path}`));
  const registered = new Set(registeredRoutes(app));
  return {
    unlisted: [...registered].filter((route) => !listed.has(route)),
    stale: [...listed].filter((route) => !registered.has(route)),
  };
}

describe("route table", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let token: string;
  let outsiderToken: string;
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: QA_TOKEN, qaRateLimit: 10_000 }),
      pool: db.pool,
      wall: new FakeWallClock(),
    });
    const tokens: string[] = [];
    const accounts: string[] = [];
    for (const name of ["Member", "Outsider"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      accounts.push(registered.account_id);
    }
    token = tokens[0] as string;
    outsiderToken = tokens[1] as string;
    gameId = await createGame(db.pool, new FakeWallClock(), { map: FIXTURE_MAP, seed: 1 });
    await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [gameId, 0, accounts[0]]);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const url = (row: Row, id: string = gameId): string =>
    row.path.replace(":id", id).replace(":seat", "0").replace(":unit", randomUUID()).replace(":camp", randomUUID()).replace(":voteId", randomUUID()).replace(":jobId", randomUUID()).replace(":space", "a1");

  /** A syntactically bad body for every route that takes one, so a refusal that comes first is the guard, not validation. */
  const BAD_BODY = { junk: true };

  function call(row: Row, headers: Record<string, string>, id?: string): Promise<LightMyRequestResponse> {
    return app.inject({
      method: row.method,
      url: url(row, id),
      headers,
      ...(row.method === "GET" ? {} : { payload: BAD_BODY }),
    });
  }

  const bearer = (value: string): Record<string, string> => ({ authorization: `Bearer ${value}` });

  /** Guards the table's own reading of the app: it finds the routes the app has, with their methods and nested paths. */
  it("reads the registered routes from the running app", () => {
    const routes = registeredRoutes(app);
    for (const expected of ["GET /health", "POST /accounts", "GET /games/:id/view", "POST /qa/games/:id/units/:unit/order"]) {
      assert.ok(routes.includes(expected), expected);
    }
    assert.equal(routes.some((route) => route.startsWith("HEAD ")), false);
  });

  /** Guards Must 4: every registered route has a row, and every row is a registered route. */
  it("lists every registered route", () => {
    assert.deepEqual(tableGaps(app, TABLE), { unlisted: [], stale: [] });
  });

  /** Guards Must 4 itself: a route registered without a row is reported, and so is a row for a route that is gone. */
  it("fails when a new route is registered without a row", async () => {
    const extra = await buildApp({ config: testConfig(), pool: db.pool, wall: new FakeWallClock() });
    extra.get("/games/:id/secrets", () => ({}));
    await extra.ready();
    const gaps = tableGaps(extra, TABLE);
    assert.deepEqual(gaps.unlisted, ["GET /games/:id/secrets"]);
    assert.ok(gaps.stale.includes("GET /qa/games"), "QA is off in this app, so its rows show as stale");
    await extra.close();
  });

  /** Guards every account route: no header, a header that is not a bearer token, a malformed token and a well-formed unknown token all get the same 401 body, and a real token passes the guard. */
  it("answers 401 to every account route without good credentials", async () => {
    const wrong = "A".repeat(43);
    const bad: Record<string, string>[] = [
      {}, { authorization: "" }, { authorization: "Bearer" }, { authorization: `Basic ${token}` },
      bearer("short"), bearer(wrong), { authorization: `bearer ${token}` },
    ];
    for (const row of TABLE.filter((entry) => entry.guard === "account" || entry.guard === "member")) {
      let body: unknown;
      for (const headers of bad) {
        const response = await call(row, headers);
        assert.equal(response.statusCode, 401, `${row.method} ${row.path} with ${JSON.stringify(headers)}`);
        assert.equal(response.headers["www-authenticate"], "Bearer");
        body = body === undefined ? response.json() : body;
        assert.deepEqual(response.json(), body, `${row.method} ${row.path}: one 401 body`);
      }
      const good = await call(row, bearer(token));
      assert.notEqual(good.statusCode, 401, `${row.method} ${row.path}: control, a real token is let in`);
    }
  });

  /** Guards the public routes: they answer without credentials (so the 401 above is the guard's doing, not a blanket rule). */
  it("lets the public routes in without credentials", async () => {
    for (const row of TABLE.filter((entry) => entry.guard === "public")) {
      const response = await call(row, {});
      assert.notEqual(response.statusCode, 401, `${row.method} ${row.path}`);
    }
  });

  /** Guards the membership rule: for every game route, an account without a seat, an unknown game and a malformed id all get one identical 404, even with a bad body, and the member does not. */
  it("answers every game route with one 404 to non-members", async () => {
    for (const row of TABLE.filter((entry) => entry.guard === "member")) {
      const outsider = await call(row, bearer(outsiderToken));
      assert.equal(outsider.statusCode, 404, `${row.method} ${row.path}`);
      const unknown = await call(row, bearer(outsiderToken), randomUUID());
      const malformed = await call(row, bearer(outsiderToken), "not-a-game");
      const unknownToMember = await call(row, bearer(token), randomUUID());
      for (const other of [unknown, malformed, unknownToMember]) {
        assert.equal(other.statusCode, 404, `${row.method} ${row.path}`);
        assert.deepEqual(other.json(), outsider.json(), `${row.method} ${row.path}: the 404 body is the same`);
        assert.equal(other.headers["content-type"], outsider.headers["content-type"]);
      }
      const member = await call(row, bearer(token));
      // A job, waiting-item or building route answers its holder 404 too for one that is not theirs, but not the non-member's 404.
      if (row.path.includes(":jobId") || row.path.includes(":itemId") || row.path.includes("/buildings/")) {
        assert.notDeepEqual(member.json(), outsider.json(), `${row.method} ${row.path}: control, the seat holder is let in`);
      } else {
        assert.notEqual(member.statusCode, 404, `${row.method} ${row.path}: control, the seat holder is let in`);
      }
    }
    const bad = await app.inject({
      method: "GET", url: `/games/${gameId}/view?since=junk`, headers: bearer(outsiderToken),
    });
    assert.equal(bad.statusCode, 404, "a non-member learns nothing, not even that `since` is malformed");
  });

  /** Guards the QA routes: with no token or a wrong one every one answers 401, so none is open even when QA is on. */
  it("answers 401 to every QA route without the QA token", async () => {
    for (const row of TABLE.filter((entry) => entry.guard === "qa")) {
      for (const headers of [{}, { "x-qa-token": "wrong" }, { "x-qa-token": QA_TOKEN.slice(1) }, bearer(token)]) {
        const response = await call(row, headers);
        assert.equal(response.statusCode, 401, `${row.method} ${row.path} with ${JSON.stringify(headers)}`);
      }
      const good = await call(row, { "x-qa-token": QA_TOKEN });
      assert.notEqual(good.statusCode, 401, `${row.method} ${row.path}: control, the token is let in`);
    }
  });
});
