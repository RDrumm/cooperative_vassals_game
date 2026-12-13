/**
 * The inactivity kick (design MH-13, architecture D1, #299). A seat whose account has not opened the game (fetched its
 * view) for `inactivity_kick_days` days of game time is kicked: the seat's account is cleared and the (game, account)
 * pair is recorded, so the account can never take a seat in that game again (a database trigger, migration 0013).
 *
 * A kicked seat is frozen (#301): no orders or messages are accepted for it, its bearers still on the way out are
 * dropped, and every other seat's view names it and the reason. The one exception is the QA order (`orderAtOnce`), kept
 * as a tester tool (designer, 2026-12-12).
 *
 * Each occupied seat has one pending `seat_inactivity` event. Opening the game does not move it: when it fires, it
 * either kicks or queues itself again for the days that are left.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { dropOutboundBearers } from "./bearers.ts";
import type { BearerContext } from "./bearers.ts";
import type { Json } from "./game.ts";
import { scheduleEvent } from "./game.ts";
import type { Ruleset } from "./ruleset.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

export const SEAT_INACTIVITY = "seat_inactivity";

export const DAY_MS = 86_400_000;

function graceMs(config: Ruleset): number {
  return config.inactivity_kick_days * DAY_MS;
}

/** Call when an account takes a seat: counts as opening the game and queues the seat's first check. */
export async function startInactivityTimer(
  client: pg.PoolClient,
  config: Ruleset,
  gameId: string,
  seat: number,
  now: number,
): Promise<void> {
  await recordOpened(client, gameId, seat, now);
  await scheduleEvent(client, gameId, SEAT_INACTIVITY, now + graceMs(config), { seat });
}

/**
 * Passed in place of an account by a caller that acts for a seat without a player: QA view-as, system paths and tests.
 * A symbol, not null or an omitted argument, so no route can skip the seat check by leaving the account out or by
 * passing on an empty column.
 */
export const NO_PLAYER: unique symbol = Symbol("no player");

/** Who acts for a seat: the account that must still hold it, or nobody's (`NO_PLAYER`). */
export type SeatActor = string | typeof NO_PLAYER;

/** Whether the account holds that seat now. Call inside the transaction that acts on the answer. */
export async function holdsSeat(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  seat: number,
  accountId: string,
): Promise<boolean> {
  const result = await db.query("SELECT 1 FROM seats WHERE game_id = $1 AND index = $2 AND account_id = $3", [
    gameId,
    seat,
    accountId,
  ]);
  return result.rows.length > 0;
}

/** Records that the seat's account opened the game at this game time. */
export async function recordOpened(client: pg.PoolClient, gameId: string, seat: number, now: number): Promise<void> {
  await client.query("UPDATE seats SET last_opened_at = $3 WHERE game_id = $1 AND index = $2", [gameId, seat, now]);
}

/** Counts as every seated account opening the game now (QA `advance`, decided 2026-12-12). */
export async function recordAllOpened(client: pg.PoolClient, gameId: string, now: number): Promise<void> {
  await client.query("UPDATE seats SET last_opened_at = $2 WHERE game_id = $1 AND account_id IS NOT NULL", [
    gameId,
    now,
  ]);
}

/** Why a seat is frozen, as the other seats are told. */
export type FreezeReason = "inactivity" | "vote";

/** Refuses a command for a frozen seat (#301). Call under the game lock. */
export async function requireNotFrozen(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  const result = await client.query(
    "SELECT 1 FROM seats WHERE game_id = $1 AND index = $2 AND frozen_reason IS NOT NULL",
    [gameId, seat],
  );
  if (result.rows.length > 0) {
    throw new AppError(409, "seat_frozen", "That seat is frozen.");
  }
}

/**
 * Removes the account from its seat for good and freezes the seat: whatever it has on the way out is dropped. Returns
 * the account kicked, or null, doing nothing, when the seat has none. The ally vote (#300) kicks through this too,
 * with the reason "vote". Call under the game lock.
 */
export async function kickSeat(context: BearerContext, seat: number, reason: FreezeReason): Promise<string | null> {
  const { client, gameId, now } = context;
  const held = await client.query<{ account_id: string | null }>(
    "SELECT account_id FROM seats WHERE game_id = $1 AND index = $2",
    [gameId, seat],
  );
  const accountId = held.rows[0]?.account_id ?? null;
  if (accountId === null) {
    return null;
  }
  await client.query("INSERT INTO kicked_accounts (game_id, account_id, kicked_at) VALUES ($1, $2, $3)", [
    gameId,
    accountId,
    now,
  ]);
  await client.query("UPDATE seats SET account_id = NULL, frozen_reason = $3 WHERE game_id = $1 AND index = $2", [
    gameId,
    seat,
    reason,
  ]);
  // A kick by other means (#300) leaves this seat's check pending; it must not reach whoever takes the seat next.
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3", [
    gameId,
    SEAT_INACTIVITY,
    seat,
  ]);
  await dropOutboundBearers(context, seat);
  return accountId;
}

async function onSeatInactivity(context: EventContext): Promise<Json> {
  const { client, config, gameId, now, event, schedule } = context;
  const { seat } = event.payload as { seat: number };
  const result = await client.query<{ account_id: string | null; last_opened_at: string }>(
    "SELECT account_id, last_opened_at FROM seats WHERE game_id = $1 AND index = $2",
    [gameId, seat],
  );
  const row = result.rows[0];
  if (row === undefined || row.account_id === null) {
    return { seat, kicked: false };
  }
  const dueAt = Number(row.last_opened_at) + graceMs(config);
  if (dueAt > now) {
    await schedule(SEAT_INACTIVITY, dueAt, { seat });
    return { seat, kicked: false, nextCheckAt: dueAt };
  }
  return { seat, kicked: true, accountId: await kickSeat(context, seat, "inactivity") };
}

export const inactivityHandlers: EventHandlers = { [SEAT_INACTIVITY]: onSeatInactivity };
