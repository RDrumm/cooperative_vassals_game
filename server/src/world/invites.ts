/**
 * The host of a game and its invite code in the database (#302, design MH-13, architecture D1). The host is seat 0 when
 * the game is created. When the host's seat freezes, the role passes to the lowest-numbered seat that still has a
 * player, or to nobody, and the code is deleted. A new code is made when the new host next reads the game, so the old
 * one stops working at the change itself and the freeze needs no server key.
 * A game with no row (no player in seat 0 at creation) has no host.
 */
import type pg from "pg";
import { decryptCode, encryptCode, formatCode, generateCode, hashCode } from "./invite-code.ts";

/** Call inside the game's creation transaction, after its seats. */
export async function createInvite(client: pg.PoolClient, gameId: string, hostSeat: number): Promise<void> {
  await client.query("INSERT INTO game_invites (game_id, host_seat) VALUES ($1, $2)", [gameId, hostSeat]);
}

/**
 * If `frozenSeat` was the host, passes the role on and deletes the code. Call under the game lock, after the seat has
 * lost its player.
 */
export async function handOverHost(client: pg.PoolClient, gameId: string, frozenSeat: number): Promise<void> {
  await client.query(
    `UPDATE game_invites SET
       host_seat = (SELECT min(index) FROM seats WHERE game_id = $1 AND account_id IS NOT NULL),
       code_encrypted = NULL, code_hash = NULL
     WHERE game_id = $1 AND host_seat = $2`,
    [gameId, frozenSeat],
  );
}

/**
 * Makes the game's code if `seat` is the host and there is none this key can read. Returns whether it did. Call under
 * the game lock. `draw` is how a code is picked; only tests pass another.
 */
export async function ensureCode(
  client: pg.PoolClient,
  key: Buffer,
  gameId: string,
  seat: number,
  draw: () => string = generateCode,
): Promise<boolean> {
  const found = await client.query<{ code_encrypted: Buffer | null }>(
    "SELECT code_encrypted FROM game_invites WHERE game_id = $1 AND host_seat = $2",
    [gameId, seat],
  );
  const row = found.rows[0];
  if (row === undefined || (row.code_encrypted !== null && decryptCode(key, gameId, row.code_encrypted) !== null)) {
    return false;
  }
  // Retried on a collision with another game's code, so one code never names two games.
  let code = draw();
  while ((await client.query("SELECT 1 FROM game_invites WHERE code_hash = $1", [hashCode(key, code)])).rows.length > 0) {
    code = draw();
  }
  await client.query("UPDATE game_invites SET code_encrypted = $2, code_hash = $3 WHERE game_id = $1", [
    gameId,
    encryptCode(key, gameId, code),
    hashCode(key, code),
  ]);
  return true;
}

export interface Invite {
  hostSeat: number | null;
  /** As shown to the host; null when there is none or no key to read it. */
  code: string | null;
}

/** The invite as far as `seat` may read it: the row is read only when that seat is the host. */
export async function loadInvite(
  db: pg.Pool | pg.PoolClient,
  key: Buffer | null,
  gameId: string,
  seat: number,
): Promise<Invite> {
  const found = await db.query<{ code_encrypted: Buffer | null }>(
    "SELECT code_encrypted FROM game_invites WHERE game_id = $1 AND host_seat = $2",
    [gameId, seat],
  );
  const row = found.rows[0];
  if (row === undefined) {
    return { hostSeat: null, code: null };
  }
  const code = key === null || row.code_encrypted === null ? null : decryptCode(key, gameId, row.code_encrypted);
  return { hostSeat: seat, code: code === null ? null : formatCode(code) };
}
