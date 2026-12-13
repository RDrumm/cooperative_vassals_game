/**
 * Who may act for a seat: the account that holds it, nobody's account (`NO_PLAYER`), or no one at all while the seat is
 * frozen (#301). The kick that freezes a seat is in `inactivity.ts`.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";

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

/** Why a seat is frozen, as the other seats are told. */
export type FreezeReason = "inactivity" | "vote" | "qa";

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
