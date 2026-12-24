/**
 * One stuck game must not hold up the others (#387). One game's lock is held from outside the server, as a hung settle
 * would hold it, and another game's requests and timed events must still go through. The app runs on the pool from
 * `createPool`, the one the server uses, pointed at the test's own schema.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { buildApp } from "../src/app.ts";
import { createPool } from "../src/db.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { lockGame } from "../src/world/settle.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { SettleTimer } from "../src/world/timer.ts";
import { createTestDatabase, defineHandlers, payloadText, testConfig, testDatabaseUrl } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** More requests for the stuck game than the server's pool has connections. */
const STUCK_REQUESTS = 12;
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

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("options", `-c search_path=${db.schema}`);
    pool = createPool(url.href, () => undefined);
    wall = new FakeWallClock();
    app = await buildApp({ config: testConfig(), pool, wall });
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

  async function view(player: Player): Promise<number> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${player.gameId}/view`,
      headers: { authorization: `Bearer ${player.token}` },
    });
    return response.statusCode;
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

  function startTimer(): void {
    const deps: WorldDeps = { pool, wall, handlers };
    const timer = new SettleTimer(deps, { onError: (): undefined => undefined });
    timers.push(timer);
    timer.start();
  }

  /** Waits until the handler has seen `note`, or gives up. */
  async function waitForNote(note: string): Promise<boolean> {
    const deadline = Date.now() + GIVE_UP_MS;
    while (Date.now() < deadline) {
      if (settled.includes(note)) {
        return true;
      }
      await sleep(20);
    }
    return false;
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
    assert.ok(await waitForNote("other"), "the other game's event was not settled");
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
    assert.ok(await waitForNote("other"), "the other game's event was not settled");
    assert.deepEqual(settled, ["other"]);
    assert.ok((await lockWaiters(first)) > 0, "the timer is still waiting for the locked game");
  });
});
