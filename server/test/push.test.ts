/** Covers push notifications (issue #57) against a real Postgres and a fake sender, so nothing touches the network: the device-token routes (authentication, own tokens only, uniqueness, the per-account cap, tokens never logged or returned), exactly one push per delivery to the recipient seat's devices only and none at send time or for the sender, the fixed generic payload, that a failing or slow push service never fails or delays a settle, that no push is sent while the game lock is held, the retry with backoff after a database error (#137), and the Firebase sender's request shape. */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { PushDispatcher } from "../src/push/dispatcher.ts";
import type { RetryScheduler, ScheduledRetry } from "../src/push/dispatcher.ts";
import {
  messageReceivedPush,
  NOTIFICATION_CHANNEL_ID,
  NOTIFICATION_TEXT,
  NOTIFICATION_TITLE,
} from "../src/push/notification.ts";
import type { PushNotification } from "../src/push/notification.ts";
import { FakePushSender, FirebasePushSender, parseServiceAccount } from "../src/push/sender.ts";
import type { FetchFn } from "../src/push/sender.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { lockGame } from "../src/world/settle.ts";
import { FLAT_GROUND, createTestDatabase, LogCapture, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const SECRET_BODY = "secret-battle-plan-body";
const A_TO_B_MS = 6 * 600_000;
/** The advisory lock seed `lockGame` uses; the test asks Postgres whether the game's lock is free. */
const LOCK_SEED = 7_424_002;

const token = (label: string): string => `${label}-token-0123456789abcdef`;

/**
 * Asks, from a separate connection, whether no settle holds the game's advisory lock right now. It tries the lock in
 * shared mode: a settle's exclusive lock still refuses it, but probes running at the same time do not refuse each other.
 * It cannot see a shared-mode holder of the lock; no code takes it shared today.
 */
async function lockIsFree(db: TestDatabase, gameId: string): Promise<boolean> {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{ free: boolean }>(
      "SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1::text, $2)) AS free",
      [gameId, LOCK_SEED],
    );
    await client.query("ROLLBACK");
    return result.rows[0]?.free === true;
  } finally {
    client.release();
  }
}

interface PendingRetry {
  run: () => void;
  delayMs: number;
  cancelled: boolean;
  fired: boolean;
}

/** A retry scheduler the test fires by hand, so no test waits on real time. */
class ManualScheduler implements RetryScheduler {
  readonly scheduled: PendingRetry[] = [];
  /** When set, called on each `schedule` call, after the retry is recorded. */
  onSchedule: (() => void) | null = null;

  schedule(run: () => void, delayMs: number): ScheduledRetry {
    const pending: PendingRetry = { run, delayMs, cancelled: false, fired: false };
    this.scheduled.push(pending);
    this.onSchedule?.();
    return {
      cancel: (): void => {
        pending.cancelled = true;
      },
    };
  }

  /** Retries scheduled and neither cancelled nor fired. */
  live(): PendingRetry[] {
    return this.scheduled.filter((retry) => !retry.cancelled && !retry.fired);
  }

  /** Fires the one live retry; fails the test if there is not exactly one. */
  async fireOnly(): Promise<void> {
    const live = this.live();
    assert.equal(live.length, 1);
    const retry = live[0] as PendingRetry;
    retry.fired = true;
    retry.run();
    await Promise.resolve();
  }
}

describe("push notifications", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let sender: FakePushSender;
  let push: PushDispatcher;
  let logs: LogCapture;
  let gameId: string;
  const names = ["Alice", "Bob", "Cy"];
  const tokens: string[] = [];
  const accountIds: string[] = [];

  async function call(
    method: "GET" | "POST" | "DELETE",
    url: string,
    auth: string | null,
    payload?: unknown,
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method,
      url,
      headers: auth === null ? {} : { authorization: `Bearer ${auth}` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }
  const register = (auth: string | null, deviceToken: string, platform = "android"): Promise<LightMyRequestResponse> =>
    call("POST", "/devices", auth, { token: deviceToken, platform });
  const send = (from: number, to: number): Promise<LightMyRequestResponse> =>
    call("POST", `/games/${gameId}/messages`, tokens[from] as string, {
      toSeat: to,
      body: SECRET_BODY,
      idempotencyKey: randomUUID(),
    });
  const view = (seat: number): Promise<LightMyRequestResponse> => call("GET", `/games/${gameId}/view`, tokens[seat] as string);
  async function deviceRows(): Promise<{ token: string; account_id: string }[]> {
    return (await db.pool.query<{ token: string; account_id: string }>("SELECT token, account_id FROM device_tokens ORDER BY token")).rows;
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    logs = new LogCapture();
    sender = new FakePushSender();
    push = new PushDispatcher(db.pool, sender, {
      warn: (fields, message): void => {
        logs.write(`${JSON.stringify({ ...fields, msg: message })}\n`);
      },
    });
    app = await buildApp({ config: testConfig(), pool: db.pool, wall, push, logStream: logs });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset: FLAT_GROUND });
    tokens.length = 0;
    accountIds.length = 0;
    for (const [index, name] of names.entries()) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      accountIds.push(registered.account_id);
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId,
        index,
        registered.account_id,
      ]);
    }
  });
  afterEach(async () => {
    await push.stop();
    await app.close();
    await db.close();
  });

  describe("device token routes", () => {
    /** Guards authentication: registering or removing a token without a valid bearer token is a 401 and stores nothing. */
    it("requires authentication", async () => {
      assert.equal((await register(null, token("a"))).statusCode, 401);
      assert.equal((await call("DELETE", "/devices", null, { token: token("a") })).statusCode, 401);
      assert.equal((await register("not-a-token", token("a"))).statusCode, 401);
      assert.deepEqual(await deviceRows(), []);
    });

    /** Guards registering and removing: a token is stored for the caller (replies 204 with no body, so no token is ever returned) and removed again, and registering twice stores one row. */
    it("registers and removes the caller's token", async () => {
      const first = await register(tokens[0] as string, token("a"));
      assert.equal(first.statusCode, 204);
      assert.equal(first.body, "");
      assert.equal((await register(tokens[0] as string, token("a"))).statusCode, 204);
      assert.deepEqual(await deviceRows(), [{ token: token("a"), account_id: accountIds[0] }]);
      const removed = await call("DELETE", "/devices", tokens[0] as string, { token: token("a") });
      assert.equal(removed.statusCode, 204);
      assert.deepEqual(await deviceRows(), []);
    });

    /** Guards ownership: another account cannot remove a token it does not own, and the reply is identical to removing an unknown token, so nothing about other accounts leaks. */
    it("removes only the caller's own tokens", async () => {
      await register(tokens[0] as string, token("a"));
      const stolen = await call("DELETE", "/devices", tokens[1] as string, { token: token("a") });
      const unknown = await call("DELETE", "/devices", tokens[1] as string, { token: token("nobody") });
      assert.equal(stolen.statusCode, unknown.statusCode);
      assert.equal(stolen.body, unknown.body);
      assert.deepEqual(await deviceRows(), [{ token: token("a"), account_id: accountIds[0] }]);
    });

    /** Guards uniqueness: a token is one row; registering it from a second account moves it there, so a phone that signs in as someone else stops buzzing for the first account. */
    it("keeps a token unique and moves it to the account that registers it last", async () => {
      await register(tokens[0] as string, token("shared"));
      await register(tokens[1] as string, token("shared"));
      assert.deepEqual(await deviceRows(), [{ token: token("shared"), account_id: accountIds[1] }]);
    });

    /** Guards the per-account cap: one account holds at most 10 tokens, and the newest registration survives. */
    it("caps the devices per account, dropping the oldest", async () => {
      for (let n = 0; n < 12; n += 1) {
        await register(tokens[0] as string, token(`d${String(n).padStart(2, "0")}`));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const rows = await deviceRows();
      assert.equal(rows.length, 10);
      assert.ok(rows.some((row) => row.token === token(`d${String(11).padStart(2, "0")}`)));
      assert.ok(!rows.some((row) => row.token === token("d00")));
    });

    /** Guards the cap against a re-registration: registering a token again makes it the newest, so the next new device drops the one that is now oldest, not the one that just registered. Ages are set in the database, so no timing is involved. */
    it("treats a re-registered token as the newest under the cap", async () => {
      const auth = tokens[0] as string;
      const device = (n: number): string => token(`d${String(n).padStart(2, "0")}`);
      for (let n = 0; n < 10; n += 1) {
        await register(auth, device(n));
        await db.pool.query("UPDATE device_tokens SET created_at = now() - make_interval(hours => $2) WHERE token = $1", [device(n), 10 - n]);
      }
      assert.equal((await register(auth, device(0))).statusCode, 204);
      assert.equal((await register(auth, device(10))).statusCode, 204);
      assert.deepEqual(
        (await deviceRows()).map((row) => row.token),
        [0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(device),
      );
    });

    /** Guards validation: a missing, malformed or oversized token, or a platform other than android, is a 400 and stores nothing. */
    it("rejects bad input", async () => {
      const auth = tokens[0] as string;
      assert.equal((await call("POST", "/devices", auth, { platform: "android" })).statusCode, 400);
      assert.equal((await register(auth, "short")).statusCode, 400);
      assert.equal((await register(auth, "has spaces and !! symbols")).statusCode, 400);
      assert.equal((await register(auth, "a".repeat(4097))).statusCode, 400);
      assert.equal((await register(auth, token("a"), "ios")).statusCode, 400);
      assert.equal((await call("DELETE", "/devices", auth, {})).statusCode, 400);
      assert.deepEqual(await deviceRows(), []);
    });

    /** Guards that a device token never reaches the logs, on success, on a rejected request, or on removal. */
    it("never logs a device token", async () => {
      const secret = token("very-secret");
      await register(tokens[0] as string, secret);
      await register(tokens[0] as string, secret, "ios");
      await call("DELETE", "/devices", tokens[0] as string, { token: secret });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(logs.text.length > 0);
      assert.ok(!logs.text.includes(secret));
    });
  });

  describe("push on delivery", () => {
    beforeEach(async () => {
      // Alice (seat 0) has one device, Bob (seat 1) two, Cy (seat 2) one.
      await register(tokens[0] as string, token("alice-phone"));
      await register(tokens[1] as string, token("bob-phone"));
      await register(tokens[1] as string, token("bob-tablet"));
      await register(tokens[2] as string, token("cy-phone"));
    });

    /** Guards "received, not sent": sending a message pushes nothing, and nothing is pushed while the bearer is still travelling. */
    it("sends nothing at send time or while the bearer travels", async () => {
      assert.equal((await send(0, 1)).statusCode, 200);
      await push.idle();
      assert.deepEqual(sender.sent, []);
      wall.advance(A_TO_B_MS - 1);
      await view(1);
      await push.idle();
      assert.deepEqual(sender.sent, []);
    });

    /** Guards the core behaviour: when the bearer arrives, exactly one push goes to each of the recipient's devices and none to the sender's or any other seat's devices. */
    it("pushes once to each of the recipient seat's devices and to nobody else", async () => {
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      await view(1);
      await push.idle();
      assert.deepEqual(sender.sent.map((entry) => entry.token).sort(), [token("bob-phone"), token("bob-tablet")]);
    });

    /** Guards at-most-once per delivery: repeated settles, repeated reads by either seat, and a later notify with an empty outbox add no further push. (The outbox insert's ON CONFLICT is defence in depth: a delivery event runs once, so no test reaches a second insert for one message.) */
    it("pushes exactly once per delivery and device however often the game settles", async () => {
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      for (const seat of [1, 0, 1, 2, 1]) {
        await view(seat);
      }
      await push.idle();
      wall.advance(A_TO_B_MS);
      await view(0);
      await view(1);
      await push.idle();
      assert.equal(sender.sent.length, 2);
      push.notify();
      await push.idle();
      assert.equal(sender.sent.length, 2);
    });

    /** Guards one push per delivery for two messages: each delivery gets its own push to each device, no more. */
    it("pushes once for each of two deliveries", async () => {
      await send(0, 1);
      await send(2, 1);
      wall.advance(A_TO_B_MS);
      await view(1);
      await push.idle();
      assert.equal(sender.sent.length, 4);
    });

    /** Guards the hidden-information filter: the notification is exactly the fixed generic payload plus the game id, and the message body, sender name, account ids and seat numbers appear nowhere in what is sent. */
    it("sends only the fixed generic payload", async () => {
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      await view(1);
      await push.idle();
      const expected: PushNotification = {
        title: NOTIFICATION_TITLE,
        body: NOTIFICATION_TEXT,
        channelId: NOTIFICATION_CHANNEL_ID,
        data: { type: "message_received", game_id: gameId },
      };
      for (const entry of sender.sent) {
        assert.deepEqual(entry.notification, expected);
        const text = JSON.stringify(entry.notification);
        for (const secret of [SECRET_BODY, "Alice", "Bob", "Cy", ...accountIds]) {
          assert.ok(!text.includes(secret), `${secret} must not be in the payload`);
        }
      }
      assert.equal(NOTIFICATION_TEXT, "A message has arrived");
      assert.deepEqual(Object.keys(messageReceivedPush(gameId)).sort(), ["body", "channelId", "data", "title"]);
      assert.deepEqual(Object.keys(messageReceivedPush(gameId).data).sort(), ["game_id", "type"]);
    });

    /** Guards best effort: a push service that always fails never fails the settle, the message is still delivered, and the log line carries no device token. */
    it("does not fail the settle when the push service fails", async () => {
      sender.failWith = new Error("FCM send failed with status 500");
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      const response = await view(1);
      assert.equal(response.statusCode, 200);
      await push.idle();
      assert.equal(sender.sent.length, 2);
      const delivered = await db.pool.query("SELECT 1 FROM messages WHERE delivered_at IS NOT NULL");
      assert.equal(delivered.rowCount, 1);
      assert.ok(logs.text.includes("push send failed"));
      assert.ok(!logs.text.includes(token("bob-phone")));
    });

    /** Guards "a slow push service never delays a settle": with the sender stalled, the settle that delivered the message returns at once and the push is sent only after the service answers. */
    it("does not wait for a slow push service", async () => {
      let release: () => void = () => {};
      sender.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      const response = await view(1);
      assert.equal(response.statusCode, 200);
      const body = response.json<{ messages: unknown[] }>();
      assert.ok(Array.isArray(body.messages));
      release();
      await push.idle();
      assert.equal(sender.sent.length, 2);
    });

    /** Guards the lock probe the next test relies on (#311): another probe holding the lock does not make it report "held", and the lock a settle takes (`lockGame`) does. */
    it("probes the game lock without blocking other probes", async () => {
      const holder = await db.pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, $2))", [gameId, LOCK_SEED]);
        assert.equal(await lockIsFree(db, gameId), true);
        await holder.query("ROLLBACK");
        await holder.query("BEGIN");
        await lockGame(holder, gameId);
        assert.equal(await lockIsFree(db, gameId), false);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });

    /** Guards "no network call while the per-game advisory lock is held": while every push is being sent, the shared probe is not refused, so no settle holds the game's lock. */
    it("holds no game lock while sending", async () => {
      const lockStates: boolean[] = [];
      const probing = new FakePushSender();
      const original = probing.send.bind(probing);
      probing.send = async (deviceToken: string, notification: PushNotification): Promise<void> => {
        lockStates.push(await lockIsFree(db, gameId));
        await original(deviceToken, notification);
      };
      const probe = new PushDispatcher(db.pool, probing, { warn: (): void => {} });
      const probeApp = await buildApp({ config: testConfig(), pool: db.pool, wall, push: probe });
      try {
        await send(0, 1);
        wall.advance(A_TO_B_MS);
        await probeApp.inject({ method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[1] as string}` } });
        await probe.idle();
        assert.deepEqual(lockStates, [true, true]);
      } finally {
        await probe.stop();
        await probeApp.close();
      }
    });

    /** Guards that the outbox row is written by the delivery itself and cleared by the dispatcher: after a delivery with no dispatcher attached the row waits, and a later notify sends it once. */
    it("keeps the push queued until a dispatcher sends it", async () => {
      const quiet = await buildApp({ config: testConfig(), pool: db.pool, wall });
      try {
        await send(0, 1);
        wall.advance(A_TO_B_MS);
        await quiet.inject({ method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[1] as string}` } });
        const queued = await db.pool.query("SELECT recipient_seat FROM push_outbox");
        assert.deepEqual(queued.rows, [{ recipient_seat: 1 }]);
        assert.equal(sender.sent.length, 0);
        push.notify();
        await push.idle();
        assert.equal(sender.sent.length, 2);
        assert.equal((await db.pool.query("SELECT 1 FROM push_outbox")).rowCount, 0);
      } finally {
        await quiet.close();
      }
    });

    /** Guards the dispatcher's re-run flag: a notify that arrives while a drain is finishing (its last claim came back empty but it has not yet stopped) is not lost, so a delivery queued at that moment is still sent. */
    it("sends a delivery queued while a drain is finishing", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reachedEmpty: () => void = () => {};
      const atEmpty = new Promise<void>((resolve) => {
        reachedEmpty = resolve;
      });
      let armed = true;
      const slowPool = new Proxy(db.pool, {
        get(target, property, receiver): unknown {
          if (property !== "query") {
            return Reflect.get(target, property, receiver);
          }
          return async (...args: unknown[]): Promise<{ rowCount: number | null; command: string }> => {
            const run = target.query.bind(target) as unknown as (...a: unknown[]) => Promise<{ rowCount: number | null; command: string }>;
            const result = await run(...args);
            if (armed && result.command === "DELETE" && result.rowCount === 0) {
              armed = false;
              reachedEmpty();
              await gate;
            }
            return result;
          };
        },
      });
      const slowSender = new FakePushSender();
      const slow = new PushDispatcher(slowPool, slowSender, { warn: (): void => {} });
      const quiet = await buildApp({ config: testConfig(), pool: db.pool, wall });
      const quietView = (): Promise<LightMyRequestResponse> =>
        quiet.inject({ method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[1] as string}` } });
      try {
        await send(0, 1);
        wall.advance(A_TO_B_MS);
        await quietView();
        slow.notify();
        await atEmpty;
        assert.equal(slowSender.sent.length, 2);
        await send(2, 1);
        wall.advance(A_TO_B_MS);
        await quietView();
        slow.notify();
        release();
        await slow.idle();
        assert.equal(slowSender.sent.length, 4);
      } finally {
        release();
        await slow.stop();
        await quiet.close();
      }
    });

    /** Queues two deliveries to seat 1 (from seats 0 and 2, each has one bearer) with no dispatcher attached, so the rows wait in the outbox. */
    async function queueDeliveries(): Promise<void> {
      const quiet = await buildApp({ config: testConfig(), pool: db.pool, wall });
      try {
        for (const from of [0, 2]) {
          assert.equal((await send(from, 1)).statusCode, 200);
        }
        wall.advance(A_TO_B_MS);
        await quiet.inject({ method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[1] as string}` } });
      } finally {
        await quiet.close();
      }
    }

    /** Wraps the test pool so the next `failures` queries containing `match` reject (calling `onFail` first), and counts every query. */
    function flakyPool(
      match: string,
      failures: number,
      onFail: () => void = (): void => {},
    ): { pool: typeof db.pool; failuresLeft: () => number; setFailures: (n: number) => void; queries: () => number } {
      let left = failures;
      let count = 0;
      const pool = new Proxy(db.pool, {
        get(target, property, receiver): unknown {
          if (property !== "query") {
            return Reflect.get(target, property, receiver);
          }
          return (...args: unknown[]): Promise<unknown> => {
            count += 1;
            const run = target.query.bind(target) as unknown as (...a: unknown[]) => Promise<unknown>;
            if (left > 0 && typeof args[0] === "string" && args[0].includes(match)) {
              left -= 1;
              // Fails after an await, as a real query does, so the dispatcher is already running when `onFail` acts.
              return Promise.resolve().then(() => {
                onFail();
                throw new Error("connection lost");
              });
            }
            return run(...args);
          };
        },
      });
      return {
        pool,
        failuresLeft: (): number => left,
        setFailures: (n: number): void => {
          left = n;
        },
        queries: (): number => count,
      };
    }
    const CLAIM = "DELETE FROM push_outbox";
    const TOKEN_LOOKUP = "FROM seats s JOIN device_tokens";
    const outboxRows = async (): Promise<number | null> => (await db.pool.query("SELECT 1 FROM push_outbox")).rowCount;

    /** Guards RI1 (#126) and RI5 (#137): a database error while sending one claimed row loses only that row (at-most-once, never resent), and the retry timer sends the row behind it with no further notify, each device once. */
    it("keeps the rest of the queue when a database error hits one send", async () => {
      await queueDeliveries();
      const flaky = flakyPool(TOKEN_LOOKUP, 1);
      const scheduler = new ManualScheduler();
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { scheduler });
      try {
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 0);
        assert.equal(await outboxRows(), 1);
        await scheduler.fireOnly();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 2);
        assert.equal(await outboxRows(), 0);
        assert.equal(scheduler.live().length, 0);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards RI5 (#137): after a failed claim the dispatcher schedules a retry by itself, 1 s by default, and the retry empties the queue without any new notify; each delivery reaches each device exactly once. */
    it("retries a failed claim on its own and drains the queue", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 1);
      const scheduler = new ManualScheduler();
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { scheduler });
      try {
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 0);
        assert.equal(await outboxRows(), 2);
        assert.deepEqual(
          scheduler.live().map((retry) => retry.delayMs),
          [1_000],
        );
        await scheduler.fireOnly();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 4);
        assert.deepEqual(sender.sent.map((entry) => entry.token).sort(), [
          token("bob-phone"),
          token("bob-phone"),
          token("bob-tablet"),
          token("bob-tablet"),
        ]);
        assert.equal(await outboxRows(), 0);
        assert.equal(scheduler.live().length, 0);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards RI5 (#137): the retry delay starts at 1 s, doubles per failure, stops at the 60 s cap and keeps retrying there; each failure logs one warning with the attempt number and next delay and no token; a clean pass resets the delay to 1 s. */
    it("backs off to the cap, logs each failure without a token and resets after a success", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 8);
      const scheduler = new ManualScheduler();
      const warnings: Record<string, unknown>[] = [];
      const log = {
        warn: (fields: Record<string, unknown>, message: string): void => {
          warnings.push({ ...fields, msg: message });
        },
      };
      const dispatcher = new PushDispatcher(flaky.pool, sender, log, { scheduler });
      try {
        const delays: number[] = [];
        dispatcher.notify();
        await dispatcher.idle();
        while (flaky.failuresLeft() > 0) {
          delays.push((scheduler.live()[0] as PendingRetry).delayMs);
          await scheduler.fireOnly();
          await dispatcher.idle();
        }
        delays.push((scheduler.live()[0] as PendingRetry).delayMs);
        assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
        assert.deepEqual(
          warnings.map((warning) => [warning.msg, warning.attempt, warning.retryInMs, warning.err]),
          delays.map((delay, index) => ["push dispatch failed", index + 1, delay, "connection lost"]),
        );
        assert.ok(!JSON.stringify(warnings).includes("-token-"));
        await scheduler.fireOnly();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 4);
        assert.equal(scheduler.live().length, 0);
        flaky.setFailures(1);
        dispatcher.notify();
        await dispatcher.idle();
        assert.deepEqual(
          scheduler.live().map((retry) => retry.delayMs),
          [1_000],
        );
        assert.equal(warnings.at(-1)?.attempt, 1);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards RI5 (#137): a notify while a retry waits cancels the timer and drains at once; the delay keeps growing until a pass succeeds (a notify alone does not reset it), and the success leaves no timer behind. */
    it("cancels a waiting retry when a notify arrives and drains at once", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 2);
      const scheduler = new ManualScheduler();
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { scheduler });
      try {
        dispatcher.notify();
        await dispatcher.idle();
        const first = scheduler.live()[0] as PendingRetry;
        assert.equal(first.delayMs, 1_000);
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(first.cancelled, true);
        assert.deepEqual(
          scheduler.live().map((retry) => retry.delayMs),
          [2_000],
        );
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 4);
        assert.equal(await outboxRows(), 0);
        assert.equal(scheduler.live().length, 0);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards RI5 (#137): `stop()` cancels a waiting retry; even if the timer fired anyway, a stopped dispatcher runs no query, so the queued rows wait for the next start. */
    it("cancels a waiting retry on stop and runs nothing after", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 1);
      const scheduler = new ManualScheduler();
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { scheduler });
      dispatcher.notify();
      await dispatcher.idle();
      const pending = scheduler.live()[0] as PendingRetry;
      await dispatcher.stop();
      assert.equal(pending.cancelled, true);
      const before = flaky.queries();
      pending.run();
      await dispatcher.idle();
      assert.equal(flaky.queries(), before);
      assert.equal(sender.sent.length, 0);
      assert.equal(await outboxRows(), 2);
    });

    /** Guards RI5 (#137) with real timers: the default scheduler fires the retries by itself and the queue drains with no further notify. */
    it("retries on a real timer", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 2);
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { retryFirstMs: 5, retryCapMs: 20 });
      try {
        dispatcher.notify();
        const deadline = Date.now() + 5_000;
        while ((await outboxRows()) !== 0 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await dispatcher.idle();
        assert.equal(await outboxRows(), 0);
        assert.equal(sender.sent.length, 4);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards review finding 1 on PR #163: a notify that lands after a failed pass has scheduled its retry but before the drain has finished (it cancels that retry and sets the re-run flag) still leads to a drain, so the queue never stalls. */
    it("drains when a notify lands between scheduling a retry and the drain finishing", async () => {
      await queueDeliveries();
      const flaky = flakyPool(CLAIM, 1);
      const scheduler = new ManualScheduler();
      const dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (): void => {} }, { scheduler });
      scheduler.onSchedule = (): void => {
        scheduler.onSchedule = null;
        queueMicrotask(() => {
          dispatcher.notify();
        });
      };
      try {
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(await outboxRows(), 0);
        assert.equal(sender.sent.length, 4);
        assert.equal(scheduler.live().length, 0);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards review findings 2 and 3 on PR #163: a notify during a failing pass re-runs the drain at once; when the re-run succeeds everything is sent and no retry is left, and the warning names no retry delay because none is waited. */
    it("re-runs at once after a notify during a failing pass and leaves no retry", async () => {
      await queueDeliveries();
      const scheduler = new ManualScheduler();
      const warnings: Record<string, unknown>[] = [];
      let dispatcher: PushDispatcher | null = null;
      const flaky = flakyPool(CLAIM, 1, () => {
        dispatcher?.notify();
      });
      dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (fields): void => void warnings.push(fields) }, { scheduler });
      try {
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 4);
        assert.equal(await outboxRows(), 0);
        assert.equal(scheduler.scheduled.length, 0);
        assert.deepEqual(warnings, [{ err: "connection lost", attempt: 1 }]);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards review findings 2 and 3 on PR #163: when the immediate re-run after a notify also fails, one retry waits at the second delay (2 s, attempt 2); only that warning names a retry delay. */
    it("schedules one retry at the second delay when the re-run also fails", async () => {
      await queueDeliveries();
      const scheduler = new ManualScheduler();
      const warnings: Record<string, unknown>[] = [];
      let dispatcher: PushDispatcher | null = null;
      let notified = false;
      const flaky = flakyPool(CLAIM, 2, () => {
        if (!notified) {
          notified = true;
          dispatcher?.notify();
        }
      });
      dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (fields): void => void warnings.push(fields) }, { scheduler });
      try {
        dispatcher.notify();
        await dispatcher.idle();
        assert.equal(sender.sent.length, 0);
        assert.deepEqual(
          scheduler.live().map((retry) => retry.delayMs),
          [2_000],
        );
        assert.equal(scheduler.scheduled.length, 1);
        assert.deepEqual(warnings, [
          { err: "connection lost", attempt: 1 },
          { err: "connection lost", attempt: 2, retryInMs: 2_000 },
        ]);
      } finally {
        await dispatcher.stop();
      }
    });

    /** Guards review finding 3 on PR #163: a pass that fails while the dispatcher is stopping logs no retry delay and schedules no retry. */
    it("logs no retry delay and schedules none when a pass fails during stop", async () => {
      await queueDeliveries();
      const scheduler = new ManualScheduler();
      const warnings: Record<string, unknown>[] = [];
      let dispatcher: PushDispatcher | null = null;
      let stopping: Promise<void> = Promise.resolve();
      const flaky = flakyPool(CLAIM, 1, () => {
        if (dispatcher !== null) {
          stopping = dispatcher.stop();
        }
      });
      dispatcher = new PushDispatcher(flaky.pool, sender, { warn: (fields): void => void warnings.push(fields) }, { scheduler });
      dispatcher.notify();
      await dispatcher.idle();
      await stopping;
      assert.equal(scheduler.scheduled.length, 0);
      assert.deepEqual(warnings, [{ err: "connection lost", attempt: 1 }]);
    });

    /** Guards review finding 4 on PR #163: the retry delays must be whole milliseconds from 1 to 2147483647 with first <= cap; anything else throws in the constructor, and the bounds themselves are accepted. */
    it("rejects retry delays a timer cannot wait", () => {
      const build = (options: { retryFirstMs?: number; retryCapMs?: number }): PushDispatcher =>
        new PushDispatcher(db.pool, sender, { warn: (): void => {} }, options);
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
        assert.throws(() => build({ retryFirstMs: bad, retryCapMs: 2_147_483_647 }), RangeError, `retryFirstMs ${bad.toString()}`);
        assert.throws(() => build({ retryFirstMs: 1, retryCapMs: bad }), RangeError, `retryCapMs ${bad.toString()}`);
      }
      assert.throws(() => build({ retryFirstMs: 120_000 }), RangeError);
      assert.throws(() => build({ retryFirstMs: 20, retryCapMs: 10 }), RangeError);
      build({ retryFirstMs: 1, retryCapMs: 1 });
      build({ retryFirstMs: 1, retryCapMs: 2_147_483_647 });
      build({ retryFirstMs: 2_147_483_647, retryCapMs: 2_147_483_647 });
    });

    /** Guards RI1 (#126): `stop()` waits only for the row being sent, not a whole batch; rows still queued stay for the next start. */
    it("stops after the row being sent instead of draining the queue", async () => {
      await queueDeliveries();
      let release: () => void = () => {};
      sender.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      push.notify();
      while (sender.sent.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const stopping = push.stop();
      release();
      await stopping;
      assert.equal(sender.sent.length, 2);
      assert.equal((await db.pool.query("SELECT 1 FROM push_outbox")).rowCount, 1);
    });

    /** Guards that a seat with no registered device is simply skipped: the delivery settles and nothing is sent. */
    it("sends nothing when the recipient has no device", async () => {
      await db.pool.query("DELETE FROM device_tokens WHERE account_id = $1", [accountIds[1]]);
      await send(0, 1);
      wall.advance(A_TO_B_MS);
      await view(1);
      await push.idle();
      assert.deepEqual(sender.sent, []);
    });
  });

  describe("device route rate limit", () => {
    /** Guards the write budget on /devices (docs/push.md): with a limit of 2 writes per minute per account, the third POST or DELETE is a 429, and another account is unaffected. */
    it("limits device writes per account", async () => {
      const limited = await buildApp({ config: testConfig({ rateLimitEnabled: true, accountWriteRateLimit: 2 }), pool: db.pool, wall });
      try {
        const write = (method: "POST" | "DELETE", auth: string, label: string): Promise<LightMyRequestResponse> =>
          limited.inject({
            method,
            url: "/devices",
            headers: { authorization: `Bearer ${auth}` },
            payload: { token: token(label), platform: "android" },
          });
        const [alice, bob] = tokens as [string, string];
        assert.equal((await write("POST", alice, "a")).statusCode, 204);
        assert.equal((await write("DELETE", alice, "a")).statusCode, 204);
        const over = await write("POST", alice, "a");
        assert.equal(over.statusCode, 429);
        assert.equal(over.json<{ error: { code: string } }>().error.code, "rate_limited");
        assert.equal((await write("POST", bob, "b")).statusCode, 204);
      } finally {
        await limited.close();
      }
    });
  });

  describe("Firebase sender", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const account = {
      client_email: "push@example-project.iam.gserviceaccount.com",
      private_key: privateKey,
      project_id: "example-project",
      token_uri: "https://oauth2.example.test/token",
    };

    interface Call {
      url: string;
      body: string;
      authorization: string | undefined;
    }

    function fakeFetch(calls: Call[], status = 200): FetchFn {
      return (url, init) => {
        calls.push({ url, body: init.body, authorization: init.headers["authorization"] });
        const ok = status >= 200 && status < 300;
        return Promise.resolve({ ok, status, json: () => Promise.resolve({ access_token: "access-1", expires_in: 3600 }) });
      };
    }

    /** Guards the FCM request: the message body is exactly the fixed generic notification and tap data for one device token, sent with the high-priority android channel, and the access token is fetched once and reused. */
    it("sends the generic payload through FCM HTTP v1", async () => {
      const calls: Call[] = [];
      const firebase = new FirebasePushSender(account, fakeFetch(calls));
      await firebase.send(token("bob-phone"), messageReceivedPush(gameId));
      await firebase.send(token("bob-tablet"), messageReceivedPush(gameId));
      assert.equal(calls.length, 3);
      const first = calls[0] as Call;
      const second = calls[1] as Call;
      assert.equal(first.url, account.token_uri);
      assert.ok(first.body.includes("grant_type="));
      assert.equal(second.url, "https://fcm.googleapis.com/v1/projects/example-project/messages:send");
      assert.equal(second.authorization, "Bearer access-1");
      assert.deepEqual(JSON.parse(second.body), {
        message: {
          token: token("bob-phone"),
          notification: { title: NOTIFICATION_TITLE, body: NOTIFICATION_TEXT },
          data: { type: "message_received", game_id: gameId },
          android: { priority: "HIGH", notification: { channel_id: NOTIFICATION_CHANNEL_ID } },
        },
      });
      assert.ok(!(second.body).includes(SECRET_BODY));
    });

    /** Guards the shared token request: several sends started together on a cold cache cause exactly one token request, and every message still goes out with that token. */
    it("fetches one access token for concurrent sends on a cold cache", async () => {
      const calls: Call[] = [];
      const firebase = new FirebasePushSender(account, fakeFetch(calls));
      await Promise.all([1, 2, 3, 4].map((n) => firebase.send(token(`d${String(n)}`), messageReceivedPush(gameId))));
      assert.equal(calls.filter((call) => call.url === account.token_uri).length, 1);
      const messages = calls.filter((call) => call.url !== account.token_uri);
      assert.equal(messages.length, 4);
      assert.ok(messages.every((call) => call.authorization === "Bearer access-1"));
    });

    /** Guards that a failed token fetch is not cached: concurrent sends all reject with the status-only error, and the next send fetches a fresh token and succeeds. */
    it("retries the token request after a failed one", async () => {
      const calls: Call[] = [];
      let tokenStatus = 500;
      const firebase = new FirebasePushSender(account, (url, init) => {
        calls.push({ url, body: init.body, authorization: init.headers["authorization"] });
        const ok = !url.includes("oauth2") || tokenStatus === 200;
        return Promise.resolve({ ok, status: ok ? 200 : tokenStatus, json: () => Promise.resolve({ access_token: "access-2", expires_in: 3600 }) });
      });
      const results = await Promise.allSettled([1, 2].map((n) => firebase.send(token(`d${String(n)}`), messageReceivedPush(gameId))));
      assert.deepEqual(results.map((result) => result.status), ["rejected", "rejected"]);
      assert.equal(calls.length, 1);
      tokenStatus = 200;
      await firebase.send(token("d3"), messageReceivedPush(gameId));
      assert.equal(calls.filter((call) => call.url === account.token_uri).length, 2);
      assert.equal((calls[2] as Call).authorization, "Bearer access-2");
    });

    /** Guards expiry: sharing applies only while a request is in flight; once it has succeeded and the clock passes the token's expiry, the next send fetches a new token instead of serving the old one. */
    it("fetches a new access token after the shared one expires", async () => {
      const calls: Call[] = [];
      let now = 1_000_000;
      const firebase = new FirebasePushSender(account, fakeFetch(calls), () => now);
      await Promise.all([1, 2].map((n) => firebase.send(token(`d${String(n)}`), messageReceivedPush(gameId))));
      await firebase.send(token("d3"), messageReceivedPush(gameId));
      assert.equal(calls.filter((call) => call.url === account.token_uri).length, 1);
      now += 3_600_000;
      await firebase.send(token("d4"), messageReceivedPush(gameId));
      assert.equal(calls.filter((call) => call.url === account.token_uri).length, 2);
    });

    /** Guards the error text: a failed FCM call rejects with the status only, never the device token or the response body. */
    it("rejects with a message that carries no token", async () => {
      const firebase = new FirebasePushSender(account, fakeFetch([], 404));
      await assert.rejects(
        () => firebase.send(token("bob-phone"), messageReceivedPush(gameId)),
        (error: Error) => error.message === "Firebase token request failed with status 404",
      );
      const messageStage = new FirebasePushSender(account, (url) =>
        Promise.resolve({
          ok: !url.includes("fcm"),
          status: 404,
          json: () => Promise.resolve({ access_token: "a", expires_in: 3600 }),
        }),
      );
      await assert.rejects(
        () => messageStage.send(token("bob-phone"), messageReceivedPush(gameId)),
        (error: Error) => error.message === "FCM send failed with status 404",
      );
    });

    /** Guards the service-account parser: valid files parse; bad JSON is refused without repeating the file text; a file missing client_email, private_key or project_id is refused; and no refusal repeats the key. */
    it("parses and validates the service-account file", () => {
      assert.equal(parseServiceAccount(JSON.stringify(account)).project_id, "example-project");
      assert.throws(() => parseServiceAccount("{not json"), /not valid JSON/);
      assert.throws(
        () => parseServiceAccount('{"private_key": "SECRET-KEY" oops'),
        (error: Error) => error.message === "The Firebase service-account file is not valid JSON",
      );
      for (const field of ["client_email", "private_key", "project_id"]) {
        assert.throws(() => parseServiceAccount(JSON.stringify({ ...account, [field]: undefined })), /needs client_email, private_key and project_id/, field);
      }
      assert.throws(() => parseServiceAccount(JSON.stringify({ private_key: "SECRET-KEY" })), (error: Error) => !error.message.includes("SECRET-KEY"));
    });
  });
});
