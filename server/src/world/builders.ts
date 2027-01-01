/**
 * Builders and the build queue (design MH-10, MH-15, #530). A seat has one Builder for each town it owns. A Builder
 * lives at the hold and is not a unit: it takes no orders and has no vision. It travels as a bearer does, to the job
 * that is next in its seat's queue and back, and returns to the hold after every job before it takes another.
 *
 * `repairs.ts` (run by `syncFights`) says who takes which job, who works on what and who goes home; this file holds the
 * walking and the commands of the owner: add a repair or a building, move, remove and resume, and remove a build site
 * (`buildings.ts`; a finished building cannot be removed). A raider destroys a Builder and a fight stops it
 * (`noncombatants.ts`).
 *
 * The queue is only its owner's: every command checks, under the game lock, that the account holds the seat and that the
 * seat is not frozen, and looks a job up by game and seat, so another seat's job answers like one that does not exist.
 */
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { checkBuild, demolish } from "./buildings.ts";
import type { BuildPreview } from "./buildings.ts";
import { syncFights } from "./combat.ts";
import { scheduleEvent } from "./game.ts";
import type { SpaceId } from "./game-map.ts";
import { builderPace, nextHop } from "./movement.ts";
import { repairStand } from "./repairs.ts";
import { BUILDER_ARRIVE, isDeadly, loseBuilder } from "./noncombatants.ts";
import { NO_PLAYER, holdsSeat, requireNotFrozen } from "./seat-access.ts";
import type { SeatActor } from "./seat-access.ts";
import { runCommand } from "./settle.ts";
import type { CommandContext, EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import { loadRoadConditions, requireSpace } from "./units.ts";
import type { Moment } from "./units.ts";

export { BUILDER_ARRIVE };

export type JobKind = "repair" | "build";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Gives a seat one more Builder, at its hold: called for every town it comes to own. */
export async function addBuilder(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  await client.query(
    `INSERT INTO builders (game_id, seat, slot)
     SELECT $1, $2, COALESCE(max(slot) + 1, 0) FROM builders WHERE game_id = $1 AND seat = $2`,
    [gameId, seat],
  );
}

/** A Builder as its walking needs it: where it is and the step it is on, if any. */
export interface Walker {
  seat: number;
  slot: number;
  /** The space it is in: the hold while it is there. */
  space: SpaceId;
  /** The space its step goes to, null while it is not on one. */
  nextSpace: SpaceId | null;
}

async function cancelArrival(client: pg.PoolClient, gameId: string, seat: number, slot: number): Promise<void> {
  await client.query(
    `DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3
       AND (payload->>'slot')::int = $4`,
    [gameId, BUILDER_ARRIVE, seat, slot],
  );
}

/**
 * Starts the step from `walker.space` towards `destination` now, by the fastest way under the current roads. With a
 * fight at either end it is stored stopped, with no arrival queued, as a bearer's is.
 */
async function startStep(client: pg.PoolClient, moment: Moment, walker: Walker, destination: SpaceId): Promise<void> {
  const { gameId, config, map, now, schedule } = moment;
  const changed = await loadRoadConditions(client, gameId, map, config);
  const hop = nextHop(builderPace(config), map, changed, walker.space, destination);
  if (hop === null) {
    throw new Error(`No hop for a Builder from ${walker.space} to ${destination} (game ${gameId})`);
  }
  const arrivesAt = now + hop.durationMs;
  const fought = await client.query<{ space: SpaceId }>(
    "SELECT space FROM fights WHERE game_id = $1 AND space = ANY($2)",
    [gameId, [walker.space, hop.to]],
  );
  const paused = fought.rows.length > 0;
  const outside = paused && !fought.rows.some((row) => row.space === walker.space);
  await client.query(
    `UPDATE builders SET state = 'travelling', space = $4, destination = $5, next_space = $6, departed_at = $7,
       arrives_at = $8, paused_at = $9, waiting_outside = $10, repairing = NULL
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [gameId, walker.seat, walker.slot, walker.space, destination, hop.to, now, arrivesAt, paused ? now : null, outside],
  );
  if (!paused) {
    await schedule(BUILDER_ARRIVE, arrivesAt, { seat: walker.seat, slot: walker.slot });
  }
}

/** Puts a Builder at its hold, free for the next job. */
async function rest(client: pg.PoolClient, gameId: string, seat: number, slot: number): Promise<void> {
  await client.query(
    `UPDATE builders SET state = 'at_hold', job_id = NULL, space = NULL, destination = NULL, next_space = NULL,
       departed_at = NULL, arrives_at = NULL, paused_at = NULL, waiting_outside = false, repairing = NULL
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [gameId, seat, slot],
  );
}

/** A Builder that is where it was going: home, or at its job's space. */
async function stopAt(client: pg.PoolClient, moment: Moment, walker: Walker, space: SpaceId): Promise<void> {
  if (space === moment.map.holdForSeat(walker.seat)) {
    const jobless = await client.query(
      "SELECT 1 FROM builders WHERE game_id = $1 AND seat = $2 AND slot = $3 AND job_id IS NULL",
      [moment.gameId, walker.seat, walker.slot],
    );
    if ((jobless.rowCount ?? 0) > 0) {
      await rest(client, moment.gameId, walker.seat, walker.slot);
      return;
    }
  }
  await client.query(
    `UPDATE builders SET state = 'working', space = $4, destination = NULL, next_space = NULL, departed_at = NULL,
       arrives_at = NULL, paused_at = NULL, waiting_outside = false
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [moment.gameId, walker.seat, walker.slot, space],
  );
}

/**
 * Sends a Builder towards `destination` from where it is. A step already going that way keeps its timing; if it is in
 * the destination it stops there at once, dropping the step it was on, as a unit does.
 */
export async function headTo(client: pg.PoolClient, moment: Moment, walker: Walker, destination: SpaceId): Promise<void> {
  if (walker.space === destination) {
    await cancelArrival(client, moment.gameId, walker.seat, walker.slot);
    await stopAt(client, moment, walker, destination);
    return;
  }
  if (walker.nextSpace !== null) {
    const changed = await loadRoadConditions(client, moment.gameId, moment.map, moment.config);
    const hop = nextHop(builderPace(moment.config), moment.map, changed, walker.space, destination);
    if (hop?.to === walker.nextSpace) {
      await client.query(
        "UPDATE builders SET destination = $4 WHERE game_id = $1 AND seat = $2 AND slot = $3",
        [moment.gameId, walker.seat, walker.slot, destination],
      );
      return;
    }
    await cancelArrival(client, moment.gameId, walker.seat, walker.slot);
  }
  await startStep(client, moment, walker, destination);
}

/** A Builder reached the end of a step: it is destroyed, stops where it was going or starts the next one. */
async function onBuilderArrive(context: EventContext): Promise<{ result: "destroyed" | "arrived" | "onward" }> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  const { seat, slot } = context.event.payload as { seat: number; slot: number };
  const found = await client.query<{ space: SpaceId; destination: SpaceId }>(
    `UPDATE builders SET space = next_space WHERE game_id = $1 AND seat = $2 AND slot = $3 AND state = 'travelling'
     RETURNING space, destination`,
    [gameId, seat, slot],
  );
  const builder = found.rows[0];
  if (builder === undefined) {
    throw new Error(`Builder ${String(seat)}/${String(slot)} arrived but is not travelling (game ${gameId})`);
  }
  const { space, destination } = builder;
  const walker: Walker = { seat, slot, space, nextSpace: null };
  let result: "destroyed" | "arrived" | "onward";
  if (await isDeadly(client, gameId, space)) {
    await loseBuilder(client, moment, walker);
    result = "destroyed";
  } else if (space === destination) {
    await stopAt(client, moment, walker, space);
    result = "arrived";
  } else {
    await startStep(client, moment, walker, destination);
    result = "onward";
  }
  await syncFights(client, moment);
  return { result };
}

export const builderHandlers: EventHandlers = {
  [BUILDER_ARRIVE]: onBuilderArrive,
};

/** Who is changing which seat's queue. */
export interface QueueActor {
  gameId: string;
  /** The caller takes it from the account's own seat, never from the request. */
  seat: number;
  /**
   * The signed-in account: it must still hold `seat` once the game is settled, or the call is refused like a
   * non-member's (a kick, #299). A caller with no player says so with `NO_PLAYER`.
   */
  accountId: SeatActor;
}

/** Runs one change of the actor's own queue: the seat checks come first, then `body`. */
export async function queueCommand<T>(
  deps: WorldDeps,
  actor: QueueActor,
  body: (context: CommandContext, moment: Moment) => Promise<{ value: T; changed: boolean }>,
): Promise<T> {
  const done = await runCommand<{ value: T } | null>(deps, actor.gameId, async (context) => {
    const { client, game, map, now } = context;
    // First, and answered instead of thrown, so a kick the settle just made is kept.
    if (actor.accountId !== NO_PLAYER && !(await holdsSeat(client, game.id, actor.seat, actor.accountId))) {
      return { value: null, changed: false };
    }
    await requireNotFrozen(client, game.id, actor.seat);
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
      scheduleEvent(client, game.id, kind, dueAt, payload);
    const outcome = await body(context, { gameId: game.id, config: game.config, map, now, schedule });
    return { value: { value: outcome.value }, changed: outcome.changed };
  });
  if (done === null) {
    throw gameNotFound();
  }
  return done.value;
}

interface JobRow {
  id: string;
  kind: JobKind;
  space: SpaceId;
  started: boolean;
  paused: boolean;
}

/** The actor's own job, or a 404: another seat's job is no more found than one that never was. */
async function ownJob(client: pg.PoolClient, actor: QueueActor, jobId: string): Promise<JobRow> {
  const found = UUID.test(jobId)
    ? await client.query<JobRow>(
      "SELECT id, kind, space, started, paused FROM build_jobs WHERE game_id = $1 AND seat = $2 AND id = $3",
      [actor.gameId, actor.seat, jobId],
    )
    : null;
  const job = found?.rows[0];
  if (job === undefined) {
    throw new AppError(404, "job_not_found", "That job is not in your build queue.");
  }
  return job;
}

export interface AddJobInput extends QueueActor {
  space: string;
  /** A client-generated UUID; repeating it returns the first job's id and creates nothing. */
  idempotencyKey: string;
}

/** The job an earlier add with this key made, and the key as it is stored. */
async function earlierJob(
  client: pg.PoolClient,
  input: AddJobInput,
): Promise<{ key: string; jobId: string | undefined }> {
  if (!UUID.test(input.idempotencyKey)) {
    throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
  }
  const key = input.idempotencyKey.toLowerCase();
  const earlier = await client.query<{ job_id: string }>(
    "SELECT job_id FROM build_job_keys WHERE game_id = $1 AND seat = $2 AND idempotency_key = $3",
    [input.gameId, input.seat, key],
  );
  return { key, jobId: earlier.rows[0]?.job_id };
}

/** Puts a checked job at the end of the queue and keeps its key. A free Builder leaves for it at once. */
async function appendJob(
  client: pg.PoolClient,
  moment: Moment,
  input: AddJobInput,
  key: string,
  job: { kind: JobKind; building: string | null },
): Promise<{ value: { jobId: string }; changed: boolean }> {
  const created = await client.query<{ id: string }>(
    `INSERT INTO build_jobs (game_id, seat, kind, building, space, position)
     SELECT $1, $2, $3, $4, $5, COALESCE(max(position) + 1, 0) FROM build_jobs WHERE game_id = $1 AND seat = $2
     RETURNING id`,
    [input.gameId, input.seat, job.kind, job.building, input.space],
  );
  const jobId = (created.rows[0] as { id: string }).id;
  await client.query(
    "INSERT INTO build_job_keys (game_id, seat, idempotency_key, job_id) VALUES ($1, $2, $3, $4)",
    [input.gameId, input.seat, key, jobId],
  );
  await syncFights(client, moment);
  return { value: { jobId }, changed: true };
}

/** Adds the repair of a space to the end of the queue: a damaged road, or the seat's own damaged town or building. */
export function addRepair(deps: WorldDeps, input: AddJobInput): Promise<{ jobId: string }> {
  return queueCommand(deps, input, async ({ client, game, map }, moment) => {
    const { key, jobId } = await earlierJob(client, input);
    if (jobId !== undefined) {
      return { value: { jobId }, changed: false };
    }
    requireSpace(map, input.space);
    const damaged = await client.query(
      `SELECT 1 FROM space_damage d WHERE d.game_id = $1 AND d.space = $2 AND (d.kind = 'road'
         OR (d.kind = 'town' AND EXISTS (
           SELECT 1 FROM towns t WHERE t.game_id = d.game_id AND t.space = d.space AND t.seat = $3))
         OR (d.kind = 'building' AND EXISTS (
           SELECT 1 FROM buildings b WHERE b.game_id = d.game_id AND b.space = d.space AND b.built AND b.seat = $3)))`,
      [game.id, input.space, input.seat],
    );
    if (damaged.rowCount === 0) {
      throw new AppError(409, "not_damaged", "Nothing there needs repairing.");
    }
    const stand = await repairStand(client, game.id, input.seat, input.space);
    if (!map.reachable(map.holdForSeat(input.seat), stand)) {
      throw new AppError(400, "unreachable_space", "There is no way from your hold to that space.");
    }
    const queued = await client.query(
      "SELECT 1 FROM build_jobs WHERE game_id = $1 AND seat = $2 AND kind = 'repair' AND space = $3",
      [game.id, input.seat, input.space],
    );
    if ((queued.rowCount ?? 0) > 0) {
      throw new AppError(409, "already_queued", "That is already in your build queue.");
    }
    return appendJob(client, moment, input, key, { kind: "repair", building: null });
  });
}

/** Adds a resource building (#506) to the end of the queue. */
export function addBuild(deps: WorldDeps, input: AddJobInput & { building: unknown }): Promise<{ jobId: string }> {
  return queueCommand(deps, input, async ({ client }, moment) => {
    const { key, jobId } = await earlierJob(client, input);
    if (jobId !== undefined) {
      return { value: { jobId }, changed: false };
    }
    const checked = await checkBuild(client, moment, input.seat, input.space, input.building);
    return appendJob(client, moment, input, key, { kind: "build", building: checked.building });
  });
}

/** What the owner is shown before adding a building: the checks of `addBuild`, and the routes. Changes nothing. */
export function previewBuild(
  deps: WorldDeps,
  input: QueueActor & { space: string; building: unknown },
): Promise<BuildPreview> {
  return queueCommand(deps, input, async ({ client }, moment) => ({
    value: await checkBuild(client, moment, input.seat, input.space, input.building),
    changed: false,
  }));
}

export interface MoveJobInput extends QueueActor {
  jobId: string;
  /** The waiting job to put it in front of, or null for the end of the queue. */
  before: string | null;
}

/**
 * Puts a waiting job in front of another one. Jobs are named, not numbered, so a Builder leaving between the view and
 * this call cannot shift what is meant: a job it has started is refused (409) and nothing moves.
 */
export function moveJob(deps: WorldDeps, input: MoveJobInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client }) => {
    const job = await ownJob(client, input, input.jobId);
    const before = input.before === null ? null : await ownJob(client, input, input.before);
    if (job.started || before?.started === true) {
      throw new AppError(409, "job_started", "That job has started and is locked in its place.");
    }
    if (before?.id === job.id) {
      return { value: undefined, changed: false };
    }
    const rows = await client.query<{ id: string }>(
      "SELECT id FROM build_jobs WHERE game_id = $1 AND seat = $2 ORDER BY position",
      [input.gameId, input.seat],
    );
    const was = rows.rows.map((row) => row.id);
    const order = was.filter((id) => id !== job.id);
    order.splice(before === null ? order.length : order.indexOf(before.id), 0, job.id);
    if (order.every((id, index) => id === was[index])) {
      return { value: undefined, changed: false };
    }
    await client.query(
      `UPDATE build_jobs j SET position = o.position - 1
       FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, position)
       WHERE j.game_id = $1 AND j.seat = $2 AND j.id = o.id`,
      [input.gameId, input.seat, order],
    );
    return { value: undefined, changed: true };
  });
}

export interface JobInput extends QueueActor {
  jobId: string;
}

/**
 * Takes a job off the queue. Its Builder, if it had left, goes home. A repair's progress stays on the road; a building
 * job takes its site with it (designer, 2026-12-31).
 */
export function removeJob(deps: WorldDeps, input: JobInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client }, moment) => {
    const job = await ownJob(client, input, input.jobId);
    await client.query("DELETE FROM build_jobs WHERE game_id = $1 AND seat = $2 AND id = $3", [
      input.gameId,
      input.seat,
      job.id,
    ]);
    if (job.kind === "build") {
      const site = await client.query<{ id: string }>(
        "SELECT id FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3 AND NOT built",
        [input.gameId, input.seat, job.space],
      );
      for (const { id } of site.rows) {
        await demolish(client, moment, id);
      }
    }
    await syncFights(client, moment);
    return { value: undefined, changed: true };
  });
}

/** Lets a job paused by the loss of its Builder be taken again, in its place. */
export function resumeJob(deps: WorldDeps, input: JobInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client }, moment) => {
    const job = await ownJob(client, input, input.jobId);
    if (!job.paused) {
      return { value: undefined, changed: false };
    }
    await client.query("UPDATE build_jobs SET paused = false WHERE game_id = $1 AND seat = $2 AND id = $3", [
      input.gameId,
      input.seat,
      job.id,
    ]);
    await syncFights(client, moment);
    return { value: undefined, changed: true };
  });
}

/**
 * Removes the actor's own build site at once, with its job. A finished building of theirs is refused (#587); any other
 * space answers as an empty one.
 */
export function removeBuilding(deps: WorldDeps, input: QueueActor & { space: string }): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client, map }, moment) => {
    requireSpace(map, input.space);
    const found = await client.query<{ id: string; built: boolean }>(
      "SELECT id, built FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3",
      [input.gameId, input.seat, input.space],
    );
    const building = found.rows[0];
    if (building === undefined) {
      throw new AppError(404, "building_not_found", "You have nothing built there.");
    }
    if (building.built) {
      throw new AppError(409, "already_built", "A finished building cannot be removed.");
    }
    await client.query("DELETE FROM build_jobs WHERE game_id = $1 AND seat = $2 AND kind = 'build' AND space = $3", [
      input.gameId,
      input.seat,
      input.space,
    ]);
    await demolish(client, moment, building.id);
    await syncFights(client, moment);
    return { value: undefined, changed: true };
  });
}
