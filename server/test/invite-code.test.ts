/** Covers the invite code on its own (#302): its alphabet and length, how typed text is read, how it is encrypted and hashed, the failure counter and the two settings. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { ConfigError, parseConfig } from "../src/config.ts";
import { FailureLimiter } from "../src/failure-limiter.ts";
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  decryptCode,
  encryptCode,
  formatCode,
  generateCode,
  hashCode,
  normalizeCode,
} from "../src/world/invite-code.ts";

describe("invite codes", () => {
  /** Guards Must 4 and the designer's format: 8 characters of 32 without look-alikes, all of them used, no repeats in many draws. */
  it("draws 8 characters from 32 without look-alikes", () => {
    assert.equal(CODE_LENGTH, 8);
    assert.equal(new Set(CODE_ALPHABET).size, 32);
    assert.equal(/[01IO]/.test(CODE_ALPHABET), false);
    const codes = Array.from({ length: 2000 }, generateCode);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.every((code) => normalizeCode(code) === code));
    assert.deepEqual(new Set(codes.join("")), new Set(CODE_ALPHABET));
  });

  /** Guards typing: case, hyphens and spaces are ignored, and anything else is not a code. */
  it("reads a typed code", () => {
    assert.equal(formatCode("K7QM2XPA"), "K7QM-2XPA");
    assert.equal(normalizeCode(" k7qm - 2xpa "), "K7QM2XPA");
    for (const bad of ["K7QM2XP", "K7QM2XPAA", "K7QM2XP0", "K7QM_2XPA", "", `${" ".repeat(40)}K7QM2XPA`, 1, null]) {
      assert.equal(normalizeCode(bad), null, JSON.stringify(bad));
    }
  });

  /** Guards the storage rule: only the same key and game read the code back, and the hash depends on the key. */
  it("encrypts per game and hashes per key", () => {
    const key = randomBytes(32);
    const stored = encryptCode(key, "game-a", "K7QM2XPA");
    assert.equal(decryptCode(key, "game-a", stored), "K7QM2XPA");
    assert.equal(decryptCode(key, "game-b", stored), null);
    assert.equal(decryptCode(randomBytes(32), "game-a", stored), null);
    assert.equal(decryptCode(key, "game-a", stored.subarray(0, 10)), null);
    assert.notDeepEqual(encryptCode(key, "game-a", "K7QM2XPA"), stored);
    assert.deepEqual(hashCode(key, "K7QM2XPA"), hashCode(key, "K7QM2XPA"));
    assert.notDeepEqual(hashCode(randomBytes(32), "K7QM2XPA"), hashCode(key, "K7QM2XPA"));
  });

  /** Guards the failure counter: slots are taken up to the cap over every key, given back on request, and freed after the window. */
  it("counts failures per key and window", () => {
    const limiter = new FailureLimiter(2, 1000);
    const release = limiter.take(["a", "b"], 0);
    assert.ok(release !== null);
    release();
    assert.ok(limiter.take(["a"], 500) !== null);
    assert.ok(limiter.take(["a"], 500) !== null);
    assert.equal(limiter.take(["a"], 500), null);
    assert.equal(limiter.take(["b", "a"], 500), null);
    assert.ok(limiter.take(["b"], 500) !== null);
    assert.ok(limiter.take(["b"], 500) !== null);
    // The given-back slot at time 0 did not start the hour: the window of "a" starts at 500.
    assert.equal(limiter.take(["a"], 1499), null);
    assert.ok(limiter.take(["a"], 1500) !== null);
  });

  /** Guards the sweep: past 10 000 windows the expired ones are dropped and a full one that still runs is kept. */
  it("drops expired windows only", () => {
    const limiter = new FailureLimiter(1, 1000);
    for (let i = 0; i < 10_000; i += 1) {
      assert.ok(limiter.take([`old-${String(i)}`], 0) !== null);
    }
    assert.ok(limiter.take(["running"], 900) !== null);
    assert.equal(limiter.size, 10_001);
    assert.ok(limiter.take(["new"], 1000) !== null);
    assert.equal(limiter.size, 2);
    assert.equal(limiter.take(["running"], 1000), null);
  });

  /** Guards the settings: the key is optional, must be 32 bytes in base64, is never repeated in the error, and the cap has a default of 10. */
  it("reads INVITE_CODE_KEY and the failure cap", () => {
    const env = { DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" };
    const none = parseConfig(env);
    assert.equal(none.inviteCodeKey, null);
    assert.equal(none.claimFailureLimitPerHour, 10);
    const key = randomBytes(32);
    for (const encoded of [key.toString("base64"), key.toString("base64url")]) {
      assert.deepEqual(parseConfig({ ...env, INVITE_CODE_KEY: encoded }).inviteCodeKey, key);
    }
    assert.equal(parseConfig({ ...env, CLAIM_FAILURE_LIMIT_PER_HOUR: "3" }).claimFailureLimitPerHour, 3);
    for (const bad of [randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "not base64!!"]) {
      assert.throws(
        () => parseConfig({ ...env, INVITE_CODE_KEY: bad }),
        (error: unknown) => error instanceof ConfigError && !error.message.includes(bad),
      );
    }
  });
});
