/**
 * Road repair and the Builders' work (design MH-10 and MH-15, #420, #530). A Builder at its job's space, with no fight
 * there, repairs one damaged space in reach: its own, or else the neighbour damaged longest ago (equal times: the first
 * in the map's order). Only a repair job reaches the neighbours. Builders on the same space add their work, whoever
 * owns them, so each one more shortens it. With nothing left in reach the job is done and the Builder goes home.
 *
 * The progress is kept on the damage (`space_damage`), never on a Builder: `work_left_ms` is one Builder's time still
 * needed, `workers` how many have been at it since `counted_at`. So nothing is lost when a Builder leaves, stops for a
 * fight or is destroyed, and a change of numbers changes the rate from then on. A repaired space's row is deleted.
 *
 * `syncRepairs` also keeps the queues (`builders.ts`): it drops jobs there is nothing left to do for, sends jobless
 * Builders home and gives each Builder at a hold the next job that is not paused. A Builder on a building job repairs
 * nothing: it builds its site (`buildings.ts`, whose `syncSites` this runs). It is run by `syncFights`
 * (`combat.ts`), so whatever calls that covers this too; whatever else damages a space must call it in its
 * transaction. Calling it again does nothing. Nothing here draws.
 */
import type pg from "pg";
import { headTo } from "./builders.ts";
import { isTaken, siteFor, supplyFromNow, syncSites } from "./buildings.ts";
import type { BuildingKind, Site } from "./buildings.ts";
import type { Walker } from "./builders.ts";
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

/** The damaged space a Builder on a repair at `at` works on, or null when there is nothing for it to do. */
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

interface JobRow {
  id: string;
  space: SpaceId;
  started: boolean;
}

/**
 * Deletes the repairs with nothing left to do: a waiting one once its space is repaired, a started one once nothing in its
 * reach is damaged (a Builder on the way goes on for the neighbours, designer, 2026-12-30).
 */
async function dropDoneJobs(client: pg.PoolClient, moment: Moment, damaged: ReadonlyMap<SpaceId, Damage>): Promise<void> {
  const jobs = await client.query<JobRow>("SELECT id, space, started FROM build_jobs WHERE game_id = $1 AND kind = 'repair'", [
    moment.gameId,
  ]);
  const done = jobs.rows.filter((job) =>
    job.started ? choose(moment.map, damaged, job.space) === null : !damaged.has(job.space),
  );
  if (done.length > 0) {
    await client.query("DELETE FROM build_jobs WHERE id = ANY($1::uuid[])", [done.map((job) => job.id)]);
  }
}

interface BuilderRow {
  seat: number;
  slot: number;
  state: "travelling" | "working";
  space: SpaceId;
  destination: SpaceId | null;
  next_space: SpaceId | null;
  job_id: string | null;
}

const walkerOf = ({ seat, slot, space, next_space: nextSpace }: BuilderRow): Walker => ({ seat, slot, space, nextSpace });

/** Turns every Builder whose job is gone towards its hold. */
async function sendHome(client: pg.PoolClient, moment: Moment): Promise<void> {
  const jobless = await client.query<BuilderRow>(
    `SELECT seat, slot, state, space, destination, next_space, job_id FROM builders
     WHERE game_id = $1 AND state IN ('travelling', 'working') AND job_id IS NULL ORDER BY seat, slot`,
    [moment.gameId],
  );
  for (const builder of jobless.rows) {
    const hold = moment.map.holdForSeat(builder.seat);
    if (builder.destination !== hold) {
      await headTo(client, moment, walkerOf(builder), hold);
    }
  }
}

/** Gives each Builder at a hold the next job of its seat that nobody has and that is not paused. */
async function setOff(client: pg.PoolClient, moment: Moment): Promise<void> {
  // One at a time, read again each time, so that no two Builders take one job.
  for (;;) {
    const found = await client.query<{
      seat: number;
      slot: number;
      job_id: string;
      space: SpaceId;
      building: BuildingKind | null;
    }>(
      `SELECT b.seat, b.slot, j.id AS job_id, j.space, j.building FROM builders b JOIN LATERAL (
         SELECT id, space, building FROM build_jobs j WHERE j.game_id = b.game_id AND j.seat = b.seat AND NOT j.paused
           AND NOT EXISTS (SELECT 1 FROM builders o WHERE o.job_id = j.id)
         ORDER BY j.position LIMIT 1) j ON true
       WHERE b.game_id = $1 AND b.state = 'at_hold' ORDER BY b.seat, b.slot LIMIT 1`,
      [moment.gameId],
    );
    const next = found.rows[0];
    if (next === undefined) {
      return;
    }
    const { seat, slot, building } = next;
    let site: Site | null = null;
    if (building !== null) {
      // Something every seat sees of another's was built there since the job was added. The seat's own is this job's site.
      if (await isTaken(client, moment.gameId, next.space, seat)) {
        await client.query("DELETE FROM build_jobs WHERE id = $1", [next.job_id]);
        continue;
      }
      site = await siteFor(client, moment, { seat, space: next.space, building });
    }
    await client.query("UPDATE build_jobs SET started = true WHERE id = $1", [next.job_id]);
    await client.query("UPDATE builders SET job_id = $4 WHERE game_id = $1 AND seat = $2 AND slot = $3", [
      moment.gameId,
      seat,
      slot,
      next.job_id,
    ]);
    const walker: Walker = { seat, slot, space: moment.map.holdForSeat(seat), nextSpace: null };
    await headTo(client, moment, walker, site === null ? next.space : site.access);
    if (site !== null) {
      await supplyFromNow(client, moment, site);
    }
  }
}

/** Says what every Builder at its job works on, and counts them for each damaged space. */
async function countWorkers(
  client: pg.PoolClient,
  moment: Moment,
  damaged: ReadonlyMap<SpaceId, Damage>,
): Promise<Map<SpaceId, number>> {
  // A Builder is able to repair when it is at its repair and no fight runs there.
  const builders = await client.query<{
    seat: number;
    slot: number;
    space: SpaceId;
    repairing: SpaceId | null;
    able: boolean;
  }>(
    `SELECT b.seat, b.slot, b.space, b.repairing, NOT EXISTS (
       SELECT 1 FROM fights f WHERE f.game_id = b.game_id AND f.space = b.space) AS able
     FROM builders b JOIN build_jobs j ON j.id = b.job_id
     WHERE b.game_id = $1 AND b.state = 'working' AND j.kind = 'repair' ORDER BY b.seat, b.slot`,
    [moment.gameId],
  );
  const workers = new Map<SpaceId, number>();
  for (const builder of builders.rows) {
    const target = builder.able ? choose(moment.map, damaged, builder.space) : null;
    if (target !== null) {
      workers.set(target, (workers.get(target) ?? 0) + 1);
    }
    if (target !== builder.repairing) {
      await client.query("UPDATE builders SET repairing = $4 WHERE game_id = $1 AND seat = $2 AND slot = $3", [
        moment.gameId,
        builder.seat,
        builder.slot,
        target,
      ]);
    }
  }
  return workers;
}

/** Brings repairs and queues in line with where Builders, fights and damage are now, and queues when each repair will be done. */
export async function syncRepairs(client: pg.PoolClient, moment: Moment): Promise<void> {
  const { gameId, now, schedule } = moment;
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

  // Before the queues, so a site finished now frees its Builder, and again for one that has just arrived.
  await syncSites(client, moment);
  await dropDoneJobs(client, moment, damaged);
  await sendHome(client, moment);
  await setOff(client, moment);
  await syncSites(client, moment);
  const workers = await countWorkers(client, moment, damaged);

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

/** A repair is due: the sync deletes what is finished and gives its Builders the next space, or sends them home. */
async function onRepairDone(context: EventContext): Promise<null> {
  const { client, gameId, config, map, now, schedule } = context;
  await syncRepairs(client, { gameId, config, map, now, schedule });
  return null;
}

export const repairHandlers: EventHandlers = {
  [REPAIR_DONE]: onRepairDone,
};
