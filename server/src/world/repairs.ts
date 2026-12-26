/**
 * Road repair (design MH-10 and MH-15, #420). A Builder that stands still, with no fight in its space, repairs one
 * damaged space in reach: its own, or else the neighbour damaged longest ago (equal times: the first in the map's
 * order). Any seat's Builder repairs any road. Builders on the same space add their work, so each one more shortens it.
 *
 * The progress is kept on the damage (`space_damage`), never on a Builder: `work_left_ms` is one Builder's time still
 * needed, `workers` how many have been at it since `counted_at`. So nothing is lost when a Builder leaves, stops for a
 * fight or is destroyed, and a change of numbers changes the rate from then on. A repaired space's row is deleted.
 *
 * `syncRepairs` is run by `syncFights` (`combat.ts`), so whatever calls that covers this too; whatever else damages a
 * space must call it in its transaction. Calling it again does nothing. Nothing here draws.
 */
import type pg from "pg";
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import type { Moment } from "./units.ts";

export const REPAIR_DONE = "repair_done";

const HOUR_MS = 3_600_000;

interface DamageRow {
  space: SpaceId;
  damaged_at: string;
  work_left_ms: string | null;
  workers: number;
  counted_at: string | null;
}

interface Damage {
  space: SpaceId;
  damagedAt: number;
  /** One Builder's time still needed, as of now. */
  left: number;
  workers: number;
}

async function loadDamage(client: pg.PoolClient, { gameId, config, now }: Moment): Promise<Damage[]> {
  const found = await client.query<DamageRow>(
    `SELECT space, damaged_at, work_left_ms, workers, counted_at FROM space_damage
     WHERE game_id = $1 AND kind = 'road' ORDER BY space`,
    [gameId],
  );
  return found.rows.map((row) => {
    const stored = row.work_left_ms === null ? config.repair_hours * HOUR_MS : Number(row.work_left_ms);
    const done = row.counted_at === null ? 0 : (now - Number(row.counted_at)) * row.workers;
    return { space: row.space, damagedAt: Number(row.damaged_at), left: stored - done, workers: row.workers };
  });
}

async function cancelDone(client: pg.PoolClient, gameId: string, space: SpaceId): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'space' = $3", [
    gameId,
    REPAIR_DONE,
    space,
  ]);
}

/** The space a standing Builder in `at` works on, or null when nothing in reach is damaged. */
function choose(map: WorldMap, damaged: ReadonlyMap<SpaceId, Damage>, at: SpaceId): SpaceId | null {
  if (damaged.has(at)) {
    return at;
  }
  const inReach = map
    .neighbours(at)
    .flatMap(({ to }) => damaged.get(to) ?? [])
    .sort((a, b) => a.damagedAt - b.damagedAt || map.indexOf(a.space) - map.indexOf(b.space));
  return inReach[0]?.space ?? null;
}

/** Brings repairs in line with where Builders, fights and damage are now, and queues when each repair will be done. */
export async function syncRepairs(client: pg.PoolClient, moment: Moment): Promise<void> {
  const { gameId, map, now, schedule } = moment;
  const damaged = new Map<SpaceId, Damage>();
  for (const damage of await loadDamage(client, moment)) {
    if (damage.left > 0) {
      damaged.set(damage.space, damage);
      continue;
    }
    await client.query("DELETE FROM space_damage WHERE game_id = $1 AND space = $2 AND kind = 'road'", [
      gameId,
      damage.space,
    ]);
    await cancelDone(client, gameId, damage.space);
  }

  // A Builder is able to repair when it is not on a step and no fight runs where it is.
  const builders = await client.query<{ id: string; space: SpaceId; repairing: SpaceId | null; able: boolean }>(
    `SELECT u.id, u.space, u.repairing, u.next_space IS NULL AND NOT EXISTS (
       SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space) AS able
     FROM units u WHERE u.game_id = $1 AND u.kind = 'builder' ORDER BY u.seat, u.id`,
    [gameId],
  );
  const workers = new Map<SpaceId, number>();
  for (const builder of builders.rows) {
    const target = builder.able ? choose(map, damaged, builder.space) : null;
    if (target !== null) {
      workers.set(target, (workers.get(target) ?? 0) + 1);
    }
    if (target !== builder.repairing) {
      await client.query("UPDATE units SET repairing = $3 WHERE game_id = $1 AND id = $2", [
        gameId,
        builder.id,
        target,
      ]);
    }
  }

  for (const { space, left, workers: before } of damaged.values()) {
    const count = workers.get(space) ?? 0;
    if (count === before) {
      continue;
    }
    await client.query(
      `UPDATE space_damage SET work_left_ms = $3, workers = $4, counted_at = $5
       WHERE game_id = $1 AND space = $2 AND kind = 'road'`,
      [gameId, space, left, count, count === 0 ? null : now],
    );
    await cancelDone(client, gameId, space);
    if (count > 0) {
      await schedule(REPAIR_DONE, now + Math.ceil(left / count), { space });
    }
  }
}

/** A repair is due: the sync deletes what is finished and gives its Builders the next space in reach. */
async function onRepairDone(context: EventContext): Promise<null> {
  const { client, gameId, config, map, now, schedule } = context;
  await syncRepairs(client, { gameId, config, map, now, schedule });
  return null;
}

export const repairHandlers: EventHandlers = {
  [REPAIR_DONE]: onRepairDone,
};
