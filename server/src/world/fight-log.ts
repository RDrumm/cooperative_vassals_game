/**
 * The combat log (#417, designer 2026-12-26): a seat's past fights, round by round.
 *
 * What a seat is told is decided when a round is written (`recordRound`): one row per seat whose own Soldiers rolled
 * in it, holding only what that seat may know. A round without a Soldier of its own leaves no row, whatever the seat
 * could see, and intel changes nothing, since a running fight is visible without it. Its own rolls and hits are in the
 * row, never another seat's. Whom the raider hit is in it: the seat number and whether that Soldier fell, which the
 * view showed while it happened. So is what applied
 * to the round's hit chances (`fight-rules.ts`), which the view showed too.
 *
 * A fight joins the seat's list when the seat's part is over (`closeReports`): its last Soldier there is gone, or the
 * fight ended. A seat that comes back into a fight it left starts a second entry. It stays `fight_log_hours` game hours
 * from then. Old rows are left out on read and deleted when a later round is written; there is no event for it.
 */
import type pg from "pg";
import { gameNotFound } from "../errors.ts";
import { GameClock } from "./clock.ts";
import { loadGame } from "./game.ts";
import { gameTransaction } from "./game-gate.ts";
import { NO_PLAYER, holdsSeat } from "./seat-access.ts";
import type { SeatActor } from "./seat-access.ts";
import { settle } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";
import type { SpaceId } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";
import type { FightModifiers } from "./fight-rules.ts";

const HOUR_MS = 3_600_000;

/** One round as the rules ran it, every seat's part included. */
export interface FoughtRound {
  fightId: string;
  space: SpaceId;
  at: number;
  /** The Soldiers that rolled, and whether each hit. */
  soldiers: readonly { seat: number; hit: boolean }[];
  /** The Soldier the raider hit, or null when it missed. */
  struck: { seat: number; unitId: string; destroyed: boolean } | null;
  raiderDestroyed: boolean;
  modifiers: FightModifiers;
}

/** Stores each taking-part seat's own version of the round, and drops the rows that are past keeping. */
export async function recordRound(
  client: pg.PoolClient,
  gameId: string,
  config: Pick<Ruleset, "fight_log_hours">,
  round: FoughtRound,
): Promise<void> {
  await client.query("DELETE FROM fight_reports WHERE game_id = $1 AND ended_at <= $2", [
    gameId,
    round.at - config.fight_log_hours * HOUR_MS,
  ]);
  const { struck } = round;
  for (const seat of new Set(round.soldiers.map((soldier) => soldier.seat))) {
    const own = round.soldiers.filter((soldier) => soldier.seat === seat);
    await client.query(
      `INSERT INTO fight_reports (game_id, seat, fight_id, space, round_at, soldiers, hits, struck_seat, struck_unit,
         struck_destroyed, raider_destroyed, applied)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        gameId,
        seat,
        round.fightId,
        round.space,
        round.at,
        own.length,
        own.filter((soldier) => soldier.hit).length,
        struck?.seat ?? null,
        struck !== null && struck.seat === seat ? struck.unitId : null,
        struck?.destroyed ?? null,
        round.raiderDestroyed,
        JSON.stringify(round.modifiers),
      ],
    );
  }
}

/** Ends the entry of every seat that no longer has a Soldier in the fight. `syncFights` runs it, after fights end. */
export async function closeReports(client: pg.PoolClient, gameId: string, now: number): Promise<void> {
  await client.query(
    `UPDATE fight_reports r SET ended_at = $2 WHERE r.game_id = $1 AND r.ended_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM fights f
       JOIN units u ON u.game_id = f.game_id AND u.space = f.space AND u.kind = 'soldier' AND u.seat = r.seat
       WHERE f.game_id = r.game_id AND f.id = r.fight_id)`,
    [gameId, now],
  );
}

export interface FightReportRow {
  fight_id: string;
  space: SpaceId;
  round_at: string;
  soldiers: number;
  hits: number;
  struck_seat: number | null;
  struck_unit: string | null;
  struck_destroyed: boolean | null;
  raider_destroyed: boolean;
  applied: FightModifiers;
  ended_at: string;
}

export interface FightRoundView extends FightModifiers {
  at: number;
  /** How many of the seat's Soldiers rolled, and how many of those hit. */
  soldiers: number;
  hits: number;
  /** Whose Soldier the raider hit and whether it fell; null when it missed. */
  struck: { seat: number; destroyed: boolean } | null;
  raiderDestroyed: boolean;
}

export interface FightView {
  id: string;
  space: SpaceId;
  /** The seat's first round, and when its part in the fight was over. */
  startedAt: number;
  endedAt: number;
  raidersDestroyed: number;
  /** The seat's own Soldiers destroyed, and those hit that lived. */
  soldiersLost: number;
  soldiersWounded: number;
  rounds: FightRoundView[];
}

export interface FightLog {
  serverTime: number;
  seat: number;
  /** The newest first. */
  fights: FightView[];
}

/** Builds one seat's list from its own closed rows, given in round order. Pure. */
export function buildFightLog(serverTime: number, seat: number, rows: readonly FightReportRow[]): FightLog {
  const entries = new Map<string, FightReportRow[]>();
  for (const row of rows) {
    // A fight the seat left and came back to has two entries, told apart by when each ended.
    const key = `${row.fight_id} ${row.ended_at}`;
    const entry = entries.get(key);
    if (entry === undefined) {
      entries.set(key, [row]);
    } else {
      entry.push(row);
    }
  }
  const fights = [...entries.values()].map((entry): FightView => {
    const first = entry[0] as FightReportRow;
    const lost = new Set<string>();
    const hit = new Set<string>();
    for (const row of entry) {
      if (row.struck_unit !== null) {
        hit.add(row.struck_unit);
        if (row.struck_destroyed === true) {
          lost.add(row.struck_unit);
        }
      }
    }
    return {
      id: `${first.fight_id}-${first.round_at}`,
      space: first.space,
      startedAt: Number(first.round_at),
      endedAt: Number(first.ended_at),
      raidersDestroyed: entry.filter((row) => row.raider_destroyed).length,
      soldiersLost: lost.size,
      soldiersWounded: hit.size - lost.size,
      // Field by field, so nothing else a row gains later is sent by accident.
      rounds: entry.map((row) => ({
        at: Number(row.round_at),
        soldiers: row.soldiers,
        hits: row.hits,
        struck:
          row.struck_seat === null ? null : { seat: row.struck_seat, destroyed: row.struck_destroyed === true },
        raiderDestroyed: row.raider_destroyed,
        attacker: row.applied.attacker,
        penalties: row.applied.penalties.map(({ kind, points }) => ({ kind, points })),
        bonus: row.applied.bonus,
      })),
    };
  });
  fights.sort((a, b) => b.endedAt - a.endedAt || b.startedAt - a.startedAt || a.id.localeCompare(b.id));
  return { serverTime, seat, fights };
}

/**
 * Settles the game and reads `seat`'s list. A player's request passes `viewer`, their account id, which must still hold
 * the seat after the settle. It does not count as opening the game: the view does that.
 */
export async function loadFightLog(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  viewer: SeatActor,
): Promise<FightLog> {
  if (!(await settle(deps, gameId)).found) {
    throw gameNotFound();
  }
  return gameTransaction(deps.pool, gameId, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async (client) => {
    const game = await loadGame(client, gameId);
    if (game === null || (viewer !== NO_PLAYER && !(await holdsSeat(client, gameId, seat, viewer)))) {
      throw gameNotFound();
    }
    const now = new GameClock(game.clock, deps.wall).now();
    const rows = await client.query<FightReportRow>(
      `SELECT fight_id, space, round_at, soldiers, hits, struck_seat, struck_unit, struck_destroyed, raider_destroyed,
         applied, ended_at
       FROM fight_reports WHERE game_id = $1 AND seat = $2 AND ended_at > $3 ORDER BY round_at, fight_id`,
      [gameId, seat, now - game.config.fight_log_hours * HOUR_MS],
    );
    return buildFightLog(now, seat, rows.rows);
  });
}
