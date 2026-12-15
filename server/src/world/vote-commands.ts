/**
 * The vote commands (#300, design MH-13, architecture F2): start a kick vote, say yes, take the yes back. Each needs an
 * account that holds a seat, carries an idempotency key, and runs under the game lock, so two last votes at once are
 * handled one after the other. A yes that completes a majority kicks in the same transaction.
 */
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { scheduleEvent } from "./game.ts";
import type { WorldMap } from "./game-map.ts";
import type { GameRow, Json } from "./game.ts";
import { passKickVotes } from "./inactivity.ts";
import { HOUR_MS, KICK_VOTE_EXPIRY } from "./kick-votes.ts";
import { holdsSeat, requireNotFrozen } from "./seat-access.ts";
import { runCommand } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The largest value the seat column holds; anything outside is no seat. */
const MAX_SEAT = 32_767;

export interface VoteCommandInput {
  gameId: string;
  /** The caller must already have checked that the account holds this seat. */
  fromSeat: number;
  /** The signed-in account: it must still hold `fromSeat` once the game is settled. Every voter is a player. */
  accountId: string;
  /** A client-generated UUID; repeating it returns the first result and changes nothing. */
  idempotencyKey: string;
}

/** The whole reply to a vote command: it does not say whether the vote passed. */
export interface VoteReply {
  voteId: string;
}

interface Acting {
  client: pg.PoolClient;
  game: GameRow;
  map: WorldMap;
  now: number;
}

interface Applied {
  voteId: string;
  changed: boolean;
}

/**
 * The shared body: the seat check, the frozen check, the replay, then the command itself. A refused command stores no
 * key and changes nothing.
 */
async function voteCommand(
  deps: WorldDeps,
  input: VoteCommandInput,
  apply: (acting: Acting) => Promise<Applied>,
): Promise<VoteReply> {
  const reply = await runCommand<VoteReply | null>(deps, input.gameId, async ({ client, game, map, now }) => {
    // First, and answered instead of thrown, so a kick the settle just made is kept.
    if (!(await holdsSeat(client, game.id, input.fromSeat, input.accountId))) {
      return { value: null, changed: false };
    }
    if (!UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    await requireNotFrozen(client, game.id, input.fromSeat);
    const earlier = await client.query<{ vote_id: string }>(
      "SELECT vote_id FROM kick_vote_keys WHERE game_id = $1 AND seat = $2 AND idempotency_key = $3",
      [game.id, input.fromSeat, key],
    );
    const first = earlier.rows[0];
    if (first !== undefined) {
      return { value: { voteId: first.vote_id }, changed: false };
    }
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const { voteId, changed } = await apply({ client, game, map, now });
    await client.query(
      "INSERT INTO kick_vote_keys (game_id, seat, idempotency_key, vote_id) VALUES ($1, $2, $3, $4)",
      [game.id, input.fromSeat, key, voteId],
    );
    return { value: { voteId }, changed };
  });
  if (reply === null) {
    throw gameNotFound();
  }
  return reply;
}

function ownVote(): AppError {
  return new AppError(409, "own_vote", "You cannot vote on kicking your own seat.");
}

/** Opens a vote against another held seat, with the starter's yes on it. It cannot pass on that yes alone. */
export function startKickVote(deps: WorldDeps, input: VoteCommandInput & { targetSeat: number }): Promise<VoteReply> {
  const { fromSeat, targetSeat } = input;
  return voteCommand(deps, input, async ({ client, game, map, now }) => {
    if (targetSeat === fromSeat) {
      throw ownVote();
    }
    const found =
      targetSeat >= 0 && targetSeat <= MAX_SEAT
        ? await client.query<{ account_id: string | null; frozen_reason: string | null }>(
            "SELECT account_id, frozen_reason FROM seats WHERE game_id = $1 AND index = $2",
            [game.id, targetSeat],
          )
        : null;
    const target = found?.rows[0];
    if (target === undefined) {
      throw new AppError(404, "seat_not_found", "That seat is not in this game.");
    }
    if (target.frozen_reason !== null) {
      throw new AppError(409, "seat_frozen", "That seat is frozen.");
    }
    if (target.account_id === null) {
      throw new AppError(409, "seat_empty", "That seat has no player.");
    }
    const expiresAt = now + game.config.kick_vote_hours * HOUR_MS;
    const created = await client.query<{ id: string }>(
      `INSERT INTO kick_votes (game_id, target_seat, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (game_id, target_seat) DO NOTHING RETURNING id`,
      [game.id, targetSeat, expiresAt],
    );
    const voteId = created.rows[0]?.id;
    if (voteId === undefined) {
      throw new AppError(409, "vote_already_open", "A vote against that seat is already open.");
    }
    await client.query("INSERT INTO kick_vote_yes (vote_id, seat) VALUES ($1, $2)", [voteId, fromSeat]);
    await scheduleEvent(client, game.id, KICK_VOTE_EXPIRY, expiresAt, { voteId });
    return { voteId, changed: true };
  });
}

/** The open vote with that id in this game; an ended, unknown or other game's vote is 404. */
async function openVote(client: pg.PoolClient, gameId: string, voteId: string): Promise<{ id: string; target: number }> {
  const found = UUID.test(voteId)
    ? await client.query<{ id: string; target_seat: number }>(
        "SELECT id, target_seat FROM kick_votes WHERE game_id = $1 AND id = $2",
        [gameId, voteId],
      )
    : null;
  const vote = found?.rows[0];
  if (vote === undefined) {
    throw new AppError(404, "vote_not_found", "That vote is not open.");
  }
  return { id: vote.id, target: vote.target_seat };
}

/** Adds the seat's yes; saying it again changes nothing. The yes that completes a majority kicks the target. */
export function voteYes(deps: WorldDeps, input: VoteCommandInput & { voteId: string }): Promise<VoteReply> {
  return voteCommand(deps, input, async ({ client, game, map, now }) => {
    const vote = await openVote(client, game.id, input.voteId);
    if (vote.target === input.fromSeat) {
      throw ownVote();
    }
    const added = await client.query(
      "INSERT INTO kick_vote_yes (vote_id, seat) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [vote.id, input.fromSeat],
    );
    const schedule = (kind: string, dueAt: number, payload?: Json): Promise<void> =>
      scheduleEvent(client, game.id, kind, dueAt, payload);
    await passKickVotes({ client, gameId: game.id, config: game.config, map, now, schedule });
    return { voteId: vote.id, changed: (added.rowCount ?? 0) > 0 };
  });
}

/** Takes the seat's yes back. The vote stays open, with no yes left if need be, until it expires. */
export function withdrawYes(deps: WorldDeps, input: VoteCommandInput & { voteId: string }): Promise<VoteReply> {
  return voteCommand(deps, input, async ({ client, game }) => {
    const vote = await openVote(client, game.id, input.voteId);
    if (vote.target === input.fromSeat) {
      throw ownVote();
    }
    const removed = await client.query("DELETE FROM kick_vote_yes WHERE vote_id = $1 AND seat = $2", [
      vote.id,
      input.fromSeat,
    ]);
    return { voteId: vote.id, changed: (removed.rowCount ?? 0) > 0 };
  });
}
