/**
 * Covers the invite code of a running game and claiming a frozen seat with it (#302): who is the host and reads the
 * code, the handover and the new code, what the replacement inherits, every refusal, two claims at once, the limit on
 * failed codes and what a server without the key, or with a new one, does.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { DAY_MS } from "../src/world/inactivity.ts";
import { ensureCode } from "../src/world/invites.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { lockGame, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const QA_TOKEN = "q".repeat(40);
const CODE = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
const HOUR_MS = 3_600_000;
const NOT_FOUND = { status: 404, body: { error: { code: "invite_not_found", message: "That invite code does not work." } } };

interface Account {
  id: string;
  token: string;
}

interface Reply {
  status: number;
  body: unknown;
}

describe("claiming a frozen seat with an invite code", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let extra: FastifyInstance[];
  /** Seat 0, the host. */
  let alice: Account;
  /** Seat 1. */
  let bob: Account;
  /** Seat 2. */
  let carol: Account;
  /** In no seat. */
  let dave: Account;
  let erin: Account;
  let gameId: string;

  const qaConfig = (overrides: Partial<Config> = {}): Config =>
    testConfig({
      qaEnabled: true,
      qaToken: QA_TOKEN,
      qaRateLimit: 10_000,
      registrationRateLimitPerHour: 100,
      ...overrides,
    });

  async function start(overrides: Partial<Config> = {}): Promise<FastifyInstance> {
    const built = await buildApp({ config: qaConfig(overrides), pool: db.pool, wall });
    extra.push(built);
    return built;
  }

  async function register(name: string): Promise<Account> {
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
    const registered = response.json<{ account_id: string; token: string }>();
    return { id: registered.account_id, token: registered.token };
  }

  const auth = (account: Account): Record<string, string> => ({ authorization: `Bearer ${account.token}` });

  async function viewOf(account: Account, on: FastifyInstance = app): Promise<SeatView> {
    const response = await on.inject({ method: "GET", url: `/games/${gameId}/view`, headers: auth(account) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<SeatView>();
  }

  async function codeOf(account: Account): Promise<string> {
    const code = (await viewOf(account)).inviteCode;
    assert.ok(code !== null, "the host has a code");
    return code;
  }

  async function claim(
    account: Account,
    code: unknown,
    options: { key?: string; on?: FastifyInstance; ip?: string } = {},
  ): Promise<Reply> {
    const response = await (options.on ?? app).inject({
      method: "POST",
      url: "/claims",
      headers: { ...auth(account), ...(options.ip === undefined ? {} : { "x-client-ip": options.ip }) },
      payload: { code, idempotencyKey: options.key ?? randomUUID() },
    });
    return { status: response.statusCode, body: response.json<unknown>() };
  }

  const errorCode = (reply: Reply): string => (reply.body as { error: { code: string } }).error.code;

  async function qa(path: string, payload: Record<string, unknown> = {}): Promise<void> {
    const response = await app.inject({
      method: "POST",
      url: `/qa/games/${gameId}/${path}`,
      headers: { "x-qa-token": QA_TOKEN },
      payload,
    });
    assert.ok(response.statusCode < 300, response.body);
  }

  const kick = (seat: number): Promise<void> => qa(`seats/${String(seat)}/kick`);

  async function host(): Promise<number | null> {
    const found = await db.pool.query<{ host_seat: number | null }>(
      "SELECT host_seat FROM game_invites WHERE game_id = $1",
      [gameId],
    );
    return found.rows[0]?.host_seat ?? null;
  }

  async function holder(seat: number): Promise<string | null> {
    const found = await db.pool.query<{ account_id: string | null }>(
      "SELECT account_id FROM seats WHERE game_id = $1 AND index = $2",
      [gameId, seat],
    );
    return found.rows[0]?.account_id ?? null;
  }

  /**
   * Runs both claims so that they are certainly inside the claim together: the test holds the game lock until both wait
   * for it, so each has passed every check made before the lock.
   */
  async function together(first: () => Promise<Reply>, second: () => Promise<Reply>): Promise<[Reply, Reply]> {
    const holding = await db.pool.connect();
    try {
      await holding.query("BEGIN");
      await lockGame(holding, gameId);
      const replies = Promise.all([first(), second()]);
      for (let waiting = 0, tries = 0; waiting < 2; tries += 1) {
        assert.ok(tries < 500, "both claims reach the game lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
        const found = await holding.query<{ count: string }>(
          `SELECT count(*) AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
             AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1::text, $2)`,
          [gameId, 7_424_002],
        );
        waiting = Number(found.rows[0]?.count ?? 0);
      }
      await holding.query("COMMIT");
      return await replies;
    } finally {
      holding.release();
    }
  }

  /**
   * Holds up one claim: `block` runs in a transaction of the test's own, the claim starts, and once the claim is waiting
   * on that transaction `release` runs and it commits.
   */
  async function heldUp(
    block: (holding: pg.PoolClient) => Promise<unknown>,
    start: () => Promise<Reply>,
    release: (holding: pg.PoolClient) => Promise<unknown> = () => Promise.resolve(),
  ): Promise<Reply> {
    const holding = await db.pool.connect();
    try {
      await holding.query("BEGIN");
      await block(holding);
      const reply = start();
      for (let waiting = 0, tries = 0; waiting < 1; tries += 1) {
        assert.ok(tries < 500, "the claim reaches the block");
        await new Promise((resolve) => setTimeout(resolve, 10));
        // Inside a transaction the list of connections is otherwise the one of the first look.
        await holding.query("SELECT pg_stat_clear_snapshot()");
        const found = await holding.query<{ count: string }>(
          "SELECT count(*) AS count FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))",
        );
        waiting = Number(found.rows[0]?.count ?? 0);
      }
      await release(holding);
      await holding.query("COMMIT");
      return await reply;
    } finally {
      holding.release();
    }
  }

  async function newGame(accountIds: string[]): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, accountIds });
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    extra = [];
    app = await start();
    world = { pool: db.pool, wall, handlers: worldHandlers, inviteKey: qaConfig().inviteCodeKey };
    alice = await register("Alice");
    bob = await register("Bob");
    carol = await register("Carol");
    dave = await register("Dave");
    erin = await register("Erin");
    gameId = await newGame([alice.id, bob.id, carol.id]);
  });
  afterEach(async () => {
    for (const built of extra) {
      await built.close();
    }
    await db.close();
  });

  /** Guards Must 1: seat 0 is the host and reads a code that stays the same; no other seat's view carries it. Only the code is hidden: who is host follows from the frozen seats. */
  it("shows the code to the host seat only", async () => {
    const code = await codeOf(alice);
    assert.match(code, CODE);
    assert.equal(await codeOf(alice), code);
    assert.equal((await viewOf(alice)).isHost, true);
    for (const [seat, account] of [[1, bob], [2, carol]] as const) {
      const view = await viewOf(account);
      assert.deepEqual([view.isHost, view.inviteCode], [false, null]);
      assert.equal(JSON.stringify(view).includes(code), false);
      const asSeen = await loadView(world, gameId, seat, NO_PLAYER);
      assert.equal(asSeen?.inviteCode, null);
    }
  });

  /** Guards the storage rule: the database holds neither the code nor its bare form, only ciphertext and a keyed hash. */
  it("does not store the code in plain text", async () => {
    const code = await codeOf(alice);
    const row = await db.pool.query<{ code_encrypted: Buffer; code_hash: Buffer }>(
      "SELECT code_encrypted, code_hash FROM game_invites WHERE game_id = $1",
      [gameId],
    );
    const stored = row.rows[0];
    assert.ok(stored !== undefined);
    for (const form of [code, code.replace("-", "")]) {
      assert.equal(stored.code_encrypted.includes(form), false);
      assert.equal(stored.code_hash.includes(form), false);
    }
  });

  /** Guards the handover: the role goes to the lowest-numbered seat with a player, the code changes and the old one is refused while the new one works. */
  it("passes the host role on with a new code when the host's seat freezes", async () => {
    const old = await codeOf(alice);
    await kick(0);
    assert.equal(await host(), 1);
    const next = await codeOf(bob);
    assert.notEqual(next, old);
    assert.equal((await viewOf(carol)).inviteCode, null);
    assert.deepEqual(await claim(dave, old), NOT_FOUND);
    assert.equal((await claim(dave, next)).status, 200);
  });

  /** Guards "lowest-numbered seat with a player": a frozen seat below the host's successor is skipped, and a second handover replaces the code again. */
  it("skips frozen seats and replaces the code at every change of host", async () => {
    await kick(1);
    const first = await codeOf(alice);
    await kick(0);
    assert.equal(await host(), 2);
    assert.notEqual(await codeOf(carol), first);
    assert.deepEqual(await claim(dave, first), NOT_FOUND);
  });

  /** Guards a freeze that is not the host's: the host and the code stay. */
  it("keeps the code when another seat freezes", async () => {
    const code = await codeOf(alice);
    await kick(2);
    assert.equal(await host(), 0);
    assert.equal(await codeOf(alice), code);
  });

  /** Guards the inactivity path: an idle host is kicked by the settle and the role moves in the same transaction. */
  it("hands over when the host is kicked for inactivity", async () => {
    const old = await codeOf(alice);
    wall.advance((DEFAULT_RULESET.inactivity_kick_days - 1) * DAY_MS);
    await viewOf(bob);
    await viewOf(carol);
    wall.advance(2 * DAY_MS);
    // The claim is the first thing to settle: the old host's code dies in it.
    assert.deepEqual(await claim(dave, old), NOT_FOUND);
    await settle(world, gameId);
    assert.equal(await host(), 1);
    assert.notEqual(await codeOf(bob), old);
  });

  /** Guards the last case: with no seat that has a player there is no heir, no code and nothing to claim. */
  it("clears the host and the code when no seat with a player is left", async () => {
    const code = await codeOf(alice);
    await kick(2);
    await kick(1);
    await kick(0);
    assert.equal(await host(), null);
    assert.deepEqual(await claim(dave, code), NOT_FOUND);
  });

  /** Guards Must 3: the replacement's view of the seat is the old one's: hold, units, intel and the whole message history, sent and received. */
  it("gives the replacement the realm as it stands", async () => {
    const send = (fromSeat: number, toSeat: number, body: string): Promise<unknown> =>
      sendMessage(world, { gameId, fromSeat, accountId: NO_PLAYER, toSeat, body, idempotencyKey: randomUUID() });
    await qa("units", { kind: "scout", space: "A_hold", seat: 0 });
    await qa("units", { kind: "soldier", space: "hub", seat: 0 });
    await qa("intel", { seat: 0, space: "a1", percent: 100 });
    await send(0, 1, "sent by the old player");
    await send(1, 0, "received by the old player");
    wall.advance(2 * HOUR_MS);
    const before = await viewOf(alice);
    assert.equal(before.messages.length, 2);
    await send(0, 2, "still on its way at the kick");
    await kick(0);
    const frozen = await loadView(world, gameId, 0, NO_PLAYER);
    assert.ok(frozen !== null);
    const code = await codeOf(bob);
    assert.deepEqual((await claim(dave, code)).body, { gameId, seat: 0 });
    const after = await viewOf(dave);
    const realm = (view: SeatView): unknown => ({
      seat: view.seat,
      units: view.units,
      intel: view.intel,
      vision: view.vision,
      messages: view.messages,
      kickVotes: view.kickVotes,
      frozenSeats: view.frozenSeats,
    });
    assert.deepEqual(realm(after), realm(frozen));
    for (const message of before.messages) {
      assert.ok(after.messages.some((seen) => seen.id === message.id && seen.body === message.body));
    }
    assert.deepEqual(after.units.own.map((unit) => unit.id), before.units.own.map((unit) => unit.id));
    assert.deepEqual(after.intel.map((entry) => entry.space), before.intel.map((entry) => entry.space));
  });

  /** Guards the claim's effects: the seat unfreezes for everyone, can send again, has a fresh inactivity check, can be kicked again, and the old account stays out. */
  it("unfreezes the seat and starts its inactivity timer", async () => {
    await kick(1);
    const code = await codeOf(alice);
    wall.advance(DAY_MS);
    assert.equal((await claim(dave, code)).status, 200);
    assert.deepEqual((await viewOf(alice)).frozenSeats, []);
    const sent = await app.inject({
      method: "POST",
      url: `/games/${gameId}/messages`,
      headers: auth(dave),
      payload: { toSeat: 0, body: "hello", idempotencyKey: randomUUID() },
    });
    assert.equal(sent.statusCode, 200, sent.body);
    const checks = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'seat_inactivity' AND (payload->>'seat')::int = 1",
      [gameId],
    );
    assert.deepEqual(
      checks.rows.map((row) => Number(row.due_at)),
      [DAY_MS + DEFAULT_RULESET.inactivity_kick_days * DAY_MS],
    );
    assert.equal((await app.inject({ method: "GET", url: `/games/${gameId}/view`, headers: auth(bob) })).statusCode, 404);
    await kick(1);
    assert.equal(await holder(1), null);
    const log = await db.pool.query<{ outcome: unknown }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'seat_claim'",
      [gameId],
    );
    assert.deepEqual(log.rows.map((row) => row.outcome), [{ accountId: dave.id }]);
  });

  /** Guards the server's choice of seat: the lowest frozen one, and one claim per frozen seat. */
  it("takes the lowest-numbered frozen seat", async () => {
    await kick(2);
    await kick(1);
    const code = await codeOf(alice);
    assert.deepEqual((await claim(dave, code)).body, { gameId, seat: 1 });
    assert.deepEqual((await claim(erin, code)).body, { gameId, seat: 2 });
  });

  /** Guards typing: any case, with or without the hyphen or spaces. */
  it("accepts the code however it is typed", async () => {
    await kick(1);
    const code = await codeOf(alice);
    const typed = ` ${code.toLowerCase().replace("-", " ")} `;
    assert.equal((await claim(dave, typed)).status, 200);
  });

  /** Guards Must 4 and 5: a wrong, malformed or missing code gets the same 404, with nothing about any game, and takes no seat. */
  it("answers every bad code with one 404", async () => {
    await kick(1);
    const code = await codeOf(alice);
    const wrong = code === "2222-2222" ? "3333-3333" : "2222-2222";
    for (const bad of [wrong, "", "short", "O0I1-O0I1", `${code}X`, "x".repeat(4000), 12345678, null, [code], undefined]) {
      assert.deepEqual(await claim(dave, bad), NOT_FOUND, JSON.stringify(bad));
    }
    assert.equal(await holder(1), null);
  });

  /** Guards the key: a claim without a UUID key is a 400 before the code is looked at. */
  it("requires an idempotency key", async () => {
    await kick(1);
    const code = await codeOf(alice);
    for (const key of ["", "not-a-uuid"]) {
      assert.equal((await claim(dave, code, { key })).status, 400);
    }
    assert.equal(await holder(1), null);
  });

  /** Guards Must 5: a kicked account is refused even with the right code, for its own seat and any other. */
  it("refuses a kicked account with the right code", async () => {
    await kick(1);
    await kick(2);
    const reply = await claim(bob, await codeOf(alice));
    assert.deepEqual([reply.status, errorCode(reply)], [409, "kicked_from_game"]);
    assert.equal(await holder(1), null);
    assert.equal(await holder(2), null);
  });

  /** Guards Must 5: an account that holds a seat cannot take a second one. */
  it("refuses an account that already has a seat", async () => {
    await kick(1);
    const reply = await claim(alice, await codeOf(alice));
    assert.deepEqual([reply.status, errorCode(reply)], [409, "already_seated"]);
    assert.equal(await holder(1), null);
  });

  /** Guards Must 4 and 5: with no frozen seat there is nothing to claim, and a seat that never had a player is not frozen. */
  it("refuses when no seat is frozen, never-filled seats included", async () => {
    let reply = await claim(dave, await codeOf(alice));
    assert.deepEqual([reply.status, errorCode(reply)], [409, "no_open_seat"]);
    gameId = await newGame([alice.id]);
    reply = await claim(dave, await codeOf(alice));
    assert.deepEqual([reply.status, errorCode(reply)], [409, "no_open_seat"]);
    assert.equal(await holder(1), null);
  });

  /** Guards Must 5: of two accounts claiming the only frozen seat at once, exactly one gets it. */
  it("gives one seat to exactly one of two claims at once", async () => {
    await kick(1);
    const code = await codeOf(alice);
    const replies = await together(() => claim(dave, code), () => claim(erin, code));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
    assert.equal(errorCode(replies.find((reply) => reply.status === 409) as Reply), "no_open_seat");
    const winner = replies[0].status === 200 ? dave : erin;
    assert.equal(await holder(1), winner.id);
  });

  /** Guards F2: a retry with the same key returns the first reply, also after the code changed; another account's same key is its own. */
  it("returns the first reply for a repeated key", async () => {
    await kick(1);
    await kick(2);
    const code = await codeOf(alice);
    const key = randomUUID();
    const first = await claim(dave, code, { key });
    assert.deepEqual(first, { status: 200, body: { gameId, seat: 1 } });
    assert.deepEqual(await claim(dave, code, { key: key.toUpperCase() }), first);
    assert.equal(await holder(2), null);
    await kick(0);
    assert.deepEqual(await claim(dave, code, { key }), first);
    assert.deepEqual(await claim(erin, code, { key }), NOT_FOUND);
  });

  /** Guards F2 under load: the same claim sent twice at once takes one seat and both get the same reply. */
  it("takes one seat for one claim sent twice at once", async () => {
    await kick(1);
    await kick(2);
    const code = await codeOf(alice);
    const key = randomUUID();
    const replies = await together(() => claim(dave, code, { key }), () => claim(dave, code, { key }));
    assert.deepEqual(replies[0], replies[1]);
    assert.equal(replies[0].status, 200);
    assert.equal(await holder(2), null);
  });

  /** Guards one key in use for two claims at the same moment: the later one is refused and its seat is given back. */
  it("gives the seat back when the key is taken while claiming", async () => {
    await kick(1);
    const code = await codeOf(alice);
    const key = randomUUID();
    const reply = await heldUp(
      // Another claim of this account's with the same key, not yet committed.
      (holding) =>
        holding.query("INSERT INTO claim_keys (account_id, idempotency_key, game_id, seat) VALUES ($1, $2, $3, 2)", [
          dave.id,
          key,
          gameId,
        ]),
      () => claim(dave, code, { key }),
    );
    assert.deepEqual([reply.status, errorCode(reply)], [409, "key_in_use"]);
    assert.equal(await holder(1), null);
    assert.deepEqual((await viewOf(alice)).frozenSeats, [{ seat: 1, reason: "qa" }]);
  });

  /** Guards a game deleted while a claim waits for it: the code then names no game. */
  it("answers a code whose game is gone like a wrong one", async () => {
    await kick(1);
    const code = await codeOf(alice);
    const reply = await heldUp(
      (holding) => lockGame(holding, gameId),
      () => claim(dave, code),
      (holding) => holding.query("DELETE FROM games WHERE id = $1", [gameId]),
    );
    assert.deepEqual(reply, NOT_FOUND);
  });

  /** Guards one code naming one game: a draw that another game already has is drawn again. */
  it("draws again when a code is already in use", async () => {
    const key = qaConfig().inviteCodeKey as Buffer;
    const first = gameId;
    const second = await newGame([dave.id]);
    const draws = ["22222222", "22222222", "33333333"];
    const holding = await db.pool.connect();
    try {
      for (const id of [first, second]) {
        assert.equal(await ensureCode(holding, key, id, 0, () => draws.shift() as string), true);
      }
    } finally {
      holding.release();
    }
    assert.deepEqual(draws, []);
    assert.equal(await codeOf(alice), "2222-2222");
    gameId = second;
    assert.equal(await codeOf(dave), "3333-3333");
  });

  /** Guards a finished game: the right code takes no seat. */
  it("refuses a claim in a finished game", async () => {
    await kick(1);
    const code = await codeOf(alice);
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    const reply = await claim(dave, code);
    assert.deepEqual([reply.status, errorCode(reply)], [409, "game_finished"]);
    assert.equal(await holder(1), null);
  });

  describe("the limit on failed codes", () => {
    let limited: FastifyInstance;
    const limits = (): Partial<Config> => ({
      rateLimitEnabled: true,
      rateLimitMax: 10_000,
      accountWriteRateLimit: 10_000,
      clientIpHeader: "x-client-ip",
      claimFailureLimitPerHour: 10,
    });

    beforeEach(async () => {
      limited = await start(limits());
    });

    const attempt = (account: Account, code: unknown, ip: string): Promise<Reply> =>
      claim(account, code, { on: limited, ip });

    async function fail(account: Account, ip: string, times: number): Promise<void> {
      for (let i = 0; i < times; i += 1) {
        assert.equal((await attempt(account, "nope", ip)).status, 404);
      }
    }

    /** Guards Must 4: ten failures, then even the right code is refused, until the hour is over. */
    it("refuses every claim after ten failures, for an hour", async () => {
      await kick(1);
      const code = await codeOf(alice);
      await fail(dave, "10.0.0.1", 10);
      const reply = await attempt(dave, code, "10.0.0.1");
      assert.deepEqual([reply.status, errorCode(reply)], [429, "rate_limited"]);
      wall.advance(HOUR_MS);
      assert.equal((await attempt(dave, code, "10.0.0.1")).status, 200);
    });

    /** Guards the two keys: the cap holds for one account from many addresses, and for one address with many accounts. */
    it("counts per account and per client address", async () => {
      for (let i = 0; i < 10; i += 1) {
        await fail(dave, `10.0.1.${String(i)}`, 1);
      }
      assert.equal((await attempt(dave, "nope", "10.0.1.99")).status, 429);
      await fail(erin, "10.0.2.1", 5);
      await fail(carol, "10.0.2.1", 5);
      assert.equal((await attempt(bob, "nope", "10.0.2.1")).status, 429);
      // A refusal for the address takes nothing from the account's own count.
      await fail(bob, "10.0.2.2", 10);
    });

    /** Guards "failed claims only": successes and refusals that needed the right code use up nothing. */
    it("does not count claims with a good code", async () => {
      await kick(1);
      const code = await codeOf(alice);
      for (let i = 0; i < 12; i += 1) {
        assert.equal((await attempt(alice, code, "10.0.3.1")).status, 409);
      }
      await fail(dave, "10.0.3.1", 9);
      assert.equal((await attempt(dave, code, "10.0.3.1")).status, 200);
      await fail(dave, "10.0.3.1", 1);
      assert.equal((await attempt(dave, "nope", "10.0.3.1")).status, 429);
    });

    /** Guards the cap against a burst: many wrong codes at once get no more than ten answers. */
    it("holds when the attempts arrive at once", async () => {
      const replies = await Promise.all(Array.from({ length: 25 }, () => attempt(dave, "2222-2222", "10.0.4.1")));
      assert.equal(replies.filter((reply) => reply.status === 404).length, 10);
      assert.equal(replies.filter((reply) => reply.status === 429).length, 15);
    });
  });

  describe("the server key", () => {
    /** Guards a server without INVITE_CODE_KEY: the host is told it is host but no code is made, and claims answer 503. */
    it("makes no code and takes no claim without a key", async () => {
      const keyless = await start({ inviteCodeKey: null });
      const view = await viewOf(alice, keyless);
      assert.deepEqual([view.isHost, view.inviteCode], [true, null]);
      const reply = await claim(dave, "2222-2222", { on: keyless });
      assert.deepEqual([reply.status, errorCode(reply)], [503, "invites_unavailable"]);
    });

    /** Guards a changed key: the old code stops working and the host gets a new one that does. */
    it("replaces the code when the key changes", async () => {
      await kick(1);
      const old = await codeOf(alice);
      const rekeyed = await start({ inviteCodeKey: randomBytes(32) });
      assert.deepEqual(await claim(dave, old, { on: rekeyed }), NOT_FOUND);
      const next = (await viewOf(alice, rekeyed)).inviteCode;
      assert.ok(next !== null && next !== old);
      assert.equal((await claim(dave, next, { on: rekeyed })).status, 200);
    });
  });

  /** Guards polling: the request that makes a host's first code moves the revision, so a client that already polled is sent the code. */
  it("moves the revision when a code is made, and only then", async () => {
    await viewOf(alice);
    await kick(0);
    const revision = (await viewOf(carol)).revision;
    const next = await viewOf(bob);
    assert.equal(next.revision, revision + 1);
    assert.equal((await viewOf(bob)).revision, next.revision);
  });
});
