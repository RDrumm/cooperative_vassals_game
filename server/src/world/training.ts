/**
 * Training at the hold (design MH-21, #508): a seat queues Scouts and Soldiers, one queue for both, and the hold trains
 * them one at a time. A unit's whole cost leaves the supply when it is queued; cancelling it, also the one in training,
 * puts the cost back, up to the supply's cap. Cost, time and the longest queue (the unit in training counts) are the
 * game's ruleset numbers, which never change, so the refund is read from them and not stored.
 *
 * Only the job in training has an event. It puts the unit at the hold and starts the next one at its own due time, so a
 * queue runs on while nobody is online, in a frozen seat too. The two commands are the owner's only, as for the build
 * queue (`queueCommand`).
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { queueCommand } from "./builders.ts";
import type { QueueActor } from "./builders.ts";
import { GOODS, addGoods, supplyCap } from "./goods.ts";
import type { GoodAmount } from "./goods.ts";
import type { Ruleset } from "./ruleset.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { UNIT_KINDS, createUnit } from "./units.ts";
import type { Moment, UnitKind } from "./units.ts";

export const UNIT_TRAINED = "unit_trained";

const HOUR_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The goods a unit can cost. */
const COST_GOODS = ["food", "wood", "gold"] as const;

export type TrainingConfig = Pick<
  Ruleset,
  "training_queue_limit" | `training_${UnitKind}_hours` | `training_${UnitKind}_${(typeof COST_GOODS)[number]}`
>;

/** What training one unit of a kind costs, in the order of `GOODS`; a good it does not take is left out. */
export function trainingCost(config: TrainingConfig, kind: UnitKind): GoodAmount[] {
  return GOODS.flatMap((good) => {
    const taken = COST_GOODS.find((one) => one === good);
    const amount = taken === undefined ? 0 : config[`training_${kind}_${taken}`];
    return amount > 0 ? [{ good, amount }] : [];
  });
}

export function trainingMs(config: TrainingConfig, kind: UnitKind): number {
  return config[`training_${kind}_hours`] * HOUR_MS;
}

/** Starts the seat's first waiting job, if none is in training. */
async function startNext(client: pg.PoolClient, moment: Moment, seat: number): Promise<void> {
  const { gameId, config, now, schedule } = moment;
  const waiting = await client.query<{ id: string; kind: UnitKind; finishes_at: string | null }>(
    `SELECT id, kind, finishes_at FROM training_jobs WHERE game_id = $1 AND seat = $2
     ORDER BY finishes_at NULLS LAST, position LIMIT 1`,
    [gameId, seat],
  );
  const next = waiting.rows[0];
  if (next === undefined || next.finishes_at !== null) {
    return;
  }
  const finishesAt = now + trainingMs(config, next.kind);
  await client.query("UPDATE training_jobs SET finishes_at = $2 WHERE id = $1", [next.id, finishesAt]);
  await schedule(UNIT_TRAINED, finishesAt, { seat, jobId: next.id });
}

/** Takes a unit's cost from the supply, or refuses (409) and takes nothing. Call under the game lock. */
async function pay(client: pg.PoolClient, gameId: string, hold: string, cost: readonly GoodAmount[]): Promise<void> {
  const held = await client.query<GoodAmount>(
    "SELECT good, amount FROM stores WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2",
    [gameId, hold],
  );
  const short = cost.some(({ good, amount }) => (held.rows.find((row) => row.good === good)?.amount ?? 0) < amount);
  if (short) {
    throw new AppError(409, "cannot_afford", "Your supply does not hold enough goods for that.");
  }
  for (const { good, amount } of cost) {
    await client.query(
      `UPDATE stores SET amount = amount - $4
       WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3`,
      [gameId, hold, good, amount],
    );
  }
}

export interface AddTrainingInput extends QueueActor {
  /** Checked here: it comes from a request. */
  kind: unknown;
  /** A client-generated UUID; repeating it returns the first job's id, and queues and charges nothing. */
  idempotencyKey: string;
}

/** Pays for a unit and adds it to the end of the queue. With nothing in training it starts at once. */
export function addTraining(deps: Parameters<typeof queueCommand>[0], input: AddTrainingInput): Promise<{ jobId: string }> {
  return queueCommand(deps, input, async ({ client, game, map }, moment) => {
    if (!UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    const earlier = await client.query<{ job_id: string }>(
      "SELECT job_id FROM training_job_keys WHERE game_id = $1 AND seat = $2 AND idempotency_key = $3",
      [game.id, input.seat, key],
    );
    const first = earlier.rows[0];
    if (first !== undefined) {
      return { value: { jobId: first.job_id }, changed: false };
    }
    const kind = UNIT_KINDS.find((one) => one === input.kind);
    if (kind === undefined) {
      throw new AppError(400, "bad_request", "That is not a kind of unit.");
    }
    const queued = await client.query<{ length: number }>(
      "SELECT count(*)::integer AS length FROM training_jobs WHERE game_id = $1 AND seat = $2",
      [game.id, input.seat],
    );
    if ((queued.rows[0] as { length: number }).length >= game.config.training_queue_limit) {
      throw new AppError(409, "queue_full", "Your training queue is full.");
    }
    await pay(client, game.id, map.holdForSeat(input.seat), trainingCost(game.config, kind));
    const created = await client.query<{ id: string }>(
      `INSERT INTO training_jobs (game_id, seat, kind, position)
       SELECT $1, $2, $3, COALESCE(max(position) + 1, 0) FROM training_jobs WHERE game_id = $1 AND seat = $2
       RETURNING id`,
      [game.id, input.seat, kind],
    );
    const jobId = (created.rows[0] as { id: string }).id;
    await client.query(
      "INSERT INTO training_job_keys (game_id, seat, idempotency_key, job_id) VALUES ($1, $2, $3, $4)",
      [game.id, input.seat, key, jobId],
    );
    await startNext(client, moment, input.seat);
    return { value: { jobId }, changed: true };
  });
}

export interface CancelTrainingInput extends QueueActor {
  jobId: string;
}

/**
 * Takes a unit off the queue and puts its whole cost back, up to the cap. A job that is not in the seat's queue (also
 * one finished, cancelled before or another seat's) answers 404, so nothing is given back twice.
 */
export function cancelTraining(deps: Parameters<typeof queueCommand>[0], input: CancelTrainingInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client, game, map }, moment) => {
    const removed = UUID.test(input.jobId)
      ? await client.query<{ kind: UnitKind }>(
        "DELETE FROM training_jobs WHERE game_id = $1 AND seat = $2 AND id = $3 RETURNING kind",
        [game.id, input.seat, input.jobId],
      )
      : null;
    const job = removed?.rows[0];
    if (job === undefined) {
      throw new AppError(404, "job_not_found", "That unit is not in your training queue.");
    }
    // The stored id is the lower-case one, which is what the event payload holds.
    await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'jobId' = $3", [
      game.id,
      UNIT_TRAINED,
      input.jobId.toLowerCase(),
    ]);
    const hold = map.holdForSeat(input.seat);
    for (const { good, amount } of trainingCost(game.config, job.kind)) {
      await addGoods(client, game.id, { kind: "hold", id: hold }, good, amount, supplyCap(game.config, good));
    }
    await startNext(client, moment, input.seat);
    return { value: undefined, changed: true };
  });
}

/** The unit in training is done: it appears at its hold, as any new unit does, and the next one starts. */
async function onUnitTrained(context: EventContext): Promise<{ unitId: string }> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  const { seat, jobId } = context.event.payload as { seat: number; jobId: string };
  const done = await client.query<{ kind: UnitKind }>(
    "DELETE FROM training_jobs WHERE game_id = $1 AND seat = $2 AND id = $3 RETURNING kind",
    [gameId, seat, jobId],
  );
  const job = done.rows[0];
  if (job === undefined) {
    throw new Error(`Training job ${jobId} finished but is not queued (game ${gameId})`);
  }
  const unitId = await createUnit(client, moment, { seat, kind: job.kind, space: map.holdForSeat(seat) });
  await startNext(client, moment, seat);
  return { unitId };
}

export const trainingHandlers: EventHandlers = {
  [UNIT_TRAINED]: onUnitTrained,
};
