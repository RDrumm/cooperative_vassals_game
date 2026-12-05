/** Covers environment config parsing (defaults, strict numbers and booleans, every bad value reported together) and the `@types/node` major matching the pinned Node. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ConfigError, PUBLIC_DEV_QA_TOKEN, isLoopbackHost, parseConfig } from "../src/config.ts";

const GOOD = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

function problemsFor(env: Record<string, string>): readonly string[] {
  try {
    parseConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.problems;
  }
  assert.fail("expected parseConfig to throw");
}

describe("parseConfig", () => {
  /** Guards the defaults: QA off, rate limit on, port 3000, version "dev", no client IP header. */
  it("applies defaults when only DATABASE_URL is set", () => {
    const config = parseConfig(GOOD);
    assert.equal(config.port, 3000);
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.listensOnNetwork, false);
    assert.equal(config.buildVersion, "dev");
    assert.equal(config.clientIpHeader, null);
    assert.equal(config.qaEnabled, false);
    assert.equal(config.qaToken, null);
    assert.equal(config.rateLimitEnabled, true);
    assert.equal(config.registrationRateLimitPerHour, 10);
    assert.equal(config.accountsCap, 10_000);
    assert.equal(config.accountReadRateLimit, 120);
    assert.equal(config.accountWriteRateLimit, 60);
    assert.equal(config.fcmServiceAccountFile, null);
  });

  /** Guards the push setting: FCM_SERVICE_ACCOUNT_FILE is a path the server reads at startup, and empty means unset (pushes are dropped). */
  it("reads the Firebase service-account file path", () => {
    assert.equal(parseConfig({ ...GOOD, FCM_SERVICE_ACCOUNT_FILE: "/secrets/fcm.json" }).fcmServiceAccountFile, "/secrets/fcm.json");
    assert.equal(parseConfig({ ...GOOD, FCM_SERVICE_ACCOUNT_FILE: "" }).fcmServiceAccountFile, null);
  });

  /** Guards that the server listens on this machine only by default, and on the network only when LISTEN_HOST says so. */
  it("listens on loopback unless LISTEN_HOST is set to a network address", () => {
    assert.equal(parseConfig(GOOD).listensOnNetwork, false);
    for (const local of ["127.0.0.1", "127.1.2.3", "::1", "localhost"]) {
      assert.equal(parseConfig({ ...GOOD, LISTEN_HOST: local }).listensOnNetwork, false, local);
    }
    for (const open of ["0.0.0.0", "::", "192.168.1.20"]) {
      const config = parseConfig({ ...GOOD, LISTEN_HOST: open });
      assert.equal(config.host, open);
      assert.equal(config.listensOnNetwork, true, open);
    }
    assert.equal(isLoopbackHost("127.0.0.1.evil.example"), false);
  });

  /** Guards that LISTEN_HOST must be an IP address (or localhost), so a typo cannot silently bind somewhere odd. */
  it("rejects a bad LISTEN_HOST", () => {
    for (const bad of ["example.com", "192.168.1", "0.0.0.0:3000", "999.1.1.1"]) {
      assert.match(problemsFor({ ...GOOD, LISTEN_HOST: bad })[0] ?? "", /^LISTEN_HOST must be an IP address/, bad);
    }
  });

  /** Guards the LAN exposure fix: the QA API with the public dev token is refused while the server listens on the network. */
  it("refuses QA with the public token when listening on the network", () => {
    const qa = { QA_ENABLED: "true", QA_TOKEN: PUBLIC_DEV_QA_TOKEN };
    assert.equal(parseConfig({ ...GOOD, ...qa }).qaEnabled, true, "loopback keeps the local default working");
    for (const host of ["0.0.0.0", "::", "192.168.1.20"]) {
      assert.match(problemsFor({ ...GOOD, ...qa, LISTEN_HOST: host })[0] ?? "", /public local QA token/, host);
    }
    // A private token, or QA switched off, is fine on the network.
    assert.equal(parseConfig({ ...GOOD, LISTEN_HOST: "0.0.0.0", QA_ENABLED: "true", QA_TOKEN: "a-private-token-123" }).qaEnabled, true);
    assert.equal(parseConfig({ ...GOOD, LISTEN_HOST: "0.0.0.0", QA_ENABLED: "false", QA_TOKEN: PUBLIC_DEV_QA_TOKEN }).qaEnabled, false);
  });

  /** Guards that every setting is read from its variable and the IP header name is lower-cased. */
  it("reads every setting", () => {
    const config = parseConfig({
      ...GOOD,
      PORT: "8080",
      BUILD_VERSION: "abc123",
      CLIENT_IP_HEADER: "Fly-Client-IP",
      QA_ENABLED: "true",
      QA_TOKEN: "0123456789abcdef",
      RATE_LIMIT_ENABLED: "false",
      RATE_LIMIT_MAX: "5",
      REGISTRATION_RATE_LIMIT_PER_HOUR: "3",
      ACCOUNTS_CAP: "50",
      ACCOUNT_READ_RATE_LIMIT: "7",
      ACCOUNT_WRITE_RATE_LIMIT: "4",
    });
    assert.equal(config.port, 8080);
    assert.equal(config.buildVersion, "abc123");
    assert.equal(config.clientIpHeader, "fly-client-ip");
    assert.equal(config.qaEnabled, true);
    assert.equal(config.qaToken, "0123456789abcdef");
    assert.equal(config.rateLimitEnabled, false);
    assert.equal(config.rateLimitMax, 5);
    assert.equal(config.registrationRateLimitPerHour, 3);
    assert.equal(config.accountsCap, 50);
    assert.equal(config.accountReadRateLimit, 7);
    assert.equal(config.accountWriteRateLimit, 4);
  });

  /** Guards strict number parsing: partial, decimal, signed, exponent and out-of-range ports are all rejected. */
  it("rejects bad PORT values", () => {
    for (const bad of ["80abc", "3000.5", "-1", "1e3", "0", "65536", " 80", "0x50", "99999999999999999999"]) {
      const problems = problemsFor({ ...GOOD, PORT: bad });
      assert.equal(problems.length, 1, `PORT=${bad}`);
      assert.match(problems[0] ?? "", /^PORT must be a whole number/);
    }
  });

  /** Guards that a missing DATABASE_URL and a non-Postgres or malformed one are rejected. */
  it("rejects a missing or bad DATABASE_URL", () => {
    assert.deepEqual(problemsFor({}), ["DATABASE_URL is required"]);
    for (const bad of ["not a url", "mysql://u@h/db", "postgres://", "http://localhost"]) {
      const problems = problemsFor({ DATABASE_URL: bad });
      assert.match(problems[0] ?? "", /^DATABASE_URL must be/, bad);
    }
  });

  /** Guards that only the exact strings "true" and "false" are accepted for booleans. */
  it("rejects bad boolean values", () => {
    for (const bad of ["yes", "1", "TRUE", "on"]) {
      assert.match(problemsFor({ ...GOOD, QA_ENABLED: bad })[0] ?? "", /^QA_ENABLED must be/, bad);
      assert.match(problemsFor({ ...GOOD, RATE_LIMIT_ENABLED: bad })[0] ?? "", /^RATE_LIMIT_ENABLED must be/, bad);
    }
  });

  /** Guards that a QA token under 16 characters is refused at startup, while a short one is harmless when QA is off. */
  it("requires a QA_TOKEN of at least 16 characters", () => {
    assert.deepEqual(problemsFor({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "123456789012345" }), [
      "QA_TOKEN must be at least 16 characters",
    ]);
    assert.equal(parseConfig({ ...GOOD, QA_ENABLED: "false", QA_TOKEN: "short" }).qaEnabled, false);
    assert.equal(parseConfig({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "1234567890123456" }).qaEnabled, true);
  });

  /** Guards that QA_TOKEN is trimmed, and that an empty, whitespace-only or whitespace-containing token is refused when QA is on. */
  it("trims QA_TOKEN and refuses blank or spaced tokens", () => {
    assert.equal(parseConfig({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "  1234567890123456	 " }).qaToken, "1234567890123456");
    assert.deepEqual(problemsFor({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "     " }), [
      "QA_TOKEN is required when QA_ENABLED is true",
    ]);
    assert.deepEqual(problemsFor({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "1234567890 1234567890" }), [
      "QA_TOKEN must not contain whitespace",
    ]);
    assert.deepEqual(problemsFor({ ...GOOD, QA_ENABLED: "true", QA_TOKEN: "  short  " }), [
      "QA_TOKEN must be at least 16 characters",
    ]);
  });

  /** Guards that QA cannot be switched on without a token. */
  it("requires QA_TOKEN when QA_ENABLED is true", () => {
    assert.deepEqual(problemsFor({ ...GOOD, QA_ENABLED: "true" }), ["QA_TOKEN is required when QA_ENABLED is true"]);
  });

  /** Guards BUILD_VERSION and CLIENT_IP_HEADER character rules and the rate limit number. */
  it("rejects bad BUILD_VERSION, CLIENT_IP_HEADER and RATE_LIMIT_MAX", () => {
    assert.match(problemsFor({ ...GOOD, BUILD_VERSION: "bad version!" })[0] ?? "", /^BUILD_VERSION/);
    assert.match(problemsFor({ ...GOOD, BUILD_VERSION: "x".repeat(65) })[0] ?? "", /^BUILD_VERSION/);
    assert.match(problemsFor({ ...GOOD, CLIENT_IP_HEADER: "bad header:" })[0] ?? "", /^CLIENT_IP_HEADER/);
    assert.match(problemsFor({ ...GOOD, RATE_LIMIT_MAX: "0" })[0] ?? "", /^RATE_LIMIT_MAX/);
  });

  /** Guards the "all problems in one message" rule: several bad values yield one error naming each. */
  it("reports all problems in one message", () => {
    let message = "";
    try {
      parseConfig({ PORT: "abc", QA_ENABLED: "maybe", BUILD_VERSION: "!" });
    } catch (error) {
      assert.ok(error instanceof ConfigError);
      message = error.message;
      assert.equal(error.problems.length, 4);
    }
    for (const name of ["PORT", "DATABASE_URL", "BUILD_VERSION", "QA_ENABLED"]) {
      assert.ok(message.includes(name), `message names ${name}`);
    }
  });
});

describe("@types/node pin", () => {
  /** Guards that the type-check sees the Node major we run (#210): the declared and every locked @types/node major equals the major in .node-version, so an API from a newer Node major cannot type-check. */
  it("matches the major version in .node-version", () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
    const pinned = read("../../.node-version").trim().split(".")[0];
    const manifest = JSON.parse(read("../package.json")) as { devDependencies: Record<string, string> };
    assert.equal(/^[\^~]?(\d+)\./.exec(manifest.devDependencies["@types/node"] ?? "")?.[1], pinned, "package.json");
    const lock = JSON.parse(read("../package-lock.json")) as { packages: Record<string, { version: string }> };
    const locked = Object.entries(lock.packages).filter(([path]) => path.endsWith("node_modules/@types/node"));
    assert.ok(locked.length > 0, "no @types/node in package-lock.json");
    for (const [path, entry] of locked) assert.equal(entry.version.split(".")[0], pinned, path);
  });
});
