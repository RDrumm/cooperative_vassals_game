/**
 * Settling (architecture A2, B1): bring one game up to "now" by processing every event due at or before the game's
 * current time, in (due time, sequence) order, inside one transaction guarded by a transaction-scoped advisory lock.
 * Nothing authoritative is cached between settles: each one loads the game's rows afresh.
 */
import type pg from "pg";
import { GameClock } from "./clock.ts";
import type { WallClock } from "./clock.ts";
import { GAME_COLUMNS, toGameRow } from "./game.ts";
import type { EventActor, GameRow, Json } from "./game.ts";
import { EDGES, SPACES } from "./map.ts";
import { Rng } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";

/** What a handler sees. `now` is the event's own due time: rules never read the wall clock. */
export interface EventContext {
  gameId: string;
  config: Ruleset;
  map: { spaces: typeof SPACES; edges: typeof EDGES };
  event: { id: string; kind: string; dueAt: number; payload: Json; sequence: number };
  now: number;
  rng: Rng;
  /** The settle's transaction, so a handler can write its own rows atomically with the event log. */
  client: pg.PoolClient;
  /** Queues a follow-up event. It may be due at or after `now`; if it is already due it runs in this same settle. */
  schedule: (kind: string, dueAt: number, payload?: Json) => Promise<void>;
}

/** Returns the outcome recorded in the event log. */
export type EventHandler = (context: EventContext) => Json | Promise<Json>;
export type EventHandlers = Readonly<Record<string, EventHandler>>;

export interface WorldDeps {
  pool: pg.Pool;
  wall: WallClock;
  handlers: EventHandlers;
  /**
   * Called after a settle that processed events has committed (never while the game lock is held). The server uses it
   * to start sending the pushes the settle queued. It must return at once and never throw; a throw is swallowed.
   */
  onSettled?: () => void;
}

/** Safety valve against a handler that schedules itself forever at an already-due time. */
export const MAX_EVENTS_PER_SETTLE = 100_000;

export interface SettleResult {
  /** False when the game does not exist. */
  found: boolean;
  processed: number;
  /** Game time after the settle. */
  gameNow: number;
  revision: number;
}

interface EventDbRow {
  id: string;
  due_at: string;
  kind: string;
  payload: Json;
  actor: EventActor;
  sequence: string;
}

/** Namespaces the advisory lock keys so they cannot collide with the migration lock. */
const LOCK_SEED = 7_424_002;

/** Takes the game's lock for the rest of the transaction, waiting if another settle holds it. */
export async function lockGame(client: pg.PoolClient, gameId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, $2))", [gameId, LOCK_SEED]);
}

/** What a command sees: the settled game inside the settle's transaction, with the game lock held. */
export interface CommandContext {
  client: pg.PoolClient;
  game: GameRow;
  /** Game time now. */
  now: number;
  rng: Rng;
}

/** `changed` is false when the command wrote nothing (an idempotent replay), so the revision does not move. */
export interface CommandOutcome<T> {
  value: T;
  changed: boolean;
}

interface Run<T> {
  mutate?: (clock: GameClock) => void;
  /** Runs after the first settle and any clock change; events it queues that are already due run in this settle. */
  enqueue?: (context: CommandContext) => Promise<void>;
  /** Writes an `event_log` row with actor `qa` for a clock change, which has no event of its own. */
  record?: { kind: string; payload: Json };
  /** Runs after the settle, in the same transaction. Throwing rolls everything back, including the settle. */
  command?: (context: CommandContext) => Promise<CommandOutcome<T>>;
}

async function inTransaction<T>(pool: pg.Pool, body: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const value = await body(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is broken: keep the original error and do not return this client to the pool.
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

/** Processes every event due at or before the clock's current time. Returns the count and the updated rng. */
async function drain(client: pg.PoolClient, game: GameRow, clock: GameClock, rng: Rng, deps: WorldDeps): Promise<number> {
  let processed = 0;
  // Fixed for the whole drain, so the result does not depend on how long the settle takes to run.
  const horizon = clock.now();
  for (;;) {
    const next = await client.query<EventDbRow>(
      `DELETE FROM events WHERE id = (
         SELECT id FROM events WHERE game_id = $1 AND due_at <= $2
         ORDER BY due_at, sequence LIMIT 1 FOR UPDATE
       ) RETURNING id, due_at, kind, payload, actor, sequence`,
      [game.id, horizon],
    );
    const row = next.rows[0];
    if (row === undefined) {
      return processed;
    }
    processed += 1;
    if (processed > MAX_EVENTS_PER_SETTLE) {
      throw new Error(`Game ${game.id} processed more than ${String(MAX_EVENTS_PER_SETTLE)} events in one settle`);
    }
    const dueAt = Number(row.due_at);
    const handler = deps.handlers[row.kind];
    if (handler === undefined) {
      throw new Error(`No handler for event kind "${row.kind}" (game ${game.id})`);
    }
    const outcome = await handler({
      gameId: game.id,
      config: game.config,
      map: { spaces: SPACES, edges: EDGES },
      event: { id: row.id, kind: row.kind, dueAt, payload: row.payload, sequence: Number(row.sequence) },
      now: dueAt,
      rng,
      client,
      schedule: async (kind, scheduledAt, payload = {}): Promise<void> => {
        if (!Number.isSafeInteger(scheduledAt) || scheduledAt < dueAt) {
          throw new RangeError("An event cannot be scheduled before the event that schedules it");
        }
        await client.query("INSERT INTO events (game_id, due_at, kind, payload) VALUES ($1, $2, $3, $4)", [
          game.id,
          scheduledAt,
          kind,
          JSON.stringify(payload),
        ]);
      },
    });
    await client.query(
      `INSERT INTO event_log (game_id, sequence, due_at, kind, payload, outcome, actor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [game.id, row.sequence, dueAt, row.kind, JSON.stringify(row.payload), JSON.stringify(outcome), row.actor],
    );
  }
}

/**
 * Appends something that happened without an event of its own to the event log: a QA clock change, or what a command
 * did at once. Its sequence comes from the events table's own counter, so it sorts with events.
 */
export async function logAction(
  client: pg.PoolClient,
  gameId: string,
  record: { kind: string; payload: Json },
  dueAt: number,
  outcome: Json,
  actor: EventActor,
): Promise<void> {
  await client.query(
    `INSERT INTO event_log (game_id, sequence, due_at, kind, payload, outcome, actor)
     VALUES ($1, nextval(pg_get_serial_sequence('events', 'sequence')), $2, $3, $4, $5, $6)`,
    [gameId, dueAt, record.kind, JSON.stringify(record.payload), JSON.stringify(outcome), actor],
  );
}

/** The shared body of every state-changing call: lock, load, settle, optionally change the clock, settle, save. */
async function runWithValue<T>(
  deps: WorldDeps,
  gameId: string,
  options: Run<T>,
): Promise<{ result: SettleResult; value: T | undefined }> {
  const outcome = await inTransaction(deps.pool, async (client) => {
    await lockGame(client, gameId);
    const loaded = await client.query<Parameters<typeof toGameRow>[0]>(
      `SELECT ${GAME_COLUMNS} FROM games WHERE id = $1`,
      [gameId],
    );
    const row = loaded.rows[0];
    if (row === undefined) {
      return { result: { found: false, processed: 0, gameNow: 0, revision: 0 }, value: undefined };
    }
    const game = toGameRow(row);
    // Wall time is read after the lock is held, so a settle that waited does not act on a stale instant.
    const clock = new GameClock(game.clock, deps.wall);
    const rng = new Rng(game.rngState);
    let processed = 0;
    let clockChanged = false;
    let value: T | undefined;
    let commandChanged = false;

    if (game.status === "running") {
      processed += await drain(client, game, clock, rng, deps);
      const before = clock.now();
      if (options.mutate !== undefined) {
        options.mutate(clock);
        clockChanged = true;
      }
      if (options.enqueue !== undefined) {
        await options.enqueue({ client, game, now: clock.now(), rng });
      }
      if (options.mutate !== undefined || options.enqueue !== undefined) {
        const settledAfter = await drain(client, game, clock, rng, deps);
        processed += settledAfter;
        if (options.record !== undefined) {
          const outcome = { gameNow: clock.now(), settledEvents: settledAfter };
          await logAction(client, game.id, options.record, before, outcome, "qa");
        }
      }
    }
    if (options.command !== undefined) {
      const outcome = await options.command({ client, game, now: clock.now(), rng });
      value = outcome.value;
      commandChanged = outcome.changed;
    }

    const changed = processed > 0 || clockChanged || commandChanged;
    if (changed) {
      const state = clock.snapshot();
      await client.query(
        `UPDATE games SET rng_state = $2, revision = revision + 1,
           clock_base_game_ms = $3, clock_base_wall_at = to_timestamp($4::double precision / 1000),
           clock_speed = $5, clock_paused = $6
         WHERE id = $1`,
        [gameId, rng.state, state.baseGameMs, state.baseWallMs, state.speed, state.paused],
      );
    }
    return {
      result: { found: true, processed, gameNow: clock.now(), revision: game.revision + (changed ? 1 : 0) },
      value,
    };
  });
  if (outcome.result.processed > 0 && deps.onSettled !== undefined) {
    try {
      deps.onSettled();
    } catch {
      // Push is best effort: it must never fail a settle that already committed.
    }
  }
  return outcome;
}

async function run(deps: WorldDeps, gameId: string, options: Run<never>): Promise<SettleResult> {
  return (await runWithValue(deps, gameId, options)).result;
}

/**
 * Settles the game, then runs a state-changing command in the same transaction under the game lock. Returns null
 * when the game does not exist. The command sees a running or finished game and must check the status itself.
 */
export async function runCommand<T>(
  deps: WorldDeps,
  gameId: string,
  command: (context: CommandContext) => Promise<CommandOutcome<T>>,
): Promise<T | null> {
  const { result, value } = await runWithValue(deps, gameId, { command });
  return result.found ? (value as T) : null;
}

/** Settles one game up to now. Every read and write path calls this first. */
export function settle(deps: WorldDeps, gameId: string): Promise<SettleResult> {
  return run(deps, gameId, {});
}

/** Settles, then pauses the clock. */
export function pauseGame(deps: WorldDeps, gameId: string): Promise<SettleResult> {
  return run(deps, gameId, { mutate: (clock) => { clock.pause(); } });
}

/** Settles, then resumes the clock. */
export function resumeGame(deps: WorldDeps, gameId: string): Promise<SettleResult> {
  return run(deps, gameId, { mutate: (clock) => { clock.resume(); } });
}

/** Settles, then changes the speed multiplier (events already due keep their old-speed timing). */
export function setGameSpeed(deps: WorldDeps, gameId: string, speed: number): Promise<SettleResult> {
  return run(deps, gameId, { mutate: (clock) => { clock.setSpeed(speed); } });
}

/** Settles, jumps game time forward by `durationMs`, then settles everything that became due, in order. */
export function advanceBy(deps: WorldDeps, gameId: string, durationMs: number): Promise<SettleResult> {
  return run(deps, gameId, { mutate: (clock) => { clock.advanceBy(durationMs); } });
}

/**
 * A QA action (architecture 10.2): settles, optionally changes the clock and queues events, settles again, and logs
 * a clock change with actor `qa`. Callers must have checked that the game is a sandbox game (`requireSandbox`). That
 * check happens outside the lock on purpose: the flag is immutable, and a game that finished meanwhile is skipped by
 * the `game.status === "running"` guard in `runWithValue`.
 */
export function runQaAction(
  deps: WorldDeps,
  gameId: string,
  options: Pick<Run<never>, "mutate" | "enqueue" | "record">,
): Promise<SettleResult> {
  return run(deps, gameId, options);
}
