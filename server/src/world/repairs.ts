/**
 * Repairs and the Builders' work (design MH-10 and MH-15, #420, #507, #530). A Builder at its job's space, with no fight
 * there, repairs one damaged thing in reach: a road, which anyone may repair, or a town or building, which only its
 * owner may. It takes its job's space first (a fishery, from its bank), then the space it stands on, then the neighbour
 * damaged longest ago (equal times: the first in the map's order), and finishes a space before the next: the town or
 * building first, then the road, each its own `repair_hours`. Only a repair job reaches the neighbours. Builders on the
 * same thing add their work, whoever owns them, so each one more shortens it. With nothing left in reach the job is done
 * and the Builder goes home.
 *
 * The progress is kept on the damage (`space_damage`), never on a Builder: `work_left_ms` is one Builder's time still
 * needed, `workers` how many have been at it since `counted_at`. So nothing is lost when a Builder leaves, stops for a
 * fight or is destroyed, or a raid hits it again, and a change of numbers changes the rate from then on. A repaired
 * thing's row is deleted, and a town's refining takes up its speed again (`town-store.ts`).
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
import type { DamageKind } from "./damage.ts";
import type { Walker } from "./builders.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { paceTown } from "./town-store.ts";
import type { Moment } from "./units.ts";

export const REPAIR_DONE = "repair_done";

const HOUR_MS = 3_600_000;

interface DamageRow {
  space: SpaceId;
  kind: DamageKind;
  level: number;
  /** The seat whose town or building it is; null for a road. */
  owner: number | null;
  damaged_at: string;
  work_left_ms: string | null;
  workers: number;
  counted_at: string | null;
}

interface Damage {
  space: SpaceId;
  kind: DamageKind;
  level: number;
  owner: number | null;
  damagedAt: number;
  /** One Builder's time still needed, as of now. */
  left: number;
  workers: number;
}

/** The damage of each space, a town or building before the road. */
type Damaged = ReadonlyMap<SpaceId, readonly Damage[]>;

async function loadDamage(client: pg.PoolClient, { gameId, config, now }: Moment): Promise<Damage[]> {
  const found = await client.query<DamageRow>(
    `SELECT d.space, d.kind, d.level, COALESCE(t.seat, b.seat) AS owner, d.damaged_at, d.work_left_ms, d.workers,
       d.counted_at
     FROM space_damage d
     LEFT JOIN towns t ON d.kind = 'town' AND t.game_id = d.game_id AND t.space = d.space
     LEFT JOIN buildings b ON d.kind = 'building' AND b.game_id = d.game_id AND b.space = d.space AND b.built
     WHERE d.game_id = $1 ORDER BY d.space, d.kind = 'road', d.kind`,
    [gameId],
  );
  return found.rows.map((row) => {
    const stored = row.work_left_ms === null ? config.repair_hours * HOUR_MS : Number(row.work_left_ms);
    const done = row.counted_at === null ? 0 : (now - Number(row.counted_at)) * row.workers;
    const { space, kind, level, owner, workers } = row;
    return { space, kind, level, owner, damagedAt: Number(row.damaged_at), left: stored - done, workers };
  });
}

async function cancelDone(client: pg.PoolClient, gameId: string, { space, kind }: Damage): Promise<void> {
  await client.query(
    "DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'space' = $3 AND payload->>'damage' = $4",
    [gameId, REPAIR_DONE, space, kind],
  );
}

/** The damage on a space that the seat may repair, in the order it repairs it. */
const repairable = (damaged: Damaged, space: SpaceId, seat: number): Damage[] =>
  (damaged.get(space) ?? []).filter((damage) => damage.owner === null || damage.owner === seat);

/** Where a Builder on a repair stands and what it was on. */
interface Repairer {
  seat: number;
  at: SpaceId;
  jobSpace: SpaceId;
  /** The space it was repairing. */
  current: SpaceId | null;
}

/** What a Builder on a repair works on, or null when there is nothing for it to do. */
function choose(map: WorldMap, damaged: Damaged, { seat, at, jobSpace, current }: Repairer): Damage | null {
  const beside = map.neighbours(at).map(({ to }) => to);
  const reach = new Set([at, ...beside]);
  for (const space of [jobSpace, at, current]) {
    const first = space !== null && reach.has(space) ? repairable(damaged, space, seat)[0] : undefined;
    if (first !== undefined) {
      return first;
    }
  }
  const oldest = beside
    .flatMap((space) => {
      const there = repairable(damaged, space, seat);
      const first = there[0];
      return first === undefined ? [] : [{ first, since: Math.min(...there.map((each) => each.damagedAt)) }];
    })
    .sort((a, b) => a.since - b.since || map.indexOf(a.first.space) - map.indexOf(b.first.space));
  return oldest[0]?.first ?? null;
}

/** Where the Builder of a repair at `space` stops: the space, or the bank its own fishery there was built from. */
export async function repairStand(client: pg.PoolClient, gameId: string, seat: number, space: SpaceId): Promise<SpaceId> {
  const found = await client.query<{ access: SpaceId }>(
    "SELECT access FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3 AND built",
    [gameId, seat, space],
  );
  return found.rows[0]?.access ?? space;
}

interface JobRow {
  id: string;
  seat: number;
  space: SpaceId;
  started: boolean;
  /** Where its Builder is or goes; null with none on the job. */
  stand: SpaceId | null;
}

/**
 * Deletes the repairs with nothing left to do: a waiting one once nothing on its space is damaged that its seat may
 * repair, a started one once nothing in its reach is (a Builder on the way goes on for the neighbours, designer,
 * 2026-12-30). A started one also goes when no Builder is on it and its space cannot be reached any more: a removed
 * fishery leaves open water, where no Builder can be sent.
 */
async function dropDoneJobs(client: pg.PoolClient, moment: Moment, damaged: Damaged): Promise<void> {
  const jobs = await client.query<JobRow>(
    `SELECT j.id, j.seat, j.space, j.started,
       CASE b.state WHEN 'working' THEN b.space WHEN 'travelling' THEN b.destination END AS stand
     FROM build_jobs j LEFT JOIN builders b ON b.job_id = j.id
     WHERE j.game_id = $1 AND j.kind = 'repair'`,
    [moment.gameId],
  );
  const done: string[] = [];
  for (const { id, seat, space, started, stand } of jobs.rows) {
    if (!started) {
      if (repairable(damaged, space, seat).length === 0) {
        done.push(id);
      }
      continue;
    }
    const at = stand ?? (await repairStand(client, moment.gameId, seat, space));
    const stranded = !moment.map.reachable(moment.map.holdForSeat(seat), at);
    if (stranded || choose(moment.map, damaged, { seat, at, jobSpace: space, current: null }) === null) {
      done.push(id);
    }
  }
  if (done.length > 0) {
    await client.query("DELETE FROM build_jobs WHERE id = ANY($1::uuid[])", [done]);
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
    if (building === null) {
      // A fishery is repaired from its bank.
      next.space = await repairStand(client, moment.gameId, seat, next.space);
    } else {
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

/** Says what every Builder at its job works on, and counts them for each damaged thing. */
async function countWorkers(client: pg.PoolClient, moment: Moment, damaged: Damaged): Promise<Map<Damage, number>> {
  // A Builder is able to repair when it is at its repair and no fight runs there.
  const builders = await client.query<{
    seat: number;
    slot: number;
    space: SpaceId;
    job_space: SpaceId;
    repairing: SpaceId | null;
    repairing_kind: DamageKind | null;
    able: boolean;
  }>(
    `SELECT b.seat, b.slot, b.space, j.space AS job_space, b.repairing, b.repairing_kind, NOT EXISTS (
       SELECT 1 FROM fights f WHERE f.game_id = b.game_id AND f.space = b.space) AS able
     FROM builders b JOIN build_jobs j ON j.id = b.job_id
     WHERE b.game_id = $1 AND b.state = 'working' AND j.kind = 'repair' ORDER BY b.seat, b.slot`,
    [moment.gameId],
  );
  const workers = new Map<Damage, number>();
  for (const builder of builders.rows) {
    const { seat, slot, space: at, job_space: jobSpace, repairing: current } = builder;
    const target = builder.able ? choose(moment.map, damaged, { seat, at, jobSpace, current }) : null;
    if (target !== null) {
      workers.set(target, (workers.get(target) ?? 0) + 1);
    }
    const space = target?.space ?? null;
    const kind = target?.kind ?? null;
    if (space !== current || (space !== null && kind !== builder.repairing_kind)) {
      await client.query(
        "UPDATE builders SET repairing = $4, repairing_kind = $5 WHERE game_id = $1 AND seat = $2 AND slot = $3",
        [moment.gameId, seat, slot, space, kind],
      );
    }
  }
  return workers;
}

/** Brings repairs and queues in line with where Builders, fights and damage are now, and queues when each repair will be done. */
export async function syncRepairs(client: pg.PoolClient, moment: Moment): Promise<void> {
  const { gameId, now, schedule } = moment;
  const damaged = new Map<SpaceId, Damage[]>();
  for (const damage of await loadDamage(client, moment)) {
    if (damage.left > 0) {
      damaged.set(damage.space, [...(damaged.get(damage.space) ?? []), damage]);
      continue;
    }
    await client.query("DELETE FROM space_damage WHERE game_id = $1 AND space = $2 AND kind = $3", [
      gameId,
      damage.space,
      damage.kind,
    ]);
    await cancelDone(client, gameId, damage);
    if (damage.kind === "town") {
      await paceTown(client, moment, damage.space, damage.level, 0);
    }
  }

  // Before the queues, so a site finished now frees its Builder, and again for one that has just arrived.
  await syncSites(client, moment);
  await dropDoneJobs(client, moment, damaged);
  await sendHome(client, moment);
  await setOff(client, moment);
  await syncSites(client, moment);
  const workers = await countWorkers(client, moment, damaged);

  for (const damage of [...damaged.values()].flat()) {
    const { space, kind, left, workers: before } = damage;
    const count = workers.get(damage) ?? 0;
    if (count === before) {
      continue;
    }
    await client.query(
      `UPDATE space_damage SET work_left_ms = $4, workers = $5, counted_at = $6
       WHERE game_id = $1 AND space = $2 AND kind = $3`,
      [gameId, space, kind, left, count, count === 0 ? null : now],
    );
    await cancelDone(client, gameId, damage);
    if (count > 0) {
      await schedule(REPAIR_DONE, now + Math.ceil(left / count), { space, damage: kind });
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
