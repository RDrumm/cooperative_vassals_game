/** Covers accounts: registration and its validation, the accounts cap, per-IP registration limits, the bearer auth hook, per-account rate limits, and that tokens are never stored raw, logged or returned again. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { hashToken, validateDisplayName } from "../src/accounts.ts";
import { authenticated } from "../src/auth.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { createTestDatabase, LogCapture, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

interface Registered {
  account_id: string;
  token: string;
}

/** Builds the app on a migrated schema, with a test-only authenticated route at `/whoami` (GET and POST). */
async function startApp(
  db: TestDatabase,
  overrides: Partial<Config> = {},
  logs: LogCapture = new LogCapture(),
): Promise<FastifyInstance> {
  const config = testConfig(overrides);
  const app = await buildApp({ config, pool: db.pool, logStream: logs });
  await app.register(
    authenticated({ config, pool: db.pool }, (scope) => {
      scope.get("/whoami", (request) => ({ name: request.account?.displayName ?? null }));
      scope.post("/whoami", (request) => ({ name: request.account?.displayName ?? null }));
    }),
  );
  return app;
}

async function migratedDatabase(): Promise<TestDatabase> {
  const db = await createTestDatabase();
  await runMigrations(db.pool, MIGRATIONS_DIR);
  return db;
}

function register(
  app: FastifyInstance,
  name: unknown,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({ method: "POST", url: "/accounts", payload: { name }, headers });
}

async function registerOk(app: FastifyInstance, name = "Alice", headers: Record<string, string> = {}): Promise<Registered> {
  const response = await register(app, name, headers);
  assert.equal(response.statusCode, 201);
  return response.json<Registered>();
}

function assertErrorCode(response: { statusCode: number; json: () => unknown }, status: number, code: string): void {
  assert.equal(response.statusCode, status);
  const body = response.json() as { error: { code: string } };
  assert.equal(body.error.code, code);
}

async function accountCount(db: TestDatabase): Promise<number> {
  const result = await db.pool.query<{ count: string }>("SELECT count(*) AS count FROM accounts");
  return Number(result.rows[0]?.count);
}

describe("validateDisplayName", () => {
  /** Guards the name rules: trimmed, 1 to 24 characters counted as characters not bytes, no control characters. */
  it("applies the length, trim and control character rules", () => {
    assert.equal(validateDisplayName("  Alice  "), "Alice");
    assert.equal(validateDisplayName("a"), "a");
    assert.equal(validateDisplayName("a".repeat(24)), "a".repeat(24));
    assert.equal(validateDisplayName("a".repeat(25)), null);
    assert.equal(validateDisplayName("😀".repeat(24)), "😀".repeat(24), "an emoji is one character");
    assert.equal(validateDisplayName("😀".repeat(25)), null);
    for (const bad of ["", "   ", "a\u0000b", "a\nb", "a\tb", "a\u007fb", "a b", 12, null, undefined, {}, ["a"]]) {
      assert.equal(validateDisplayName(bad), null, JSON.stringify(bad));
    }
  });
});

describe("POST /accounts", () => {
  let db: TestDatabase;
  let app: FastifyInstance;

  before(async () => {
    db = await migratedDatabase();
    app = await startApp(db);
  });
  after(async () => {
    await app.close();
    await db.close();
  });

  /** Guards the happy path: 201 with an id and a 43-character token, never cached, and the name stored trimmed. */
  it("registers an account and returns its id and token once", async () => {
    const response = await register(app, "  Alice  ");
    assert.equal(response.statusCode, 201);
    assert.equal(response.headers["cache-control"], "no-store");
    const body = response.json<Registered>();
    assert.deepEqual(Object.keys(body).sort(), ["account_id", "token"]);
    assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
    const row = await db.pool.query<{ display_name: string }>("SELECT display_name FROM accounts WHERE id = $1", [
      body.account_id,
    ]);
    assert.equal(row.rows[0]?.display_name, "Alice");
  });

  /** Guards that names are not unique and that two registrations never share a token. */
  it("allows duplicate names and issues distinct tokens", async () => {
    const first = await registerOk(app, "Twin");
    const second = await registerOk(app, "Twin");
    assert.notEqual(first.account_id, second.account_id);
    assert.notEqual(first.token, second.token);
  });

  /** Guards that only a SHA-256 hash is stored: the raw token appears nowhere in the row. */
  it("stores only the hash of the token", async () => {
    const { account_id: id, token } = await registerOk(app, "Hashed");
    const row = await db.pool.query<{ token_hash: Buffer; as_text: string }>(
      "SELECT token_hash, accounts::text AS as_text FROM accounts WHERE id = $1",
      [id],
    );
    const stored = row.rows[0];
    assert.ok(stored !== undefined);
    assert.deepEqual(stored.token_hash, hashToken(token));
    assert.ok(!stored.as_text.includes(token));
  });

  /** Guards the validation responses: every bad body is a 400 invalid_name and creates no account. */
  it("rejects invalid names with 400 and creates nothing", async () => {
    const countBefore = await accountCount(db);
    for (const name of ["", "   ", "x".repeat(25), "bad\u0000name", "line\nbreak", 5, null, ["a"], undefined]) {
      assertErrorCode(await register(app, name), 400, "invalid_name");
    }
    assertErrorCode(await app.inject({ method: "POST", url: "/accounts" }), 400, "invalid_name");
    const arrayBody = await app.inject({
      method: "POST",
      url: "/accounts",
      payload: "[]",
      headers: { "content-type": "application/json" },
    });
    assertErrorCode(arrayBody, 400, "invalid_name");
    assert.equal(await accountCount(db), countBefore);
  });
});

describe("accounts cap", () => {
  let db: TestDatabase;

  before(async () => {
    db = await migratedDatabase();
  });
  after(async () => {
    await db.close();
  });

  /** Guards that registration closes with 503 registration_closed once the cap is reached. */
  it("refuses registrations beyond the cap", async () => {
    const app = await startApp(db, { accountsCap: 2 });
    try {
      await registerOk(app, "One");
      await registerOk(app, "Two");
      assertErrorCode(await register(app, "Three"), 503, "registration_closed");
    } finally {
      await app.close();
    }
  });

  /** Guards the race: many simultaneous registrations against a cap of 3 produce exactly 3 accounts. */
  it("never overshoots the cap under concurrent registrations", async () => {
    await db.pool.query("TRUNCATE accounts CASCADE");
    const app = await startApp(db, { accountsCap: 3 });
    try {
      const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => register(app, `P${String(i)}`)));
      assert.equal(responses.filter((r) => r.statusCode === 201).length, 3);
      assert.equal(responses.filter((r) => r.statusCode === 503).length, 7);
      assert.equal(await accountCount(db), 3);
    } finally {
      await app.close();
    }
  });
});

describe("registration rate limit", () => {
  let db: TestDatabase;

  before(async () => {
    db = await migratedDatabase();
  });
  after(async () => {
    await db.close();
  });

  /** Guards the per-IP limit on registration: the configured number succeed, the next is 429, another IP is unaffected. */
  it("limits registrations per client IP", async () => {
    const app = await startApp(db, {
      rateLimitEnabled: true,
      registrationRateLimitPerHour: 2,
      clientIpHeader: "x-real-ip",
    });
    try {
      const from = (ip: string): Promise<LightMyRequestResponse> => register(app, "Rate", { "x-real-ip": ip });
      assert.equal((await from("10.1.0.1")).statusCode, 201);
      assert.equal((await from("10.1.0.1")).statusCode, 201);
      assertErrorCode(await from("10.1.0.1"), 429, "rate_limited");
      assert.equal((await from("10.1.0.2")).statusCode, 201);
    } finally {
      await app.close();
    }
  });
});

describe("bearer auth hook", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let alice: Registered;

  before(async () => {
    db = await migratedDatabase();
    app = await startApp(db);
    alice = await registerOk(app, "Alice");
  });
  after(async () => {
    await app.close();
    await db.close();
  });

  /** Guards that a valid token reaches the route with its account loaded. */
  it("lets a valid token through", async () => {
    const response = await app.inject({ method: "GET", url: "/whoami", headers: { authorization: `Bearer ${alice.token}` } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { name: "Alice" });
  });

  /** Guards that missing, malformed, wrong-scheme and unknown tokens all get the identical 401 (status, headers, body). */
  it("answers every kind of bad credential with the same 401", async () => {
    const unknown = "A".repeat(43);
    const attempts: (string | undefined)[] = [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      "Bearer short",
      `Bearer ${unknown}`,
      `Bearer ${alice.token}x`,
      `Bearer ${alice.token.slice(0, 42)}`,
      `Basic ${alice.token}`,
      `bearer ${alice.token}`,
      `Bearer ${alice.token} extra`,
      alice.token,
    ];
    const seen = new Set<string>();
    for (const authorization of attempts) {
      const headers = authorization === undefined ? {} : { authorization };
      const response = await app.inject({ method: "GET", url: "/whoami", headers });
      assert.equal(response.statusCode, 401, String(authorization));
      const wwwAuthenticate = String(response.headers["www-authenticate"]);
      seen.add(`${response.body}|${wwwAuthenticate}|${String(response.headers["content-type"])}`);
    }
    assert.equal(seen.size, 1, "every 401 must be indistinguishable");
    assert.ok([...seen][0]?.includes('"code":"unauthorized"'));
  });

  /** Guards that the REAL game routes (not just the test-only `/whoami`) sit behind the authentication hook: with no credential or a bad one (unknown, truncated, wrong scheme) each answers the same 401 as `/whoami`, and a valid token does not get a 401. A route registered outside the authenticated scope fails here. */
  it("answers the real authenticated routes with the same 401 as /whoami", async () => {
    const gameId = "11111111-1111-4111-8111-111111111111";
    const routes: { method: "GET" | "POST"; url: string; payload?: object }[] = [
      { method: "GET", url: "/games" },
      { method: "GET", url: `/games/${gameId}/view` },
      { method: "POST", url: `/games/${gameId}/messages`, payload: { toSeat: 1, body: "x", idempotencyKey: gameId } },
    ];
    const bad: (string | undefined)[] = [undefined, "", "Bearer", `Bearer ${"A".repeat(43)}`, `Bearer ${alice.token.slice(0, 42)}`, `Basic ${alice.token}`];
    const reference = await app.inject({ method: "GET", url: "/whoami" });
    for (const route of routes) {
      for (const authorization of bad) {
        const response = await app.inject({
          ...route,
          headers: authorization === undefined ? {} : { authorization },
        });
        const label = `${route.method} ${route.url} ${String(authorization)}`;
        assert.equal(response.statusCode, 401, label);
        assert.equal(response.body, reference.body, label);
        assert.equal(response.headers["www-authenticate"], reference.headers["www-authenticate"], label);
        assert.equal(response.headers["content-type"], reference.headers["content-type"], label);
      }
      const ok = await app.inject({ ...route, headers: { authorization: `Bearer ${alice.token}` } });
      assert.notEqual(ok.statusCode, 401, `${route.method} ${route.url} with a valid token`);
    }
  });

  /** Guards that the hook also protects writes, and that a missing token on a POST never runs the handler. */
  it("rejects an unauthenticated POST", async () => {
    const response = await app.inject({ method: "POST", url: "/whoami", payload: {} });
    assertErrorCode(response, 401, "unauthorized");
  });

  /** Guards that the registration route itself needs no token. */
  it("does not require a token to register", async () => {
    const response = await register(app, "Open");
    assert.equal(response.statusCode, 201);
  });
});

describe("per-account rate limits", () => {
  let db: TestDatabase;
  let app: FastifyInstance;
  let alice: Registered;
  let bob: Registered;

  before(async () => {
    db = await migratedDatabase();
    app = await startApp(db, { rateLimitEnabled: true, accountReadRateLimit: 2, accountWriteRateLimit: 1 });
    alice = await registerOk(app, "Alice");
    bob = await registerOk(app, "Bob");
  });
  after(async () => {
    await app.close();
    await db.close();
  });

  const call = (method: "GET" | "POST", who: Registered): Promise<LightMyRequestResponse> =>
    app.inject({ method, url: "/whoami", headers: { authorization: `Bearer ${who.token}` } });

  /** Guards the separate budgets: reads and writes are counted apart, per account, and going over is a 429. */
  it("limits reads and writes separately and per account", async () => {
    assert.equal((await call("GET", alice)).statusCode, 200);
    assert.equal((await call("GET", alice)).statusCode, 200);
    assertErrorCode(await call("GET", alice), 429, "rate_limited");

    assert.equal((await call("POST", alice)).statusCode, 200, "reads do not use the write budget");
    assertErrorCode(await call("POST", alice), 429, "rate_limited");

    assert.equal((await call("GET", bob)).statusCode, 200, "another account has its own budget");
    assert.equal((await call("POST", bob)).statusCode, 200);
  });
});

describe("token secrecy", () => {
  let db: TestDatabase;

  before(async () => {
    db = await migratedDatabase();
  });
  after(async () => {
    await db.close();
  });

  /** Guards that the token appears only in the registration response: not in later responses, not in the log. */
  it("is never logged or returned after registration", async () => {
    const logs = new LogCapture();
    const app = await startApp(db, {}, logs);
    let token = "";
    try {
      token = (await registerOk(app, "Secret")).token;
      const authed = await app.inject({ method: "GET", url: "/whoami", headers: { authorization: `Bearer ${token}` } });
      const rejected = await app.inject({ method: "GET", url: "/whoami", headers: { authorization: `Bearer ${token}x` } });
      assert.ok(!authed.body.includes(token));
      assert.ok(!rejected.body.includes(token));
      assert.ok(!JSON.stringify(authed.headers).includes(token));
    } finally {
      await app.close();
    }
    assert.ok(logs.text.length > 0, "the requests were logged");
    assert.ok(!logs.text.includes(token), "the token must not appear in the log");
  });
});
