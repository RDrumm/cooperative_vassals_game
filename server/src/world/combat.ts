/**
 * Fights (design MH-16, #416). A fight is in one space, between every Soldier there, whoever owns it, and the raider
 * there. Its hit chances depend on which side attacked and on whose Soldiers are in it (`fight-rules.ts`). It starts when
 * a Soldier's own seat has the space at full intel, or when a raider attacks a patrol
 * (`raids.ts`, #418). From then on nobody leaves: a Soldier that was moving is held, and continues when the fight is
 * over, with the progress it had made on its step. It ends when the raider or every Soldier is gone. Bearers and
 * Builders are not in it; `syncFights` also runs their rules (`noncombatants.ts`), road repair (`repairs.ts`) and the
 * disbanding a seat owes for its upkeep (`upkeep.ts`).
 *
 * Who is in a fight is not stored: it is the Soldiers and the raider in a space that has a `fights` row. `syncFights`
 * keeps the rows and the held Soldiers in line with where everyone is, so anything that moves, adds or removes a
 * Soldier or a raider, or can bring a seat's intel to full, must call it inside its transaction.
 *
 * Random draws happen only in the round event, never in a player's command.
 */
import type pg from "pg";
import { removeEnemy } from "./enemies.ts";
import { closeReports, recordRound } from "./fight-log.ts";
import { DIE_SIDES, fightModifiers, hitPoints } from "./fight-rules.ts";
import type { FightSide } from "./fight-rules.ts";
import type { FoughtRound } from "./fight-log.ts";
import { FULL_INTEL, intelGround, intelLevelAt } from "./intel.ts";
import { forgetUnseenLossPlaces, syncNonCombatants } from "./noncombatants.ts";
import { dropQueuedOrders } from "./send-queue-store.ts";
import { syncRepairs } from "./repairs.ts";
import type { SpaceId } from "./game-map.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { UNIT_ARRIVE, releaseHeldSoldier } from "./units.ts";
import type { Moment } from "./units.ts";
import { queueOwedUpkeep } from "./upkeep.ts";

export const FIGHT_ROUND = "fight_round";

const HOUR_MS = 3_600_000;

/** Whether a fight is running in the space. */
export async function hasFight(client: pg.PoolClient, gameId: string, space: SpaceId): Promise<boolean> {
  const found = await client.query("SELECT 1 FROM fights WHERE game_id = $1 AND space = $2", [gameId, space]);
  return found.rows.length > 0;
}

/**
 * Ends fights that have lost a side. A raider that outlasted its stay while fighting leaves now; its pending leaving,
 * if any, goes with it.
 */
async function endFights(client: pg.PoolClient, { gameId, now }: Moment): Promise<void> {
  const over = await client.query<{ space: SpaceId; raider: string | null; leaves_at: string | null }>(
    `SELECT f.space, e.id AS raider, e.leaves_at FROM fights f
     LEFT JOIN enemies e ON e.game_id = f.game_id AND e.space = f.space AND e.kind = 'raider'
     WHERE f.game_id = $1 AND (e.id IS NULL OR NOT EXISTS (
       SELECT 1 FROM units u WHERE u.game_id = f.game_id AND u.space = f.space AND u.kind = 'soldier'))
     ORDER BY f.space`,
    [gameId],
  );
  for (const { space, raider, leaves_at: leavesAt } of over.rows) {
    await client.query("DELETE FROM fights WHERE game_id = $1 AND space = $2", [gameId, space]);
    await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'space' = $3", [
      gameId,
      FIGHT_ROUND,
      space,
    ]);
    if (raider !== null && Number(leavesAt) <= now) {
      await removeEnemy(client, gameId, raider);
    }
  }
}

/**
 * Starts a fight wherever a raider and a Soldier share a space that the Soldier's own seat has at full intel. Whoever
 * came into the space last attacks (designer, 2026-12-31): the Soldiers, unless the raider appeared after the last of
 * them arrived.
 */
async function startFights(client: pg.PoolClient, { gameId, config, map, now, schedule }: Moment): Promise<void> {
  const met = await client.query<{ space: SpaceId; level: number; since: string; rising: boolean }>(
    `SELECT e.space, i.level, i.since, i.rising FROM enemies e
     JOIN units u ON u.game_id = e.game_id AND u.space = e.space AND u.kind = 'soldier'
     JOIN intel i ON i.game_id = u.game_id AND i.seat = u.seat AND i.space = u.space
     WHERE e.game_id = $1 AND e.kind = 'raider' AND e.leaves_at > $2
       AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = e.game_id AND f.space = e.space)
     ORDER BY e.space`,
    [gameId, now],
  );
  const full = met.rows.filter((row) => {
    const state = { level: row.level, since: Number(row.since), rising: row.rising };
    return intelLevelAt(config, intelGround(map, row.space), state, now) === FULL_INTEL;
  });
  for (const space of new Set(full.map((row) => row.space))) {
    const last = await client.query<{ soldiers: boolean }>(
      `SELECT max(u.arrived_at) >= max(e.appeared_at) AS soldiers FROM units u
       JOIN enemies e ON e.game_id = u.game_id AND e.space = u.space
       WHERE u.game_id = $1 AND u.space = $2 AND u.kind = 'soldier'`,
      [gameId, space],
    );
    const attacker = last.rows[0]?.soldiers === true ? "soldiers" : "enemies";
    await openFight(client, { gameId, config, map, now, schedule }, space, attacker);
  }
}

/**
 * Stores a fight in a space without one and queues its first round. Intel is not looked at: a raider that attacks a
 * patrol starts its fight this way (`raids.ts`), as the attacker. The caller has a raider and a Soldier there and calls `syncFights`.
 */
export async function openFight(
  client: pg.PoolClient,
  { gameId, config, now, schedule }: Moment,
  space: SpaceId,
  attacker: FightSide,
): Promise<void> {
  await client.query("INSERT INTO fights (game_id, space, attacker) VALUES ($1, $2, $3)", [gameId, space, attacker]);
  await schedule(FIGHT_ROUND, now + config.fight_round_hours * HOUR_MS, { space });
}

/** Holds every moving Soldier that is in a fight's space: it keeps where it was going and how far its step had got. */
async function holdSoldiers(client: pg.PoolClient, gameId: string, now: number): Promise<void> {
  const held = await client.query<{ id: string }>(
    `UPDATE units u SET held_destination = destination, held_next = next_space, held_done_ms = $2 - departed_at,
       held_left_ms = arrives_at - $2, destination = NULL, next_space = NULL, departed_at = NULL, arrives_at = NULL
     WHERE u.game_id = $1 AND u.kind = 'soldier' AND u.destination IS NOT NULL
       AND EXISTS (SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space)
     RETURNING u.id`,
    [gameId, now],
  );
  for (const { id } of held.rows) {
    await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'unitId' = $3", [
      gameId,
      UNIT_ARRIVE,
      id,
    ]);
  }
}

/** Sends every held Soldier whose fight is over on its way again. */
async function releaseSoldiers(client: pg.PoolClient, moment: Moment): Promise<void> {
  // One at a time, read again each time: starting a step syncs the fights too, which may release the others.
  for (;;) {
    const next = await client.query<{ id: string }>(
      `SELECT u.id FROM units u WHERE u.game_id = $1 AND u.held_destination IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space)
       ORDER BY u.seat, u.id LIMIT 1`,
      [moment.gameId],
    );
    const soldier = next.rows[0];
    if (soldier === undefined) {
      return;
    }
    await releaseHeldSoldier(client, moment, soldier.id);
  }
}

/** Brings fights and held Soldiers in line with where everyone is now. Calling it again does nothing. */
export async function syncFights(client: pg.PoolClient, moment: Moment): Promise<void> {
  await endFights(client, moment);
  await startFights(client, moment);
  await closeReports(client, moment.gameId, moment.now);
  await holdSoldiers(client, moment.gameId, moment.now);
  await releaseSoldiers(client, moment);
  await syncNonCombatants(client, moment);
  // After those, so it sees which Builders are left and which fights run.
  await syncRepairs(client, moment);
  // Last, so it sees who is out of a fight for good.
  await queueOwedUpkeep(client, moment);
}

const rolls = (context: EventContext, points: number): boolean => context.rng.nextInt(DIE_SIDES) < points;

type RoundOutcome = { space: SpaceId; soldierHits: number; struck: string | null; destroyed: string[] };

/**
 * One round: every Soldier rolls, then the raider, then the Soldier it hits is drawn, and only then is any damage
 * applied, so both sides can fall together.
 */
async function onFightRound(context: EventContext): Promise<RoundOutcome> {
  const { client, gameId, config, map, now, schedule, rng } = context;
  const { space } = context.event.payload as { space: SpaceId };
  const found = await client.query<{ id: string; damage: number }>(
    "SELECT id, damage FROM enemies WHERE game_id = $1 AND space = $2 AND kind = 'raider'",
    [gameId, space],
  );
  const soldiers = await client.query<{ id: string; seat: number; damage: number }>(
    "SELECT id, seat, damage FROM units WHERE game_id = $1 AND space = $2 AND kind = 'soldier' ORDER BY seat, id",
    [gameId, space],
  );
  const moment: Moment = { gameId, config, map, now, schedule };
  const raider = found.rows[0];
  const outcome: RoundOutcome = { space, soldierHits: 0, struck: null, destroyed: [] };
  if (raider !== undefined && soldiers.rows.length > 0) {
    const fight = await client.query<{ id: string; attacker: FightSide }>(
      "SELECT id, attacker FROM fights WHERE game_id = $1 AND space = $2",
      [gameId, space],
    );
    const { id: fightId, attacker } = fight.rows[0] as { id: string; attacker: FightSide };
    // Read each round: the bonus ends with the last Soldier of a second player.
    const seats = soldiers.rows.map((soldier) => soldier.seat);
    const modifiers = fightModifiers(config, map, space, attacker, seats);
    const soldierPoints = hitPoints(config.soldier_hit_percent, "soldiers", modifiers);
    const hits = soldiers.rows.map(() => rolls(context, soldierPoints));
    outcome.soldierHits = hits.filter(Boolean).length;
    const target = rolls(context, hitPoints(config.raider_hit_percent, "enemies", modifiers))
      ? soldiers.rows[rng.nextInt(soldiers.rows.length)]
      : undefined;

    let struck: FoughtRound["struck"] = null;
    const raiderDestroyed = raider.damage + outcome.soldierHits >= config.raider_health;
    if (raiderDestroyed) {
      await removeEnemy(client, gameId, raider.id);
      outcome.destroyed.push(raider.id);
    } else {
      await client.query("UPDATE enemies SET damage = damage + $3 WHERE game_id = $1 AND id = $2", [
        gameId,
        raider.id,
        outcome.soldierHits,
      ]);
    }
    if (target !== undefined) {
      outcome.struck = target.id;
      const destroyed = target.damage + 1 >= config.soldier_health;
      struck = { seat: target.seat, unitId: target.id, destroyed };
      if (destroyed) {
        await destroySoldier(client, moment, target, space);
        outcome.destroyed.push(target.id);
      } else {
        await client.query("UPDATE units SET damage = damage + 1 WHERE game_id = $1 AND id = $2", [gameId, target.id]);
      }
    }
    // Before the sync, which closes the entries of the seats this round left without a Soldier.
    await recordRound(client, gameId, config, {
      fightId,
      space,
      at: now,
      soldiers: soldiers.rows.map((soldier, index) => ({ seat: soldier.seat, hit: hits[index] === true })),
      struck,
      raiderDestroyed,
      modifiers,
    });
  }
  await syncFights(client, moment);
  if (await hasFight(client, gameId, space)) {
    await schedule(FIGHT_ROUND, now + config.fight_round_hours * HOUR_MS, { space });
  }
  return outcome;
}

/** Deletes a Soldier that has no health left and notes the loss for its owner. It is held still, so no step is queued. */
async function destroySoldier(
  client: pg.PoolClient,
  moment: Moment,
  soldier: { id: string; seat: number },
  space: SpaceId,
): Promise<void> {
  const { gameId, now } = moment;
  await client.query("DELETE FROM units WHERE game_id = $1 AND id = $2", [gameId, soldier.id]);
  await dropQueuedOrders(client, gameId, soldier.id);
  await client.query(
    "INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at) VALUES ($1, $2, $3, 'soldier', $4, $5)",
    [gameId, soldier.seat, soldier.id, space, now],
  );
  await forgetUnseenLossPlaces(client, moment, soldier.seat);
}

export const combatHandlers: EventHandlers = {
  [FIGHT_ROUND]: onFightRound,
};
