/**
 * Non-combatants: the message bearers, Builders and Wagons (design MH-22, #419, #503). Each is in the space it left until
 * it arrives.
 *
 * - In a raider's space with no Soldier of any seat there, it is destroyed, whether it walked in, the raider appeared,
 *   or the last Soldier left or fell.
 * - While a fight runs in its space, or in the space it is walking to, it stands still (`paused_at`) and goes on when
 *   the fight is over. In the fight (its own space) it keeps the progress of its step and makes none. Outside it, waiting
 *   to enter (`waiting_outside`), its progress goes on building up to `WAITING_CAP_PERCENT` of the step (#443).
 * - A destroyed one comes back at its seat's hold `respawn_hours` later, or once no raider is on the hold. A bearer is
 *   kept as `lost` meanwhile, carrying nothing; so is a Builder, which is also noted in `losses`, and its job is
 *   paused until its owner resumes it (#530).
 * - A destroyed Wagon is gone with its cargo and does not come back; `losses` notes what it carried, and the space only
 *   if its owner could see it then (#586).
 *
 * `syncNonCombatants` is run by `syncFights` (`combat.ts`), so whatever calls that covers this too. A bearer's arrival
 * is not a fights matter and calls `isDeadly` and `loseBearer` itself (`bearers.ts`). Nothing here draws.
 */
import type pg from "pg";
import type { SpaceId } from "./game-map.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { syncFights } from "./combat.ts";
import { takeCargo } from "./goods.ts";
import { bearerFreed } from "./send-queue-store.ts";
import { loadVisionSources, visionOf } from "./vision.ts";
import type { Moment } from "./units.ts";

export const RESPAWN = "noncombatant_respawn";
/** Kept here rather than in `bearers.ts`, which would make the two import each other. */
export const BEARER_ARRIVE = "bearer_arrive";
/** As `BEARER_ARRIVE`, for `builders.ts`. */
export const BUILDER_ARRIVE = "builder_arrive";
/** As `BEARER_ARRIVE`, for `wagons.ts`. */
export const WAGON_ARRIVE = "wagon_arrive";

/** How far a step gets while its walker waits outside a fight: short of the whole, so it never enters meanwhile. */
export const WAITING_CAP_PERCENT = 99;

const HOUR_MS = 3_600_000;

/**
 * Game milliseconds of its step that a stopped bearer, Builder or Wagon has walked at `now`. A step already past the cap when
 * it stopped keeps what it had. `rebaseStopped` has the same sum in SQL.
 */
export function walkedMs(
  step: { departedAt: number; arrivesAt: number; pausedAt: number; waitingOutside: boolean },
  now: number,
): number {
  const stopped = step.pausedAt - step.departedAt;
  if (!step.waitingOutside) {
    return stopped;
  }
  const cap = Math.floor(((step.arrivesAt - step.departedAt) * WAITING_CAP_PERCENT) / 100);
  return Math.max(stopped, Math.min(now - step.departedAt, cap));
}

/** Whether a non-combatant in the space is destroyed: a raider is there and no Soldier of any seat. */
export async function isDeadly(client: pg.PoolClient, gameId: string, space: SpaceId): Promise<boolean> {
  return (await deadlySpaces(client, gameId)).includes(space);
}

async function deadlySpaces(client: pg.PoolClient, gameId: string): Promise<SpaceId[]> {
  const found = await client.query<{ space: SpaceId }>(
    `SELECT e.space FROM enemies e WHERE e.game_id = $1 AND e.kind = 'raider' AND NOT EXISTS (
       SELECT 1 FROM units u WHERE u.game_id = e.game_id AND u.space = e.space AND u.kind = 'soldier')`,
    [gameId],
  );
  return found.rows.map((row) => row.space);
}

/** Deletes a bearer's pending arrival and returns when it was due. */
export async function cancelBearerArrival(
  client: pg.PoolClient,
  gameId: string,
  seat: number,
  slot: number,
): Promise<number[]> {
  const cancelled = await client.query<{ due_at: string }>(
    `DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3 AND (payload->>'slot')::int = $4
     RETURNING due_at`,
    [gameId, BEARER_ARRIVE, seat, slot],
  );
  return cancelled.rows.map((row) => Number(row.due_at));
}

/** What the seat sees now, from its hold, the units it has left, its towns and its finished buildings. */
async function visionNow(client: pg.PoolClient, moment: Moment, seat: number): Promise<Set<SpaceId>> {
  return visionOf(await loadVisionSources(client, moment.gameId, moment.config, moment.map, seat), seat);
}

/**
 * A unit dying in the same instant as a bearer, Builder or Wagon gives its owner no sight of its place (#444, #554,
 * #586). That one may have died first, in an earlier event of that millisecond, so whatever records a unit's loss calls
 * this once the unit is deleted: the places of the seat's bearers, Builders and Wagons lost just now that it no longer
 * sees are forgotten.
 */
export async function forgetUnseenLossPlaces(client: pg.PoolClient, moment: Moment, seat: number): Promise<void> {
  const seen = await visionNow(client, moment, seat);
  await client.query(
    `UPDATE losses SET space = NULL
     WHERE game_id = $1 AND seat = $2 AND kind IN ('bearer', 'builder', 'wagon') AND lost_at = $3 AND NOT space = ANY($4)`,
    [moment.gameId, seat, moment.now, [...seen]],
  );
}

/**
 * Notes a bearer about to be destroyed (#444): the message it carries is marked, and its owner's losses get an entry.
 * The entry names the space only when the owner can see it at this moment, from the hold and the units it has left.
 */
async function noteBearerKilled(client: pg.PoolClient, moment: Moment, seat: number, slot: number): Promise<void> {
  // SQL arrays count from 1, `from_index` from 0.
  const found = await client.query<{ message_id: string | null; space: SpaceId }>(
    `SELECT b.message_id, COALESCE(b.route[b.from_index + 1], s.hold_space) AS space
     FROM bearers b JOIN seats s ON s.game_id = b.game_id AND s.index = b.seat
     WHERE b.game_id = $1 AND b.seat = $2 AND b.slot = $3`,
    [moment.gameId, seat, slot],
  );
  const bearer = found.rows[0];
  if (bearer === undefined) {
    return;
  }
  const seen = (await visionNow(client, moment, seat)).has(bearer.space);
  await client.query(
    `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at)
     VALUES ($1, $2, gen_random_uuid(), 'bearer', $3, $4)`,
    [moment.gameId, seat, seen ? bearer.space : null, moment.now],
  );
  if (bearer.message_id !== null) {
    await client.query("UPDATE messages SET bearer_killed = true WHERE id = $1", [bearer.message_id]);
  }
}

/** Destroys a bearer: what it carried is lost, it is due back after the respawn time, and its owner is told. */
export async function loseBearer(client: pg.PoolClient, moment: Moment, seat: number, slot: number): Promise<void> {
  await noteBearerKilled(client, moment, seat, slot);
  const returnsAt = moment.now + moment.config.respawn_hours * HOUR_MS;
  await cancelBearerArrival(client, moment.gameId, seat, slot);
  await client.query(
    `UPDATE bearers SET state = 'lost', message_id = NULL, order_id = NULL, route = NULL, from_index = NULL,
       to_index = NULL, departed_at = NULL, arrives_at = NULL, paused_at = NULL, lost_until = $4
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [moment.gameId, seat, slot, returnsAt],
  );
  await moment.schedule(RESPAWN, returnsAt, {});
}

async function cancelBuilderArrival(client: pg.PoolClient, gameId: string, seat: number, slot: number): Promise<void> {
  await client.query(
    `DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3
       AND (payload->>'slot')::int = $4`,
    [gameId, BUILDER_ARRIVE, seat, slot],
  );
}

/**
 * Destroys a Builder: its job is paused, it is due back after the respawn time, and its owner is told. As for a bearer,
 * the space is named only when the owner can see it at this moment (#554).
 */
export async function loseBuilder(
  client: pg.PoolClient,
  moment: Moment,
  builder: { seat: number; slot: number; space: SpaceId },
): Promise<void> {
  const { seat, slot, space } = builder;
  const returnsAt = moment.now + moment.config.respawn_hours * HOUR_MS;
  const seen = (await visionNow(client, moment, seat)).has(space);
  await cancelBuilderArrival(client, moment.gameId, seat, slot);
  await client.query(
    `UPDATE build_jobs SET started = true, paused = true
     WHERE id = (SELECT job_id FROM builders WHERE game_id = $1 AND seat = $2 AND slot = $3)`,
    [moment.gameId, seat, slot],
  );
  await client.query(
    `UPDATE builders SET state = 'lost', job_id = NULL, space = NULL, destination = NULL, next_space = NULL,
       departed_at = NULL, arrives_at = NULL, paused_at = NULL, waiting_outside = false, repairing = NULL,
       lost_until = $4
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [moment.gameId, seat, slot, returnsAt],
  );
  await client.query(
    `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at)
     VALUES ($1, $2, gen_random_uuid(), 'builder', $3, $4)`,
    [moment.gameId, seat, seen ? space : null, moment.now],
  );
  await moment.schedule(RESPAWN, returnsAt, {});
}

async function cancelWagonArrival(client: pg.PoolClient, gameId: string, wagonId: string): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'wagonId' = $3", [
    gameId,
    WAGON_ARRIVE,
    wagonId,
  ]);
}

/**
 * Destroys a Wagon with its cargo. Its owner is told what it carried, and the space only when they can see it at this
 * moment (#586).
 */
export async function loseWagon(
  client: pg.PoolClient,
  moment: Moment,
  wagon: { id: string; seat: number; space: SpaceId },
): Promise<void> {
  const seen = (await visionNow(client, moment, wagon.seat)).has(wagon.space);
  const cargo = await takeCargo(client, moment.gameId, wagon.id);
  await cancelWagonArrival(client, moment.gameId, wagon.id);
  await client.query("DELETE FROM wagons WHERE game_id = $1 AND id = $2", [moment.gameId, wagon.id]);
  await client.query(
    `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, cargo)
     VALUES ($1, $2, $3, 'wagon', $4, $5, $6)`,
    [moment.gameId, wagon.seat, wagon.id, seen ? wagon.space : null, moment.now, JSON.stringify(cargo)],
  );
}

async function destroyCaught(client: pg.PoolClient, moment: Moment): Promise<void> {
  const spaces = await deadlySpaces(client, moment.gameId);
  if (spaces.length === 0) {
    return;
  }
  // A Builder at home is in its seat's hold, like a waiting bearer.
  const builders = await client.query<{ seat: number; slot: number; space: SpaceId }>(
    `SELECT b.seat, b.slot, COALESCE(b.space, s.hold_space) AS space
     FROM builders b JOIN seats s ON s.game_id = b.game_id AND s.index = b.seat
     WHERE b.game_id = $1 AND b.state <> 'lost' AND COALESCE(b.space, s.hold_space) = ANY($2)
     ORDER BY b.seat, b.slot`,
    [moment.gameId, spaces],
  );
  for (const builder of builders.rows) {
    await loseBuilder(client, moment, builder);
  }
  // A waiting bearer is in its seat's hold. SQL arrays count from 1, `from_index` from 0.
  const bearers = await client.query<{ seat: number; slot: number }>(
    `SELECT b.seat, b.slot FROM bearers b JOIN seats s ON s.game_id = b.game_id AND s.index = b.seat
     WHERE b.game_id = $1 AND b.state <> 'lost' AND COALESCE(b.route[b.from_index + 1], s.hold_space) = ANY($2)
     ORDER BY b.seat, b.slot`,
    [moment.gameId, spaces],
  );
  for (const { seat, slot } of bearers.rows) {
    await loseBearer(client, moment, seat, slot);
  }
  const wagons = await client.query<{ id: string; seat: number; space: SpaceId }>(
    "SELECT id, seat, space FROM wagons WHERE game_id = $1 AND space = ANY($2) ORDER BY seat, id",
    [moment.gameId, spaces],
  );
  for (const wagon of wagons.rows) {
    await loseWagon(client, moment, wagon);
  }
}

/** Whether a fight runs where the bearer `b` is or where it is walking to. */
const BEARER_BY_FIGHT = `EXISTS (SELECT 1 FROM fights f WHERE f.game_id = b.game_id
  AND f.space IN (b.route[b.from_index + 1], b.route[b.to_index + 1]))`;
const WAGON_BY_FIGHT = `EXISTS (SELECT 1 FROM fights f WHERE f.game_id = w.game_id
  AND f.space IN (w.space, w.next_space))`;
const BUILDER_BY_FIGHT = `EXISTS (SELECT 1 FROM fights f WHERE f.game_id = b.game_id
  AND f.space IN (b.space, b.next_space))`;

/**
 * Moves a stopped one's step to `now`: the two times become those of a step stopped just now with the progress it has
 * (`walkedMs`). The caller then says afresh whether it is outside the fight.
 */
async function rebaseStopped(client: pg.PoolClient, gameId: string, now: number): Promise<void> {
  for (const table of ["bearers", "builders", "wagons"]) {
    await client.query(
      `UPDATE ${table} SET departed_at = $2 - walked, arrives_at = $2 - walked + (arrives_at - departed_at),
         paused_at = $2
       FROM (SELECT ctid AS row, CASE WHEN waiting_outside
           THEN GREATEST(paused_at - departed_at, LEAST($2 - departed_at, (arrives_at - departed_at) * $3 / 100))
           ELSE paused_at - departed_at END AS walked
         FROM ${table} WHERE game_id = $1 AND paused_at IS NOT NULL) stopped
       WHERE ${table}.ctid = stopped.row`,
      [gameId, now, WAITING_CAP_PERCENT],
    );
  }
}

/** Stops the walking ones a fight is in the way of and sets the others going again, with the progress they have. */
async function pauseAndResume(client: pg.PoolClient, { gameId, now, schedule }: Moment): Promise<void> {
  // First, under what was so until now: a fight that just started or ended counts from here.
  await rebaseStopped(client, gameId, now);
  const stoppedBearers = await client.query<{ seat: number; slot: number }>(
    `UPDATE bearers b SET paused_at = $2 WHERE b.game_id = $1 AND b.state IN ('outbound', 'returning')
       AND b.paused_at IS NULL AND ${BEARER_BY_FIGHT} RETURNING b.seat, b.slot`,
    [gameId, now],
  );
  for (const { seat, slot } of stoppedBearers.rows) {
    await cancelBearerArrival(client, gameId, seat, slot);
  }
  const stoppedBuilders = await client.query<{ seat: number; slot: number }>(
    `UPDATE builders b SET paused_at = $2 WHERE b.game_id = $1 AND b.state = 'travelling'
       AND b.paused_at IS NULL AND ${BUILDER_BY_FIGHT} RETURNING b.seat, b.slot`,
    [gameId, now],
  );
  for (const { seat, slot } of stoppedBuilders.rows) {
    await cancelBuilderArrival(client, gameId, seat, slot);
  }
  const stoppedWagons = await client.query<{ id: string }>(
    `UPDATE wagons w SET paused_at = $2 WHERE w.game_id = $1 AND w.paused_at IS NULL AND ${WAGON_BY_FIGHT}
     RETURNING w.id`,
    [gameId, now],
  );
  for (const { id } of stoppedWagons.rows) {
    await cancelWagonArrival(client, gameId, id);
  }
  await client.query(
    `UPDATE wagons w SET waiting_outside = NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = w.game_id
       AND f.space = w.space) WHERE w.game_id = $1 AND w.paused_at IS NOT NULL`,
    [gameId],
  );
  await client.query(
    `UPDATE bearers b SET waiting_outside = NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = b.game_id
       AND f.space = b.route[b.from_index + 1]) WHERE b.game_id = $1 AND b.paused_at IS NOT NULL`,
    [gameId],
  );
  await client.query(
    `UPDATE builders b SET waiting_outside = NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = b.game_id
       AND f.space = b.space) WHERE b.game_id = $1 AND b.paused_at IS NOT NULL`,
    [gameId],
  );

  const bearers = await client.query<{ seat: number; slot: number; arrives_at: string }>(
    `WITH resumed AS (
       UPDATE bearers b SET paused_at = NULL
       WHERE b.game_id = $1 AND b.paused_at IS NOT NULL AND NOT ${BEARER_BY_FIGHT}
       RETURNING b.seat, b.slot, b.arrives_at)
     SELECT * FROM resumed ORDER BY seat, slot`,
    [gameId],
  );
  for (const { seat, slot, arrives_at: arrivesAt } of bearers.rows) {
    await schedule(BEARER_ARRIVE, Number(arrivesAt), { seat, slot });
  }
  const builders = await client.query<{ seat: number; slot: number; arrives_at: string }>(
    `WITH resumed AS (
       UPDATE builders b SET paused_at = NULL
       WHERE b.game_id = $1 AND b.paused_at IS NOT NULL AND NOT ${BUILDER_BY_FIGHT}
       RETURNING b.seat, b.slot, b.arrives_at)
     SELECT * FROM resumed ORDER BY seat, slot`,
    [gameId],
  );
  for (const { seat, slot, arrives_at: arrivesAt } of builders.rows) {
    await schedule(BUILDER_ARRIVE, Number(arrivesAt), { seat, slot });
  }
  const wagons = await client.query<{ id: string; arrives_at: string }>(
    `WITH resumed AS (
       UPDATE wagons w SET paused_at = NULL
       WHERE w.game_id = $1 AND w.paused_at IS NOT NULL AND NOT ${WAGON_BY_FIGHT}
       RETURNING w.seat, w.id, w.arrives_at)
     SELECT * FROM resumed ORDER BY seat, id`,
    [gameId],
  );
  for (const { id, arrives_at: arrivesAt } of wagons.rows) {
    await schedule(WAGON_ARRIVE, Number(arrivesAt), { wagonId: id });
  }
}

/** Brings back every destroyed bearer and Builder whose time has come and whose hold has no raider. */
async function restore(client: pg.PoolClient, moment: Moment): Promise<void> {
  const free = `NOT EXISTS (SELECT 1 FROM enemies e WHERE e.game_id = s.game_id AND e.space = s.hold_space
    AND e.kind = 'raider')`;
  const bearers = await client.query<{ seat: number }>(
    `UPDATE bearers b SET state = 'at_hold', lost_until = NULL FROM seats s
     WHERE s.game_id = b.game_id AND s.index = b.seat AND b.game_id = $1 AND b.lost_until <= $2 AND ${free}
     RETURNING b.seat`,
    [moment.gameId, moment.now],
  );
  for (const seat of new Set(bearers.rows.map((row) => row.seat).sort((a, b) => a - b))) {
    await bearerFreed(client, moment.gameId, seat, moment.now, moment.schedule);
  }
  await client.query(
    `UPDATE builders b SET state = 'at_hold', lost_until = NULL FROM seats s
     WHERE s.game_id = b.game_id AND s.index = b.seat AND b.game_id = $1 AND b.lost_until <= $2 AND ${free}`,
    [moment.gameId, moment.now],
  );
}

/** Brings bearers, Builders and Wagons in line with where raiders, Soldiers and fights are now. Calling it again does nothing. */
export async function syncNonCombatants(client: pg.PoolClient, moment: Moment): Promise<void> {
  await destroyCaught(client, moment);
  await pauseAndResume(client, moment);
  await restore(client, moment);
}

/** A destroyed one's time is up. With a raider still on its hold it waits for the sync that sees the raider gone. */
async function onRespawn(context: EventContext): Promise<null> {
  const { client, gameId, config, map, now, schedule } = context;
  await syncFights(client, { gameId, config, map, now, schedule });
  return null;
}

export const nonCombatantHandlers: EventHandlers = {
  [RESPAWN]: onRespawn,
};
