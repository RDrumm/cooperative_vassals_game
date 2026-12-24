/**
 * One stuck game must not hold up the others (#387). One game's lock is held from outside the server, as a hung settle
 * would hold it, and another game's requests and timed events must still go through. Each time limit ends in the
 * retryable `game_busy` error, rolled back, logged with the game's id, with the connection usable again; and the settle
 * timer works on a fixed number of games at once. The app runs on the pool from `createPool`, the one the server uses,
 * pointed at the test's own schema.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { buildApp } from "../src/app.ts";
import { createPool, DEFAULT_LIMITS, limitsOf } from "../src/db.ts";
import type { PoolLimits } from "../src/db.ts";
import { GameBusyError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { GameGate } from "../src/world/game-gate.ts";
import { lockGame, settle } from "../src/world/settle.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { SettleTimer } from "../src/world/timer.ts";
import {
  createTestDatabase,
  defineHandlers,
  LogCapture,
  payloadText,
  testConfig,
  testDatabaseUrl,
} from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** More requests for the stuck game than the server's pool has connections. */
const STUCK_REQUESTS = 12;
/** Limits no test reaches, so what a test sees does not depend on how busy the machine is. */
const PATIENT: PoolLimits = { ...DEFAULT_LIMITS, lockWaitMs: 60_000, statementMs: 60_000, idleInTransactionMs: 60_000 };
/** Generous on purpose: only a server that is really held up takes this long, however busy the machine. */
const GIVE_UP_MS = 15_000;

interface Player {
  gameId: string;
  token: string;
}

describe("a stuck game (#387)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let holder: pg.PoolClient | null;
  let settled: string[];
  let handlers: EventHandlers;
  let timers: SettleTimer[];
  let requests: Promise<unknown>[];
  let log: LogCapture;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    await serveWith(PATIENT);
    holder = null;
    settled = [];
    timers = [];
    requests = [];
    handlers = defineHandlers({
      ...worldHandlers,
      note: (context) => {
        settled.push(payloadText(context.event.payload));
        return null;
      },
    });
  });

  afterEach(async () => {
    // The lock goes first: everything still waiting on it can then finish, so nothing is left running.
    await releaseLock();
    await Promise.allSettled(requests);
    for (const timer of timers) {
      await timer.stop();
    }
    await app.close();
    await pool.end();
    await db.close();
  });

  /** A pool as the server makes it, on the test's schema. */
  function serverPool(limits: PoolLimits): pg.Pool {
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("options", `-c search_path=${db.schema}`);
    return createPool(url.href, () => undefined, limits);
  }

  async function serveWith(limits: PoolLimits): Promise<void> {
    pool = serverPool(limits);
    log = new LogCapture();
    app = await buildApp({ config: testConfig(), pool, wall, logStream: log });
  }

  /** Replaces the server with one under other limits; call it before anything is sent to it. */
  async function restartWith(limits: Partial<PoolLimits>): Promise<void> {
    await app.close();
    await pool.end();
    await serveWith({ ...PATIENT, ...limits });
  }

  function limitLines(): Record<string, unknown>[] {
    return log.lines().filter((line) => line["msg"] === "time limit reached");
  }

  /** A new game with one registered player in seat 0. */
  async function newPlayer(seed: number): Promise<Player> {
    const gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed });
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name: `Player ${String(seed)}` } });
    const registered = response.json<{ account_id: string; token: string }>();
    await db.pool.query("UPDATE seats SET account_id = $2 WHERE game_id = $1 AND index = 0", [
      gameId,
      registered.account_id,
    ]);
    return { gameId, token: registered.token };
  }

  async function viewReply(player: Player, gameId = player.gameId): Promise<{ status: number; body: unknown }> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${gameId}/view`,
      headers: { authorization: `Bearer ${player.token}` },
    });
    return { status: response.statusCode, body: response.json() };
  }

  async function view(player: Player): Promise<number> {
    return (await viewReply(player)).status;
  }

  /** Takes the game's lock and keeps it, as a settle that hangs would. */
  async function holdLock(gameId: string): Promise<void> {
    holder = await db.pool.connect();
    await holder.query("BEGIN");
    await lockGame(holder, gameId);
  }

  async function releaseLock(): Promise<void> {
    const client = holder;
    if (client === null) {
      return;
    }
    holder = null;
    await client.query("ROLLBACK");
    client.release();
  }

  /** How many server connections are waiting for this game's lock right now. */
  async function lockWaiters(gameId: string): Promise<number> {
    const result = await db.pool.query<{ waiting: string }>(
      `SELECT count(*) AS waiting FROM pg_locks
       WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
         AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1::text, 7424002)`,
      [gameId],
    );
    return Number(result.rows[0]?.waiting ?? 0);
  }

  /**
   * Sends many view requests for the stuck game and returns once they have piled up: the whole pool waits for its
   * lock, or the number waiting has stopped growing (a server that caps it).
   */
  async function pileUp(player: Player): Promise<void> {
    for (let i = 0; i < STUCK_REQUESTS; i += 1) {
      requests.push(view(player));
    }
    const deadline = Date.now() + GIVE_UP_MS;
    let last = 0;
    let unchangedSince = Date.now();
    while (Date.now() < deadline) {
      const waiting = await lockWaiters(player.gameId);
      if (waiting !== last) {
        last = waiting;
        unchangedSince = Date.now();
      }
      if (waiting >= pool.options.max || (waiting > 0 && Date.now() - unchangedSince >= 1_000)) {
        return;
      }
      await sleep(20);
    }
    assert.fail("no request reached the stuck game's lock");
  }

  function deps(): WorldDeps {
    return { pool, wall, handlers };
  }

  function startTimer(options: ConstructorParameters<typeof SettleTimer>[1] = {}): SettleTimer {
    const timer = new SettleTimer(deps(), options);
    timers.push(timer);
    timer.start();
    return timer;
  }

  /** How many events the game still has queued. */
  async function queued(gameId: string): Promise<number> {
    const result = await db.pool.query<{ count: string }>(
      "SELECT count(*) AS count FROM events WHERE game_id = $1 AND kind NOT LIKE 'intel%'",
      [gameId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + GIVE_UP_MS;
    while (!(await done())) {
      assert.ok(Date.now() < deadline, what);
      await sleep(20);
    }
  }


  /**
   * Guards the connection pool: more requests for a locked game than the pool has connections must not leave another
   * game's player without one.
   */
  it("answers another game's request while requests for a locked game pile up", async () => {
    const stuck = await newPlayer(1);
    const other = await newPlayer(2);
    await holdLock(stuck.gameId);
    await pileUp(stuck);

    assert.equal(await view(other), 200);
  });

  /** Guards the timer under the same pile-up: another game's due event still runs while the lock is held. */
  it("settles another game's timed event while requests for a locked game pile up", async () => {
    const stuck = await newPlayer(1);
    const other = await newPlayer(2);
    await scheduleEvent(db.pool, other.gameId, "note", 1_000, "other");
    wall.advance(1_000);
    await holdLock(stuck.gameId);
    await pileUp(stuck);

    startTimer();
    await until(() => settled.includes("other"), "the other game's event was not settled");
  });

  /**
   * Guards the timer's order: a due game whose lock is held must not delay the due games listed after it, and the
   * other game's event runs while the timer is still waiting for the locked one.
   */
  it("settles the next due game while the timer waits for a locked one", async () => {
    await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    // In the order the timer lists them, so the locked game is the one it comes to first.
    const listed = await db.pool.query<{ id: string }>(
      "SELECT id FROM games WHERE status = 'running' AND NOT clock_paused",
    );
    const [first, second] = listed.rows.map((row) => row.id);
    assert.ok(first !== undefined && second !== undefined);
    await scheduleEvent(db.pool, first, "note", 1_000, "locked");
    await scheduleEvent(db.pool, second, "note", 1_000, "other");
    wall.advance(1_000);
    await holdLock(first);

    startTimer();
    await until(() => settled.includes("other"), "the other game's event was not settled");
    assert.deepEqual(settled, ["other"]);
    assert.ok((await lockWaiters(first)) > 0, "the timer is still waiting for the locked game");
  });

  /** Guards the designer's numbers, and that every connection of the server's pool starts with the three limits. */
  it("starts every connection with the time limits", async () => {
    await restartWith(DEFAULT_LIMITS);
    assert.deepEqual(limitsOf(pool), {
      lockWaitMs: 5_000,
      statementMs: 10_000,
      idleInTransactionMs: 10_000,
      connectionsPerGame: 3,
    });
    assert.equal(pool.options.max, 10);
    const result = await pool.query<Record<string, string>>(
      `SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement,
         current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    assert.deepEqual(result.rows[0], { lock: "5s", statement: "10s", idle: "10s" });
  });

  /** Guards the cap itself: however many requests a game gets, only three of them hold a connection. */
  it("lets one game use three connections at once", async () => {
    const stuck = await newPlayer(1);
    await holdLock(stuck.gameId);
    await pileUp(stuck);

    assert.equal(await lockWaiters(stuck.gameId), 3);
    await releaseLock();
    assert.deepEqual(await Promise.all(requests), Array.from({ length: STUCK_REQUESTS }, () => 200));
  });

  /** Guards the lock key: a game id written in capitals takes the same lock and shares the same cap. */
  it("treats a game id in capitals as the same game", async () => {
    const stuck = await newPlayer(1);
    await holdLock(stuck.gameId);
    for (let i = 0; i < 2; i += 1) {
      requests.push(viewReply(stuck, stuck.gameId.toUpperCase()));
    }
    await until(async () => (await lockWaiters(stuck.gameId)) === 2, "the requests did not wait for the game's lock");
  });

  /**
   * Guards the lock and queue limits on a request: every request for a locked game gets the retryable 503, both those
   * that waited for the lock and those still in line, each is logged with the game, and the game works again after.
   */
  it("answers game_busy and logs the game when the wait is too long", async () => {
    await restartWith({ lockWaitMs: 1_000 });
    const stuck = await newPlayer(1);
    await holdLock(stuck.gameId);

    const replies = await Promise.all(Array.from({ length: 5 }, () => viewReply(stuck)));
    for (const reply of replies) {
      assert.deepEqual(reply, {
        status: 503,
        body: { error: { code: "game_busy", message: "The game is busy. Try again." } },
      });
    }
    const lines = limitLines();
    assert.equal(lines.length, 5);
    assert.ok(lines.every((line) => line["gameId"] === stuck.gameId));
    // Which of the two over the cap get a place before their wait ends depends on arrival, so only the floor is fixed.
    const limits = lines.map((line) => line["limit"]);
    assert.ok(limits.every((limit) => limit === "lock" || limit === "game_queue"));
    assert.ok(limits.filter((limit) => limit === "lock").length >= 3);

    await releaseLock();
    assert.equal(await view(stuck), 200);
  });

  /** Guards a limit reached on a plain query outside any game transaction: the same 503, logged with the game. */
  it("answers game_busy when a query outside the game's transaction waits too long", async () => {
    await restartWith({ lockWaitMs: 500 });
    const stuck = await newPlayer(1);
    holder = await db.pool.connect();
    await holder.query("BEGIN");
    await holder.query("LOCK TABLE seats IN ACCESS EXCLUSIVE MODE");

    assert.equal(await view(stuck), 503);
    assert.deepEqual(
      limitLines().map((line) => [line["gameId"], line["limit"]]),
      [[stuck.gameId, "lock"]],
    );
  });

  /**
   * Guards the statement limit: a statement that hangs inside a settle is cut off, the whole settle is rolled back and
   * the same connections serve the next one.
   */
  it("cuts off a hung statement and rolls the settle back", async () => {
    await restartWith({ statementMs: 2_000 });
    const gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, gameId, "note", 1_000, "before");
    await scheduleEvent(db.pool, gameId, "hang", 1_000);
    wall.advance(1_000);
    const hung = defineHandlers({
      ...handlers,
      hang: async (context) => {
        await context.client.query("SELECT pg_sleep(60)");
        return null;
      },
    });

    await assert.rejects(
      settle({ ...deps(), handlers: hung }, gameId),
      (error) => error instanceof GameBusyError && error.limit === "statement" && error.gameId === gameId,
    );
    assert.equal(await queued(gameId), 2, "nothing of the settle was kept");
    assert.equal(pool.idleCount, pool.totalCount);
    await settle({ ...deps(), handlers: { ...handlers, hang: () => null } }, gameId);
    assert.equal(await queued(gameId), 0);
  });

  /**
   * Guards the idle limit: server code that stalls with a transaction open has its connection cut by the database,
   * which must neither stop the process nor leave the game locked.
   */
  it("frees a game whose transaction stalls between statements", async () => {
    await restartWith({ idleInTransactionMs: 1_000 });
    const gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, gameId, "stall", 1_000);
    wall.advance(1_000);
    const stalled = defineHandlers({
      ...handlers,
      stall: async () => {
        await sleep(3_000);
        return null;
      },
    });

    await assert.rejects(
      settle({ ...deps(), handlers: stalled }, gameId),
      (error) => error instanceof GameBusyError && error.limit === "idle_in_transaction" && error.gameId === gameId,
    );
    assert.equal(await queued(gameId), 1);
    await settle({ ...deps(), handlers: { ...handlers, stall: () => null } }, gameId);
    assert.equal(await queued(gameId), 0);
  });

  /** Guards the timer on a locked game: the failure names the game, and it is settled once the lock is free. */
  it("reports a locked game from the timer and settles it later", async () => {
    await restartWith({ lockWaitMs: 500 });
    const gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    await scheduleEvent(db.pool, gameId, "note", 1_000, "late");
    wall.advance(1_000);
    await holdLock(gameId);
    const failures: [string | null, unknown][] = [];
    const timer = startTimer({
      initialBackoffMs: 100,
      onError: (error, id): void => {
        failures.push([id, error]);
      },
    });
    await until(() => failures.length > 0, "the timer did not give up on the locked game");
    const [id, error] = failures[0] as [string | null, unknown];
    assert.equal(id, gameId);
    assert.ok(error instanceof GameBusyError && error.limit === "lock" && error.gameId === gameId);

    await releaseLock();
    // The back-off is on the fake clock, and the timer's next wake-up is on the real one.
    wall.advance(60_000);
    await until(() => settled.includes("late"), "the game was not settled after its lock was freed");
    await timer.stop();
  });

  /**
   * Guards the timer's own limit: due games are settled side by side up to it and no further, the rest follow as places
   * come free, and ticks during a slow settle never start that game a second time.
   */
  it("settles at most its limit of games at once, each only once", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    handlers = defineHandlers({
      ...worldHandlers,
      slow: async (context) => {
        started.push(context.gameId);
        await held;
        return null;
      },
    });
    const games: string[] = [];
    for (let seed = 1; seed <= 3; seed += 1) {
      const gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed });
      await scheduleEvent(db.pool, gameId, "slow", 1_000);
      games.push(gameId);
    }
    wall.advance(1_000);
    const ticks: (() => void)[] = [];
    const timer = startTimer({
      concurrency: 2,
      scheduler: {
        setTimeout: (callback): unknown => ticks.push(callback),
        clearTimeout: (): undefined => undefined,
      },
    });
    try {
      await until(() => started.length === 2, "two games were not settled side by side");
      await until(() => ticks.length > 0, "the run did not arm a wake-up");
      ticks.at(-1)?.();
      await until(() => ticks.length > 1, "the extra run did not finish");
      assert.equal(started.length, 2);
    } finally {
      release();
    }
    await timer.whenIdle();
    assert.deepEqual([...started].sort(), [...games].sort());
  });

  /** Guards startup: a migration may take longer than a request's limits, and its connection is not reused. */
  it("runs migrations without the time limits", async () => {
    await restartWith({ statementMs: 500, lockWaitMs: 500, idleInTransactionMs: 500 });
    const dir = await mkdtemp(join(tmpdir(), "cv-migrations-"));
    try {
      await writeFile(join(dir, "9999_slow.sql"), "SELECT pg_sleep(1.5);");
      assert.deepEqual(await runMigrations(pool, dir), ["9999_slow.sql"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const result = await pool.query<{ statement: string }>("SELECT current_setting('statement_timeout') AS statement");
    assert.equal(result.rows[0]?.statement, "500ms");
  });
});

describe("GameGate", () => {
  /** Guards the queue: a game over its places waits, is served in the order it came, and another game is not held. */
  it("makes a game wait its turn without holding other games", async () => {
    const gate = new GameGate(1, 60_000);
    const first = await gate.enter("a");
    const order: number[] = [];
    const second = gate.enter("a").then((leave) => {
      order.push(2);
      return leave;
    });
    const third = gate.enter("a").then((leave) => {
      order.push(3);
      return leave;
    });
    (await gate.enter("b"))();
    assert.deepEqual(order, []);
    first();
    (await second)();
    (await third)();
    assert.deepEqual(order, [2, 3]);
    (await gate.enter("a"))();
  });

  /** Guards the queue's limit: a request that waits too long fails, and gives up its place in line. */
  it("refuses a request that has waited too long", async () => {
    const gate = new GameGate(1, 50);
    const leave = await gate.enter("a");
    await assert.rejects(gate.enter("a"), (error) => error instanceof GameBusyError && error.limit === "game_queue");
    leave();
    (await gate.enter("a"))();
  });
});
