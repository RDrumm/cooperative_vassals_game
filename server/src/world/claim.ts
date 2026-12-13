/**
 * Claiming a frozen seat with an invite code (#302, design MH-13, architecture D1 and F2). The code names the game, the
 * server picks the lowest-numbered frozen seat, and the account takes it over as it stands: everything the game tracks
 * hangs off the seat, so nothing is copied. It runs under the game lock, so of two claims on one seat exactly one wins.
 *
 * A code that names no game, malformed, wrong or replaced, gets one answer (`invite_not_found`), which says nothing
 * about any game. The other refusals need the right code.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { hashCode, normalizeCode } from "./invite-code.ts";
import { startInactivityTimer } from "./inactivity.ts";
import { logAction, runCommand } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";

/** The event-log kind of a claim. */
export const SEAT_CLAIM = "seat_claim";
/** The one refusal of a code that names no game; the caller counts it against its limit. */
export const INVITE_NOT_FOUND = "invite_not_found";

export interface ClaimInput {
  /** The signed-in account. */
  accountId: string;
  /** What was typed; anything that is not a code is refused like a wrong one. */
  code: unknown;
  /** A client-generated UUID, already validated; repeating it returns the first reply. */
  idempotencyKey: string;
}

export interface ClaimReply {
  gameId: string;
  seat: number;
}

const REFUSALS = {
  [INVITE_NOT_FOUND]: [404, "That invite code does not work."],
  kicked_from_game: [409, "You were removed from that game and cannot rejoin it."],
  already_seated: [409, "You already have a seat in that game."],
  no_open_seat: [409, "That game has no seat to take over."],
  game_finished: [409, "The game is over."],
  key_in_use: [409, "That idempotency key was already used."],
} as const;

type Refusal = keyof typeof REFUSALS;

function refusal(code: Refusal): AppError {
  const [status, message] = REFUSALS[code];
  return new AppError(status, code, message);
}

async function earlierClaim(db: pg.Pool | pg.PoolClient, accountId: string, key: string): Promise<ClaimReply | null> {
  const found = await db.query<{ game_id: string; seat: number }>(
    "SELECT game_id, seat FROM claim_keys WHERE account_id = $1 AND idempotency_key = $2",
    [accountId, key],
  );
  const row = found.rows[0];
  return row === undefined ? null : { gameId: row.game_id, seat: row.seat };
}

/** Takes over the lowest-numbered frozen seat of the game the code names, or throws the refusal. */
export async function claimSeat(deps: WorldDeps, inviteKey: Buffer, input: ClaimInput): Promise<ClaimReply> {
  const { accountId } = input;
  const key = input.idempotencyKey.toLowerCase();
  const replay = await earlierClaim(deps.pool, accountId, key);
  if (replay !== null) {
    return replay;
  }
  const code = normalizeCode(input.code);
  if (code === null) {
    throw refusal(INVITE_NOT_FOUND);
  }
  const hash = hashCode(inviteKey, code);
  const named = await deps.pool.query<{ game_id: string }>("SELECT game_id FROM game_invites WHERE code_hash = $1", [
    hash,
  ]);
  const gameId = named.rows[0]?.game_id;
  if (gameId === undefined) {
    throw refusal(INVITE_NOT_FOUND);
  }

  // Refusals are returned, not thrown, so what the settle did (a kick, and with it a new host) is kept.
  const outcome = await runCommand<ClaimReply | Refusal>(deps, gameId, async ({ client, game, now }) => {
    const refused = (value: Refusal): { value: Refusal; changed: false } => ({ value, changed: false });
    const again = await earlierClaim(client, accountId, key);
    if (again !== null) {
      return { value: again, changed: false };
    }
    // Read again under the lock: the settle, or another command, may have replaced the code.
    const current = await client.query("SELECT 1 FROM game_invites WHERE game_id = $1 AND code_hash = $2", [
      game.id,
      hash,
    ]);
    if (current.rows.length === 0) {
      return refused(INVITE_NOT_FOUND);
    }
    if (game.status !== "running") {
      return refused("game_finished");
    }
    const kicked = await client.query("SELECT 1 FROM kicked_accounts WHERE game_id = $1 AND account_id = $2", [
      game.id,
      accountId,
    ]);
    if (kicked.rows.length > 0) {
      return refused("kicked_from_game");
    }
    const held = await client.query("SELECT 1 FROM seats WHERE game_id = $1 AND account_id = $2", [game.id, accountId]);
    if (held.rows.length > 0) {
      return refused("already_seated");
    }
    // A seat that never had a player is not frozen and cannot be claimed.
    const open = await client.query<{ index: number }>(
      "SELECT index FROM seats WHERE game_id = $1 AND frozen_reason IS NOT NULL ORDER BY index LIMIT 1",
      [game.id],
    );
    const seat = open.rows[0]?.index;
    if (seat === undefined) {
      return refused("no_open_seat");
    }
    await client.query("UPDATE seats SET account_id = $3, frozen_reason = NULL WHERE game_id = $1 AND index = $2", [
      game.id,
      seat,
      accountId,
    ]);
    await startInactivityTimer(client, game.config, game.id, seat, now);
    const stored = await client.query(
      `INSERT INTO claim_keys (account_id, idempotency_key, game_id, seat) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, idempotency_key) DO NOTHING`,
      [accountId, key, game.id, seat],
    );
    if (stored.rowCount === 0) {
      // The same key is claiming another game at this moment. Thrown, so the seat is given back.
      throw refusal("key_in_use");
    }
    await logAction(client, game.id, { kind: SEAT_CLAIM, payload: { seat } }, now, { accountId }, "system");
    return { value: { gameId: game.id, seat }, changed: true };
  });
  if (outcome === null) {
    throw refusal(INVITE_NOT_FOUND);
  }
  if (typeof outcome === "string") {
    throw refusal(outcome);
  }
  return outcome;
}
