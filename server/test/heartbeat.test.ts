/**
 * Server downtime (design MH-24, decided 2026-12-12): game time stands still while the server is down. Covers that a
 * gap longer than the inactivity grace period kicks nobody, that everything in flight resumes where it stopped, which
 * clocks are moved and by how much, that one gap is never skipped twice, and the running server's heartbeat.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type pg from "pg";
import { DEFAULT_LIMITS, createPool } from "../src/db.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import {
  ALIVE_MARGIN_MS,
  BEAT_REPLY_MARGIN_MS,
  Heartbeat,
  beat,
  markStopped,
  recoverDowntime,
} from "../src/world/heartbeat.ts";
import { DAY_MS } from "../src/world/inactivity.ts";
import { qaPause, qaResume, qaSetSpeed } from "../src/world/qa.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { FLAT_GROUND, createTestDatabase, testDatabaseUrl } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** The default inactivity grace period. */
const N = 3 * DAY_MS;
const OUTAGE = 10 * DAY_MS;
const HOUR = 3_600_000;

describe("server downtime", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let accountId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    const account = await db.pool.query<{ id: string }>(
      "INSERT INTO accounts (display_name, token_hash) VALUES ('Alice', '\\x00') RETURNING id",
    );
    accountId = (account.rows[0] as { id: string }).id;
  });
  afterEach(async () => {
    await db.close();
  });

  const newGame = (sandbox = false): Promise<string> =>
    createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox, accountIds: [accountId], ruleset: FLAT_GROUND });

  async function gameNow(gameId: string): Promise<number> {
    return (await settle(world, gameId)).gameNow;
  }

  async function seated(gameId: string): Promise<boolean> {
    const result = await db.pool.query<{ account_id: string | null }>(
      "SELECT account_id FROM seats WHERE game_id = $1 AND index = 0",
      [gameId],
    );
    return result.rows[0]?.account_id === accountId;
  }

  async function revision(gameId: string): Promise<number> {
    const result = await db.pool.query<{ revision: string }>("SELECT revision FROM games WHERE id = $1", [gameId]);
    return Number(result.rows[0]?.revision);
  }

  async function aliveUntil(): Promise<number | null> {
    const result = await db.pool.query<{ alive_until: string }>("SELECT alive_until FROM server_heartbeat");
    return result.rows[0] === undefined ? null : Number(result.rows[0].alive_until);
  }

  /** The server runs for `ms`, is down for `gap`, and starts again. */
  async function outage(ms: number, gap = OUTAGE): Promise<number> {
    wall.advance(ms);
    await beat(db.pool, wall);
    wall.advance(gap);
    return recoverDowntime(db.pool, wall);
  }

  /**
   * Guards the reason for it all: an outage longer than the grace period kicks nobody, and the time already idle
   * before the outage still counts afterwards.
   */
  it("does not count an outage towards the inactivity kick", async () => {
    const gameId = await newGame();
    assert.equal(await outage(DAY_MS), 1);
    assert.equal(await gameNow(gameId), DAY_MS + ALIVE_MARGIN_MS);
    assert.ok(await seated(gameId));
    wall.advance(N - DAY_MS - ALIVE_MARGIN_MS - 1);
    await settle(world, gameId);
    assert.ok(await seated(gameId));
    wall.advance(1);
    await settle(world, gameId);
    assert.equal(await seated(gameId), false);
  });

  /** Guards that the whole world freezes, not only the inactivity timer: a unit under way carries on from its hop. */
  it("leaves what is in flight where it was", async () => {
    const gameId = await newGame();
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "hub" });
    await setUnitDestination(world, { gameId, unitId, destination: "a2" });
    const space = async (): Promise<string> =>
      (await db.pool.query<{ space: string }>("SELECT space FROM units WHERE id = $1", [unitId])).rows[0]?.space ?? "";
    await outage(100_000);
    await settle(world, gameId);
    assert.equal(await space(), "hub");
    const left = FLAT_GROUND.unit_seconds_per_hop * 1000 - 100_000 - ALIVE_MARGIN_MS;
    wall.advance(left - 1);
    await settle(world, gameId);
    assert.equal(await space(), "hub");
    wall.advance(1);
    await settle(world, gameId);
    assert.equal(await space(), "a2");
  });

  /** Guards against time running backwards: a restart inside the margin moves no clock and no revision. */
  it("changes nothing for a restart inside the margin", async () => {
    const gameId = await newGame();
    wall.advance(HOUR);
    await beat(db.pool, wall);
    const before = await revision(gameId);
    wall.advance(ALIVE_MARGIN_MS);
    assert.equal(await recoverDowntime(db.pool, wall), 0);
    assert.equal(await revision(gameId), before);
    assert.equal(await gameNow(gameId), HOUR + ALIVE_MARGIN_MS);
  });

  /** Guards a start that served nothing (the port was taken): it is downtime, and the earlier gap is not skipped twice. */
  it("skips each gap once, and counts a start that could not listen as downtime", async () => {
    const gameId = await newGame();
    await outage(HOUR);
    const resumedAt = await gameNow(gameId);
    await markStopped(db.pool, wall);
    wall.advance(HOUR);
    await recoverDowntime(db.pool, wall);
    assert.equal(await gameNow(gameId), resumedAt);
  });

  /** Guards against time running backwards: a process that dies before its first beat takes back nothing it showed. */
  it("never takes back time after a start that died before its first beat", async () => {
    const gameId = await newGame();
    await outage(HOUR);
    wall.advance(ALIVE_MARGIN_MS - 1);
    const seen = await gameNow(gameId);
    await recoverDowntime(db.pool, wall);
    assert.equal(await gameNow(gameId), seen);
  });

  /** Guards the start itself: one running game with a ruleset this server cannot read does not stop it. */
  it("starts, and moves every clock, when a game has a ruleset it cannot read", async () => {
    const old = await newGame();
    const current = await newGame();
    await db.pool.query(
      "UPDATE games SET config = jsonb_set(config - 'inactivity_kick_days', '{version}', '4') WHERE id = $1",
      [old],
    );
    assert.equal(await outage(HOUR), 2);
    assert.equal(await gameNow(current), HOUR + ALIVE_MARGIN_MS);
    const log = await db.pool.query<{ outcome: unknown }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'server_downtime'",
      [old],
    );
    assert.deepEqual(log.rows, [{ outcome: { gameNow: HOUR + ALIVE_MARGIN_MS } }]);
  });

  /** Guards a game made, or re-based by QA, after the last beat: only the time after that is skipped. */
  it("skips no more than the time since the game's clock was last set", async () => {
    await beat(db.pool, wall);
    wall.advance(HOUR);
    const gameId = await newGame();
    wall.advance(HOUR);
    await recoverDowntime(db.pool, wall);
    assert.equal(await gameNow(gameId), 0);
    wall.advance(5);
    assert.equal(await gameNow(gameId), 5);
  });

  /** Guards speed, pause and status: the gap is wall time, and a stopped clock has nothing to skip. */
  it("skips wall time in a sped-up game and leaves paused and finished games alone", async () => {
    const fast = await newGame(true);
    await qaSetSpeed(world, fast, 4);
    const paused = await newGame(true);
    wall.advance(HOUR);
    await qaPause(world, paused);
    const finished = await newGame();
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [finished]);
    const before = [await revision(paused), await revision(finished)];
    assert.equal(await outage(0), 1);
    assert.equal(await gameNow(fast), 4 * (HOUR + ALIVE_MARGIN_MS));
    assert.deepEqual([await revision(paused), await revision(finished)], before);
    await qaResume(world, paused);
    assert.equal(await gameNow(paused), HOUR);
  });

  /** Guards the client's view and the record: the revision moves once and the skip is in the event log. */
  it("moves the revision and logs the skip", async () => {
    const gameId = await newGame();
    const before = await revision(gameId);
    await outage(HOUR);
    assert.equal(await revision(gameId), before + 1);
    const log = await db.pool.query<{ due_at: string; actor: string; payload: unknown; outcome: unknown }>(
      "SELECT due_at, actor, payload, outcome FROM event_log WHERE game_id = $1 AND kind = 'server_downtime'",
      [gameId],
    );
    const resumedAt = HOUR + ALIVE_MARGIN_MS;
    assert.deepEqual(log.rows, [
      {
        due_at: String(resumedAt),
        actor: "system",
        payload: { downtimeMs: OUTAGE - ALIVE_MARGIN_MS },
        outcome: { gameNow: resumedAt },
      },
    ]);
  });

  /** Guards the first start with no record: nothing can be known to skip, and the server is marked alive. */
  it("skips nothing on the first start", async () => {
    const gameId = await newGame();
    wall.advance(HOUR);
    assert.equal(await recoverDowntime(db.pool, wall), 0);
    assert.equal(await aliveUntil(), wall.nowMs() + ALIVE_MARGIN_MS);
    assert.equal(await gameNow(gameId), HOUR);
  });

  /** Guards the running server's record: written at once and again on the interval, and no more after stopping. */
  it("beats at once, then on the interval, until stopped", async () => {
    const errors: unknown[] = [];
    const heartbeat = new Heartbeat(db.pool, wall, (error) => errors.push(error), 5);
    // Stopped even when an assertion fails: a live interval would keep the test process from ending.
    try {
      await heartbeat.start();
      assert.equal(await aliveUntil(), wall.nowMs() + ALIVE_MARGIN_MS);
      wall.advance(HOUR);
      const deadline = Date.now() + 5_000;
      while ((await aliveUntil()) !== wall.nowMs() + ALIVE_MARGIN_MS) {
        assert.ok(Date.now() < deadline, "no beat on the interval");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally {
      await heartbeat.stop();
    }
    wall.advance(HOUR);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await aliveUntil(), wall.nowMs() - HOUR + ALIVE_MARGIN_MS);
    assert.deepEqual(errors, []);
  });

  /** Guards a database hiccup: a failed beat is reported and does not take the server down. */
  it("reports a failed beat", async () => {
    await db.pool.query("DROP TABLE server_heartbeat");
    const errors: unknown[] = [];
    const heartbeat = new Heartbeat(db.pool, wall, (error) => errors.push(error), HOUR);
    await heartbeat.start();
    await heartbeat.stop();
    assert.equal(errors.length, 1);
  });

  /**
   * A way to the database that can stop passing replies back on the connections open now, as a silently dropped
   * connection does: what is sent still arrives, nothing comes back and nothing closes.
   */
  async function createProxy(): Promise<{ url: string; silence(): void; firstClosed(): boolean; close(): void }> {
    const target = new URL(testDatabaseUrl());
    const links: { near: net.Socket; far: net.Socket }[] = [];
    const server = net.createServer((near) => {
      const far = net.connect(Number(target.port || 5432), target.hostname);
      for (const socket of [near, far]) {
        socket.on("error", () => undefined);
      }
      near.on("close", () => far.destroy());
      near.pipe(far);
      far.pipe(near);
      links.push({ near, far });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = new URL(target);
    url.hostname = "127.0.0.1";
    url.port = String((server.address() as net.AddressInfo).port);
    url.searchParams.set("options", `-c search_path=${db.schema}`);
    return {
      url: url.href,
      silence: (): void => {
        for (const { near, far } of links) {
          far.unpipe(near);
        }
      },
      firstClosed: (): boolean => links[0]?.near.destroyed === true,
      close: (): void => {
        for (const { near } of links) {
          near.destroy();
        }
        server.close();
      },
    };
  }

  async function eventually(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!(await done())) {
      assert.ok(Date.now() < deadline, what);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /**
   * Guards against a silently dropped connection stopping every later beat without a word (#425). Real pg and real
   * timers, so it takes the reply limit's few seconds.
   */
  it("gives up on a beat that gets no reply, reports it and beats again", async () => {
    const proxy = await createProxy();
    const limits = { ...DEFAULT_LIMITS, statementMs: 1_000 };
    const pool = createPool(proxy.url, () => undefined, limits);
    const errors: Error[] = [];
    const heartbeat = new Heartbeat(pool, wall, (error) => errors.push(error as Error), 20);
    try {
      await heartbeat.start();
      proxy.silence();
      const silencedAt = Date.now();
      await eventually(() => errors.length > 0, "the unanswered beat was not given up");
      assert.equal(errors[0]?.message, "Query read timeout");
      // Not before the database's own limit has had the time to cancel a slow statement.
      assert.ok(Date.now() - silencedAt > limits.statementMs + BEAT_REPLY_MARGIN_MS - 500, "given up too early");
      // The connection is destroyed, not pooled again.
      await eventually(() => proxy.firstClosed(), "the silent connection was kept");
      wall.advance(HOUR);
      const next = wall.nowMs() + ALIVE_MARGIN_MS;
      await eventually(async () => (await aliveUntil()) === next, "no beat after the lost one");
    } finally {
      // Cut first, so that a beat still waiting fails and stop() returns.
      proxy.close();
      await heartbeat.stop();
      await pool.end();
    }
  });
});

describe("heartbeat with a slow database", () => {
  const INTERVAL = 1_000;

  /** A write the heartbeat has sent and the database has not answered yet. */
  interface Write {
    aliveUntil: number;
    finish(): void;
    fail(error: Error): void;
  }

  let wall: FakeWallClock;
  let writes: Write[];
  let stored: number | null;
  let errors: unknown[];
  let heartbeat: Heartbeat;

  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval"] });
    wall = new FakeWallClock();
    writes = [];
    stored = null;
    errors = [];
    // The test decides when each write lands, so no database and no real time are needed.
    const pool = {
      query: ({ values: [aliveUntil] }: { values: [number] }): Promise<void> =>
        new Promise((resolve, reject) => {
          const finish = (): void => {
            stored = aliveUntil;
            resolve();
          };
          writes.push({ aliveUntil, finish, fail: reject });
        }),
    } as unknown as pg.Pool;
    heartbeat = new Heartbeat(pool, wall, (error) => errors.push(error), INTERVAL);
  });
  afterEach(() => {
    mock.timers.reset();
  });

  /** Lets everything that follows an answered write run. */
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  /** Guards the stored time against going backwards: a slow beat must not land after a newer one (#425). */
  it("does not let an older beat replace a newer one", async () => {
    const started = heartbeat.start();
    wall.advance(HOUR);
    mock.timers.tick(INTERVAL);
    // Whatever was sent lands newest first, oldest last.
    for (const write of [...writes].reverse()) {
      write.finish();
    }
    await started;
    await flush();
    assert.equal(stored, Math.max(...writes.map((write) => write.aliveUntil)));
    // The next tick beats again, with the time as it is by then.
    mock.timers.tick(INTERVAL);
    writes.at(-1)?.finish();
    await heartbeat.stop();
    assert.equal(stored, wall.nowMs() + ALIVE_MARGIN_MS);
  });

  /** Guards shutdown: a skipped tick must not make stop() return before the beat in progress has finished. */
  it("waits on stop for the beat in progress after skipping a tick", async () => {
    const started = heartbeat.start();
    mock.timers.tick(INTERVAL);
    assert.equal(writes.length, 1);
    let stopped = false;
    const stopping = heartbeat.stop().then(() => {
      stopped = true;
    });
    await flush();
    assert.equal(stopped, false);
    writes[0]?.finish();
    await stopping;
    await started;
  });

  /** Guards recovery: a beat that fails is reported and does not hold back the later ones. */
  it("beats again after a failed beat", async () => {
    const started = heartbeat.start();
    const failure = new Error("database lost");
    writes[0]?.fail(failure);
    await started;
    await flush();
    mock.timers.tick(INTERVAL);
    assert.equal(writes.length, 2);
    writes[1]?.finish();
    await heartbeat.stop();
    assert.deepEqual(errors, [failure]);
    assert.equal(stored, wall.nowMs() + ALIVE_MARGIN_MS);
  });
});
