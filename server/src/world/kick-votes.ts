/**
 * The open ally kick votes (#300, design MH-13): their tallies, expiry and clean-up. The commands are in
 * `vote-commands.ts`; the kick a passed vote causes is in `inactivity.ts`.
 *
 * A vote passes once its yes votes reach `votesNeeded` of the other held seats (frozen and unfilled seats neither vote
 * nor count). A vote stores no starter, though `kick_vote_keys` keeps every seat that acted on it (start, yes or
 * withdraw). No view or reply names another seat's act, and a tally never names a voter.
 */
import type pg from "pg";
import type { Json } from "./game.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

export const KICK_VOTE_EXPIRY = "kick_vote_expiry";

export const HOUR_MS = 3_600_000;

/**
 * The yes votes a vote needs, given the held seats without the target: more than half of them, and never fewer than 2
 * (designer, 2026-12-13), so no vote passes on the starter's yes alone.
 */
export function votesNeeded(otherHeldSeats: number): number {
  return Math.max(2, Math.floor(otherHeldSeats / 2) + 1);
}

/** What one seat may know of an open vote. */
export interface KickVote {
  voteId: string;
  target: number;
  yes: number;
  needed: number;
  /** Whether the viewing seat's own yes is in. */
  youVoted: boolean;
}

interface TallyRow {
  vote_id: string;
  target: number;
  yes: number;
  held: number;
  you_voted: boolean;
}

/**
 * The game's open votes, oldest first, tallied for `viewerSeat`. No other seat's yes is read out, so a view cannot leak
 * who voted.
 */
export async function loadKickVotes(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  viewerSeat: number,
): Promise<KickVote[]> {
  const result = await db.query<TallyRow>(
    `SELECT v.id AS vote_id, v.target_seat AS target,
       (SELECT count(*)::int FROM kick_vote_yes y WHERE y.vote_id = v.id) AS yes,
       (SELECT count(*)::int FROM seats s WHERE s.game_id = v.game_id AND s.index <> v.target_seat
          AND s.account_id IS NOT NULL AND s.frozen_reason IS NULL) AS held,
       EXISTS (SELECT 1 FROM kick_vote_yes y WHERE y.vote_id = v.id AND y.seat = $2) AS you_voted
     FROM kick_votes v WHERE v.game_id = $1 ORDER BY v.sequence`,
    [gameId, viewerSeat],
  );
  return result.rows.map((row) => ({
    voteId: row.vote_id,
    target: row.target,
    yes: row.yes,
    needed: votesNeeded(row.held),
    youVoted: row.you_voted,
  }));
}

/** The target of the oldest open vote that has its majority, or null. */
export async function passedVoteTarget(client: pg.PoolClient, gameId: string): Promise<number | null> {
  // No seat is -1: only the tallies matter here.
  const votes = await loadKickVotes(client, gameId, -1);
  return votes.find((vote) => vote.yes >= vote.needed)?.target ?? null;
}

async function dropExpiry(client: pg.PoolClient, gameId: string, voteId: string): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'voteId' = $3", [
    gameId,
    KICK_VOTE_EXPIRY,
    voteId,
  ]);
}

/**
 * A seat that freezes leaves the votes: the one against it closes, and its yes on the others is taken out. Whoever
 * takes the seat next (#302) starts clean.
 */
export async function removeSeatFromVotes(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  const closed = await client.query<{ id: string }>(
    "DELETE FROM kick_votes WHERE game_id = $1 AND target_seat = $2 RETURNING id",
    [gameId, seat],
  );
  for (const { id } of closed.rows) {
    await dropExpiry(client, gameId, id);
  }
  await client.query(
    "DELETE FROM kick_vote_yes y USING kick_votes v WHERE y.vote_id = v.id AND v.game_id = $1 AND y.seat = $2",
    [gameId, seat],
  );
}

async function onVoteExpiry({ client, gameId, event }: EventContext): Promise<Json> {
  const { voteId } = event.payload as { voteId: string };
  const closed = await client.query("DELETE FROM kick_votes WHERE game_id = $1 AND id = $2", [gameId, voteId]);
  return { voteId, expired: (closed.rowCount ?? 0) > 0 };
}

export const kickVoteHandlers: EventHandlers = { [KICK_VOTE_EXPIRY]: onVoteExpiry };
