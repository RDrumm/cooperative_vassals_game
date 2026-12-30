/**
 * The inactivity kick (#299, design MH-13): a seat whose account has not opened the game for N days of that game's
 * time loses the account for good. Covers when it fires, what counts as opening the game, pause and speed, the event
 * log, that the kicked account is refused and cannot take a seat in that game again, the requests that settle the kick
 * themselves, and QA `advance` counting as opening.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { sendMessage } from "../src/world/bearers.ts";
import type { BearerContext } from "../src/world/bearers.ts";
import { createGame, loadGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { DAY_MS, kickSeat } from "../src/world/inactivity.ts";
import { sendOrder } from "../src/world/orders.ts";
import { loadFightLog } from "../src/world/fight-log.ts";
import { qaPause, qaResume, qaSetSpeed } from "../src/world/qa.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";

const NOT_FOUND = { error: { code: "game_not_found", message: "That game does not exist." } };
const QA_TOKEN = "q".repeat(32);
/** The default grace period. */
const N = 3 * DAY_MS;

interface Account {
  id: string;
  token: string;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

describe("the inactivity kick", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let accounts: Account[];
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig({ qaEnabled: true, qaToken: QA_TOKEN }), pool: db.pool, wall });
    accounts = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accounts.push({ id: registered.account_id, token: registered.token });
    }
    gameId = await newGame();
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** A game with Alice in seat 0 and Bob in seat 1; seat 2 is empty. */
  function newGame(options: { sandbox?: boolean; days?: number } = {}): Promise<string> {
    return createGame(db.pool, wall, { map: FIXTURE_MAP,
      seed: 1,
      sandbox: options.sandbox ?? false,
      accountIds: [alice().id, bob().id],
      ...(options.days === undefined ? {} : { ruleset: { inactivity_kick_days: options.days } }),
    });
  }

  const alice = (): Account => accounts[0] as Account;
  const bob = (): Account => accounts[1] as Account;
  const cy = (): Account => accounts[2] as Account;

  async function call(route: string, account: Account, game = gameId, payload?: Record<string, unknown>): Promise<Reply> {
    const response = await app.inject({
      method: payload === undefined ? "GET" : "POST",
      url: `/games/${game}/${route}`,
      headers: { authorization: `Bearer ${account.token}` },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  }

  async function seatAccount(seat = 0, game = gameId): Promise<string | null> {
    const result = await db.pool.query<{ account_id: string | null }>(
      "SELECT account_id FROM seats WHERE game_id = $1 AND index = $2",
      [game, seat],
    );
    return result.rows[0]?.account_id ?? null;
  }

  async function lastOpenedAt(seat = 0, game = gameId): Promise<number> {
    const result = await db.pool.query<{ last_opened_at: string }>(
      "SELECT last_opened_at FROM seats WHERE game_id = $1 AND index = $2",
      [game, seat],
    );
    return Number(result.rows[0]?.last_opened_at);
  }

  async function kicks(game = gameId): Promise<{ account_id: string; kicked_at: string }[]> {
    const result = await db.pool.query<{ account_id: string; kicked_at: string }>(
      "SELECT account_id, kicked_at FROM kicked_accounts WHERE game_id = $1 ORDER BY kicked_at, account_id",
      [game],
    );
    return result.rows;
  }

  /** Moves real time on and settles, as the settle timer would. */
  async function pass(ms: number, game = gameId): Promise<void> {
    wall.advance(ms);
    await settle(world, game);
  }

  /** What `kickSeat` needs, outside a settle: no bearer is on the way in these tests, so nothing is scheduled. */
  async function kickContext(client: pg.PoolClient): Promise<BearerContext> {
    const game = await loadGame(client, gameId);
    assert.ok(game !== null);
    return { client, gameId, config: game.config, map: FIXTURE_WORLD, now: 0, schedule: () => Promise.resolve() };
  }

  const message = (): Record<string, unknown> => ({ toSeat: 1, body: "hello", idempotencyKey: randomUUID() });

  /** Guards the exact moment: nothing at N days less a millisecond, the kick at N days, the same for every idle seat. */
  it("kicks at N days of game time and not before", async () => {
    await pass(N - 1);
    assert.equal(await seatAccount(0), alice().id);
    assert.deepEqual(await kicks(), []);
    await pass(1);
    assert.equal(await seatAccount(0), null);
    assert.equal(await seatAccount(1), null);
    assert.deepEqual(
      (await kicks()).map((row) => [row.account_id, Number(row.kicked_at)]).sort(),
      [[alice().id, N], [bob().id, N]].sort(),
    );
  });

  /** Guards the event log: the check that kicks is recorded with the seat and account, by the rules themselves. */
  it("records the kick in the event log", async () => {
    await pass(N);
    const log = await db.pool.query<{ due_at: string; actor: string; outcome: unknown }>(
      `SELECT due_at, actor, outcome FROM event_log
       WHERE game_id = $1 AND kind = 'seat_inactivity' AND payload->>'seat' = '0'`,
      [gameId],
    );
    assert.equal(log.rowCount, 1);
    assert.equal(Number(log.rows[0]?.due_at), N);
    assert.equal(log.rows[0]?.actor, "system");
    assert.deepEqual(log.rows[0].outcome, { seat: 0, kicked: true, accountId: alice().id });
  });

  /** Guards the reset: opening the game before the time is up moves the kick to N days after that. */
  it("is pushed back by opening the game", async () => {
    await pass(2 * DAY_MS);
    assert.equal((await call("view", alice())).status, 200);
    await pass(DAY_MS);
    assert.equal(await seatAccount(0), alice().id, "the first check finds the game was opened");
    assert.equal(await seatAccount(1), null, "control: the seat that did not open it is kicked");
    await pass(2 * DAY_MS - 1);
    assert.equal(await seatAccount(0), alice().id);
    await pass(1);
    assert.equal(await seatAccount(0), null);
  });

  /**
   * Guards the reset to the millisecond: a check that fires 1 ms before the new time is up queues itself again and
   * kicks nobody; the kick comes exactly N after the later opening.
   */
  it("is pushed back by an opening only 1 ms later", async () => {
    await pass(1);
    assert.equal((await call("view", alice())).status, 200);
    await pass(N - 1);
    assert.equal(await seatAccount(0), alice().id, "due 1 ms after the check fires");
    assert.equal(await seatAccount(1), null, "control: the seat that did not open it is kicked");
    await pass(1);
    assert.equal(await seatAccount(0), null);
  });

  /** Guards polling: a `since` request answered "unchanged" opens the game too, and recording it moves no revision. */
  it("counts an unchanged poll as opening the game", async () => {
    const first = await call("view", alice());
    const revision = first.body["revision"] as number;
    await pass(DAY_MS);
    const poll = await call(`view?since=${String(revision)}`, alice());
    assert.equal(poll.body["unchanged"], true);
    await pass(2 * DAY_MS);
    assert.equal(await seatAccount(0), alice().id);
  });

  /** Guards that only the view counts: sending a message or an order does not reset the timer. */
  it("is not pushed back by sending", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
    await pass(2 * DAY_MS);
    assert.equal((await call("messages", alice(), gameId, message())).status, 200);
    const order = { unitId, destination: "a1", idempotencyKey: randomUUID() };
    assert.equal((await call("orders", alice(), gameId, order)).status, 200);
    await pass(DAY_MS);
    assert.equal(await seatAccount(0), null);
  });

  /** Guards per-game "login": opening another game the account is in protects no seat here. */
  it("is not pushed back by opening another game", async () => {
    const other = await newGame();
    await pass(2 * DAY_MS);
    assert.equal((await call("view", alice(), other)).status, 200);
    await pass(DAY_MS);
    assert.equal(await seatAccount(0), null);
    assert.equal((await call("view", alice(), other)).status, 200, "the other game's seat is kept");
  });

  /** Guards game time (A3): a paused game never kicks, and the timer carries on from where it stopped. */
  it("stops while the game is paused", async () => {
    const sandbox = await newGame({ sandbox: true });
    await pass(2 * DAY_MS, sandbox);
    await qaPause(world, sandbox);
    await pass(30 * DAY_MS, sandbox);
    assert.equal(await seatAccount(0, sandbox), alice().id);
    await qaResume(world, sandbox);
    await pass(DAY_MS - 1, sandbox);
    assert.equal(await seatAccount(0, sandbox), alice().id);
    await pass(1, sandbox);
    assert.equal(await seatAccount(0, sandbox), null);
  });

  /** Guards game time under speed: a sped-up sandbox game kicks sooner in real time. Sandbox games are not exempt. */
  it("runs faster in a sped-up sandbox game", async () => {
    const sandbox = await newGame({ sandbox: true });
    await qaSetSpeed(world, sandbox, 72);
    await pass(DAY_MS / 24 - 1, sandbox);
    assert.equal(await seatAccount(0, sandbox), alice().id);
    await pass(1, sandbox);
    assert.equal(await seatAccount(0, sandbox), null);
  });

  /** Guards the setting: N comes from the game's own ruleset. */
  it("takes N from the game's ruleset", async () => {
    const game = await newGame({ days: 1 });
    await pass(DAY_MS - 1, game);
    assert.equal(await seatAccount(0, game), alice().id);
    await pass(1, game);
    assert.equal(await seatAccount(0, game), null);
    assert.equal(await seatAccount(0), alice().id, "the default game is unaffected");
  });

  /**
   * Guards the seat check against being skipped by omission: each of these fails `npm run lint` (an unused
   * `@ts-expect-error`) if the account becomes optional again. The calls are only type-checked, never run.
   */
  it("does not let a caller leave the account out", () => {
    const omitted = (): unknown[] => [
      // @ts-expect-error the account is required
      sendMessage(world, { gameId, fromSeat: 0, toSeat: 1, body: "hello", idempotencyKey: randomUUID() }),
      // @ts-expect-error the account is required
      sendOrder(world, { gameId, fromSeat: 0, unitId: randomUUID(), destination: "a1", idempotencyKey: randomUUID() }),
      // @ts-expect-error the viewer is required
      loadView(world, gameId, 0),
    ];
    assert.equal(typeof omitted, "function");
  });

  /** Guards the refusals: the kicked account gets the non-member 404 on view, fights, messages and orders, replays included. */
  it("refuses the kicked account on view, fights, messages and orders", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
    const sent = message();
    assert.equal((await call("messages", alice(), gameId, sent)).status, 200);
    await pass(N);
    const order = { unitId, destination: "a1", idempotencyKey: randomUUID() };
    for (const [route, payload] of [["view", undefined], ["fights", undefined], ["messages", sent], ["messages", message()], ["orders", order]] as const) {
      const reply = await call(route, alice(), gameId, payload);
      assert.equal(reply.status, 404, route);
      assert.deepEqual(reply.body, NOT_FOUND, route);
    }
    const list = await app.inject({ method: "GET", url: "/games", headers: { authorization: `Bearer ${alice().token}` } });
    assert.deepEqual(list.json(), { games: [], removed: [{ gameId }] });
  });

  for (const route of ["view", "fights", "messages", "orders", "towns/a1/request", "towns/a1/disable"] as const) {
    /**
     * Guards the race between the access check and the settle: when the request itself is what settles the kick, it
     * is refused, nothing of it is kept, and the kick is.
     */
    it(`refuses the ${route} request that settles the kick, and keeps the kick`, async () => {
      const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
      wall.advance(N);
      const town = { good: "ore", idempotencyKey: randomUUID() };
      const payload = {
        "towns/a1/request": { ...town, hours: 3 },
        "towns/a1/disable": { ...town, disabled: true },
        view: undefined,
        fights: undefined,
        messages: message(),
        orders: { unitId, destination: "a1", idempotencyKey: randomUUID() },
      }[route];
      const reply = await call(route, alice(), gameId, payload);
      assert.equal(reply.status, 404);
      assert.deepEqual(reply.body, NOT_FOUND);
      assert.equal(await seatAccount(0), null);
      assert.equal(await lastOpenedAt(0), 0, "a refused request is not the seat being opened");
      assert.equal((await kicks()).length, 2);
      assert.equal((await db.pool.query("SELECT 1 FROM messages")).rowCount, 0);
      assert.equal((await db.pool.query("SELECT 1 FROM orders")).rowCount, 0);
    });
  }

  /** The test database's pool, with seat 0 kicked just before the next snapshot read begins. */
  function kickingBeforeTheRead(): { pool: pg.Pool; kicked: () => boolean } {
    let kicked = false;
    const pool = {
      query: db.pool.query.bind(db.pool),
      connect: async (): Promise<pg.PoolClient> => {
        const client = await db.pool.connect();
        return {
          query: async (text: string, values?: unknown[]): Promise<pg.QueryResult> => {
            if (!kicked && text.startsWith("BEGIN ISOLATION")) {
              kicked = true;
              const other = await db.pool.connect();
              try {
                await kickSeat(await kickContext(other), 0, "inactivity");
              } finally {
                other.release();
              }
            }
            return client.query(text, values);
          },
          release: (discard?: boolean): void => {
            client.release(discard);
          },
        } as unknown as pg.PoolClient;
      },
    } as unknown as pg.Pool;
    return { pool, kicked: () => kicked };
  }

  /** Guards the view's snapshot: a kick committing between the settle and the read still hides the view. */
  it("refuses a view when the kick commits before the read", async () => {
    const { pool, kicked } = kickingBeforeTheRead();
    assert.equal(await loadView({ ...world, pool }, gameId, 0, alice().id), null);
    assert.ok(kicked());
  });

  /** Guards the fight list's snapshot: a kick committing between the settle and the read refuses it too. */
  it("refuses the fights when the kick commits before the read", async () => {
    const { pool, kicked } = kickingBeforeTheRead();
    await assert.rejects(loadFightLog({ ...world, pool }, gameId, 0, alice().id), { code: "game_not_found" });
    assert.ok(kicked());
  });

  /** Guards "permanent": no write can seat the kicked account in that game again; other accounts and games are free. */
  it("never lets the kicked account take a seat in that game again", async () => {
    await pass(N);
    const refused = { constraint: "seats_no_kicked_account" };
    const seat = "UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2";
    for (const index of [0, 2]) {
      await assert.rejects(db.pool.query(seat, [gameId, index, alice().id]), refused);
    }
    await db.pool.query("DELETE FROM seats WHERE game_id = $1 AND index = 2", [gameId]);
    await assert.rejects(
      db.pool.query("INSERT INTO seats (game_id, index, account_id, hold_space) VALUES ($1, 2, $2, 'C_hold')", [gameId, alice().id]),
      refused,
    );
    await db.pool.query(seat, [gameId, 0, cy().id]);
    assert.equal(await seatAccount(0), cy().id);
    const other = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    await db.pool.query(seat, [other, 0, alice().id]);
  });

  /** Guards the helper #300 reuses: an empty seat is a no-op, and a kick drops that seat's pending check only. */
  it("kicks through one helper that drops the seat's pending check", async () => {
    const client = await db.pool.connect();
    try {
      const context = await kickContext(client);
      assert.equal(await kickSeat(context, 2, "inactivity"), null);
      assert.equal(await kickSeat(context, 0, "inactivity"), alice().id);
    } finally {
      client.release();
    }
    const pending = await db.pool.query<{ seat: string }>(
      "SELECT payload->>'seat' AS seat FROM events WHERE game_id = $1 AND kind = 'seat_inactivity'",
      [gameId],
    );
    assert.deepEqual(pending.rows, [{ seat: "1" }]);
  });

  /** Guards a check that lands on a seat emptied by other means: it kicks nobody and queues no further check. */
  it("drops a check that lands on an empty seat", async () => {
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1 AND index = 0", [gameId]);
    await pass(N);
    const log = await db.pool.query<{ outcome: unknown }>(
      `SELECT outcome FROM event_log
       WHERE game_id = $1 AND kind = 'seat_inactivity' AND payload->>'seat' = '0'`,
      [gameId],
    );
    assert.deepEqual(log.rows, [{ outcome: { seat: 0, kicked: false } }]);
    const pending = await db.pool.query(
      "SELECT 1 FROM events WHERE game_id = $1 AND kind = 'seat_inactivity' AND payload->>'seat' = '0'",
      [gameId],
    );
    assert.equal(pending.rowCount, 0);
    assert.deepEqual((await kicks()).map((row) => row.account_id), [bob().id], "control: the occupied seat is kicked");
  });

  /** Guards empty seats and finished games: neither is ever kicked. */
  it("kicks nobody from an empty seat or a finished game", async () => {
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await pass(2 * N);
    assert.equal(await seatAccount(0), alice().id);
    const empty = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 3 });
    await pass(2 * N, empty);
    assert.deepEqual(await kicks(empty), []);
  });

  /** Guards QA view-as: looking at a seat through the admin route is not its account opening the game. */
  it("is not pushed back by QA view-as", async () => {
    const sandbox = await newGame({ sandbox: true });
    await pass(2 * DAY_MS, sandbox);
    const reply = await app.inject({ method: "GET", url: `/qa/games/${sandbox}/view/0`, headers: { "x-qa-token": QA_TOKEN } });
    assert.equal(reply.statusCode, 200);
    await pass(DAY_MS, sandbox);
    assert.equal(await seatAccount(0, sandbox), null);
  });

  /** Guards QA advance (decided 2026-12-12): it counts as every seated account opening the game, so it kicks nobody. */
  it("treats a QA advance as every seat opening the game", async () => {
    const sandbox = await newGame({ sandbox: true });
    const advanced = await app.inject({
      method: "POST",
      url: `/qa/games/${sandbox}/advance`,
      headers: { "x-qa-token": QA_TOKEN },
      payload: { durationMs: 10 * DAY_MS },
    });
    assert.equal(advanced.statusCode, 200);
    assert.equal(await seatAccount(0, sandbox), alice().id);
    assert.equal(await seatAccount(1, sandbox), bob().id);
    await pass(N - 1, sandbox);
    assert.equal(await seatAccount(0, sandbox), alice().id);
    await pass(1, sandbox);
    assert.equal(await seatAccount(0, sandbox), null, "real time still counts after an advance");
  });
});
