/**
 * The inactivity kick (design MH-13, architecture D1, #299). A seat whose account has not opened the game (fetched its
 * view) for `inactivity_kick_days` days of game time is kicked: the seat's account is cleared and the (game, account)
 * pair is recorded, so the account can never take a seat in that game again (a database trigger, migration 0013).
 *
 * Allies can also vote a seat out (#300, `kick-votes.ts`); a passed vote kicks through here.
 *
 * If the kicked seat was the host, the host role passes on and the invite code goes (#302, `invites.ts`).
 *
 * A kicked seat is frozen (#301): no orders or messages are accepted for it, what waits for a bearer is dropped
 * (#496), its bearers still on the way out are dropped, and every other seat's view names it and the reason. The one
 * exception is the QA order (`orderAtOnce`), kept as a tester tool (designer, 2026-12-12).
 *
 * Each occupied seat has one pending `seat_inactivity` event. Opening the game does not move it: when it fires, it
 * either kicks or queues itself again for the days that are left.
 */
import type pg from "pg";
import { dropOutboundBearers } from "./bearers.ts";
import type { BearerContext } from "./bearers.ts";
import { dropQueuedSends } from "./send-queue-store.ts";
import type { Json } from "./game.ts";
import { scheduleEvent } from "./game.ts";
import { handOverHost } from "./invites.ts";
import { passedVoteTarget, removeSeatFromVotes } from "./kick-votes.ts";
import type { Ruleset } from "./ruleset.ts";
import type { FreezeReason } from "./seat-access.ts";
import { logAction } from "./settle.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

export const SEAT_INACTIVITY = "seat_inactivity";
/** The event-log kind for a kick that an ally vote caused (#300). */
export const VOTE_KICK = "vote_kick";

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

async function dropPendingCheck(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3", [
    gameId,
    SEAT_INACTIVITY,
    seat,
  ]);
}

/**
 * Moves an occupied seat's last-opened time to `openedAt` (the QA tool, #303) and replaces its pending check with one
 * a grace period after that, due at once when that is already past. Call from an event handler, under the game lock.
 */
export async function setLastOpened(context: EventContext, seat: number, openedAt: number): Promise<void> {
  const { client, config, gameId, now, schedule } = context;
  await recordOpened(client, gameId, seat, openedAt);
  await dropPendingCheck(client, gameId, seat);
  await schedule(SEAT_INACTIVITY, Math.max(openedAt + graceMs(config), now), { seat });
}

/**
 * Removes the account from its seat for good and freezes the seat: whatever it has on the way out is dropped and it
 * leaves the open votes. Returns the account kicked, or null, doing nothing, when the seat has none.
 */
async function freezeSeat(context: BearerContext, seat: number, reason: FreezeReason): Promise<string | null> {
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
  await dropPendingCheck(client, gameId, seat);
  await removeSeatFromVotes(client, gameId, seat);
  await handOverHost(client, gameId, seat);
  // Before the bearers turn for home, so that none arriving sends what waited.
  await dropQueuedSends(client, gameId, seat);
  await dropOutboundBearers(context, seat);
  return accountId;
}

/**
 * Kicks the target of every open vote that has its majority, oldest vote first, checking again after each kick: one
 * freeze can give another vote its majority (designer, 2026-12-13). Call under the game lock.
 */
export async function passKickVotes(context: BearerContext): Promise<void> {
  const { client, gameId, now } = context;
  for (;;) {
    const target = await passedVoteTarget(client, gameId);
    if (target === null) {
      return;
    }
    const accountId = await freezeSeat(context, target, "vote");
    if (accountId === null) {
      throw new Error(`A vote is open against seat ${String(target)}, which has no player (game ${gameId})`);
    }
    await logAction(client, gameId, { kind: VOTE_KICK, payload: { seat: target } }, now, { accountId }, "system");
  }
}

/**
 * Kicks a seat (see `freezeSeat`), then passes any vote that a smaller electorate now carries. Every kick goes through
 * here: inactivity, and the forced QA kick (#303) with the reason "qa". Call under the game lock.
 */
export async function kickSeat(context: BearerContext, seat: number, reason: FreezeReason): Promise<string | null> {
  const accountId = await freezeSeat(context, seat, reason);
  if (accountId !== null) {
    await passKickVotes(context);
  }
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
