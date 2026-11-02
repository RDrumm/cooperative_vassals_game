/** Covers the HTTP layer: the one error shape, /health, per-IP rate limiting and request logging with redaction. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { buildApp } from "../src/app.ts";
import { runMigrations } from "../src/migrate.ts";
import { createTestDatabase, LogCapture, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

function assertErrorShape(body: unknown, code: string): void {
  assert.ok(typeof body === "object" && body !== null);
  assert.deepEqual(Object.keys(body), ["error"]);
  const error = (body as { error: Record<string, unknown> }).error;
  assert.deepEqual(Object.keys(error).sort(), ["code", "message"]);
  assert.equal(error["code"], code);
  assert.equal(typeof error["message"], "string");
}

describe("error shape", () => {
  let db: TestDatabase;
  let app: FastifyInstance;

  before(async () => {
    db = await createTestDatabase();
    app = await buildApp({ config: testConfig(), pool: db.pool, logStream: new LogCapture() });
    app.post("/echo", (request) => request.body);
    app.get("/boom", () => {
      throw new Error("secret internal detail");
    });
  });
  after(async () => {
    await app.close();
    await db.close();
  });

  /** Guards that a malformed JSON body returns 400 in the standard shape, not Fastify's default. */
  it("answers a bad JSON body with 400 bad_request", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    assert.equal(response.statusCode, 400);
    assertErrorShape(response.json(), "bad_request");
  });

  /** Guards that an unknown route returns 404 in the standard shape. */
  it("answers an unknown route with 404 not_found", async () => {
    const response = await app.inject({ method: "GET", url: "/nope" });
    assert.equal(response.statusCode, 404);
    assertErrorShape(response.json(), "not_found");
  });

  /** Guards that an unexpected exception returns a generic 500 that leaks no internal detail. */
  it("hides the detail of an unexpected exception", async () => {
    const response = await app.inject({ method: "GET", url: "/boom" });
    assert.equal(response.statusCode, 500);
    assertErrorShape(response.json(), "internal_error");
    assert.ok(!response.body.includes("secret internal detail"));
  });
});

describe("GET /health", () => {
  /** Guards the healthy response: 200, version, reachable database and the number of migrations applied. */
  it("reports ok with the migration count", async () => {
    const db = await createTestDatabase();
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await writeFile(join(dir, "0001_one.sql"), "CREATE TABLE one (id int);");
    await runMigrations(db.pool, dir);
    const app = await buildApp({ config: testConfig(), pool: db.pool, logStream: new LogCapture() });
    try {
      const response = await app.inject({ method: "GET", url: "/health" });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), {
        status: "ok",
        version: "test-1",
        database: { reachable: true, migrationsApplied: 1 },
      });
    } finally {
      await app.close();
      await db.close();
    }
  });

  /** Guards that an unreachable database gives 503 "degraded", with the failure detail logged and not returned. */
  it("reports degraded with 503 when the database is unreachable", async () => {
    const pool = new pg.Pool({
      connectionString: "postgres://nobody@127.0.0.1:1/none",
      connectionTimeoutMillis: 500,
    });
    pool.on("error", () => undefined);
    const logs = new LogCapture();
    const app = await buildApp({ config: testConfig(), pool, logStream: logs });
    try {
      const response = await app.inject({ method: "GET", url: "/health" });
      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), {
        status: "degraded",
        version: "test-1",
        database: { reachable: false, migrationsApplied: null },
      });
      assert.ok(!response.body.includes("ECONNREFUSED"));
      assert.ok(logs.text.includes("health check failed"));
    } finally {
      await app.close();
      await pool.end();
    }
  });
});

describe("rate limiting", () => {
  let db: TestDatabase;

  before(async () => {
    db = await createTestDatabase();
  });
  after(async () => {
    await db.close();
  });

  /** Guards that the limit is per client IP (from the configured header), that /health is exempt, and the shape. */
  it("limits per real client IP and never limits /health", async () => {
    const app = await buildApp({
      config: testConfig({ rateLimitEnabled: true, rateLimitMax: 2, clientIpHeader: "x-real-ip" }),
      pool: db.pool,
      logStream: new LogCapture(),
    });
    try {
      const hit = (ip: string): Promise<number> =>
        app.inject({ method: "GET", url: "/nope", headers: { "x-real-ip": ip } }).then((r) => r.statusCode);
      assert.equal(await hit("10.0.0.1"), 404);
      assert.equal(await hit("10.0.0.1"), 404);
      assert.equal(await hit("10.0.0.2"), 404, "a different IP has its own budget");

      const limited = await app.inject({ method: "GET", url: "/nope", headers: { "x-real-ip": "10.0.0.1" } });
      assert.equal(limited.statusCode, 429);
      assertErrorShape(limited.json(), "rate_limited");

      for (let i = 0; i < 5; i++) {
        const health = await app.inject({ method: "GET", url: "/health", headers: { "x-real-ip": "10.0.0.1" } });
        assert.equal(health.statusCode, 200);
      }
    } finally {
      await app.close();
    }
  });

  /** Guards that the limit can be switched off by config. */
  it("does not limit when disabled", async () => {
    const app = await buildApp({
      config: testConfig({ rateLimitEnabled: false, rateLimitMax: 1 }),
      pool: db.pool,
      logStream: new LogCapture(),
    });
    try {
      for (let i = 0; i < 4; i++) {
        assert.equal((await app.inject({ method: "GET", url: "/nope" })).statusCode, 404);
      }
    } finally {
      await app.close();
    }
  });
});

describe("request logging", () => {
  let db: TestDatabase;

  before(async () => {
    db = await createTestDatabase();
  });
  after(async () => {
    await db.close();
  });

  /** Guards that Authorization and X-QA-Token values (and query-string secrets) never reach the log output. */
  it("never writes tokens to the log", async () => {
    const logs = new LogCapture();
    const app = await buildApp({ config: testConfig(), pool: db.pool, logStream: logs });
    try {
      await app.inject({
        method: "GET",
        url: "/nope?token=query-secret-789",
        headers: { authorization: "Bearer bearer-secret-123", "x-qa-token": "qa-secret-456" },
      });
      // Even if some code logs the headers directly, redaction must catch them.
      app.log.info({ headers: { authorization: "Bearer bearer-secret-123", "x-qa-token": "qa-secret-456" } }, "direct");
      app.log.info({ req: { headers: { authorization: "Bearer bearer-secret-123" } } }, "direct req");
    } finally {
      await app.close();
    }
    for (const secret of ["bearer-secret-123", "qa-secret-456", "query-secret-789"]) {
      assert.ok(!logs.text.includes(secret), `log must not contain ${secret}`);
    }
    assert.ok(logs.text.includes("[Redacted]"));
  });

  /** Guards the request line: real client IP from the configured header, and a capped, sanitized client version. */
  it("logs the real client IP and a sanitized, capped client version", async () => {
    const logs = new LogCapture();
    const app = await buildApp({
      config: testConfig({ clientIpHeader: "fly-client-ip" }),
      pool: db.pool,
      logStream: logs,
    });
    try {
      await app.inject({
        method: "GET",
        url: "/nope",
        remoteAddress: "172.16.0.9",
        headers: { "fly-client-ip": "203.0.113.7", "x-client-version": `1.2.3 <script>${"a".repeat(100)}` },
      });
      await app.inject({
        method: "GET",
        url: "/nope",
        remoteAddress: "172.16.0.9",
        headers: { "fly-client-ip": "not-an-ip" },
      });
    } finally {
      await app.close();
    }
    const requests = logs
      .lines()
      .map((line) => line["req"])
      .filter((req): req is Record<string, string> => typeof req === "object" && req !== null);
    const first = requests[0];
    assert.ok(first !== undefined);
    assert.equal(first["clientIp"], "203.0.113.7");
    assert.equal(first["clientVersion"], "1.2.3__script_aaaaaaaaaaaaaaaaaaaa".slice(0, 32));
    assert.equal(first["clientVersion"].length, 32);
    const second = requests.find((req) => req["clientIp"] === "172.16.0.9");
    assert.ok(second !== undefined, "an invalid header falls back to the socket address");
    assert.equal(second["clientVersion"], "-");
  });
});
