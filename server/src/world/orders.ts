/**
 * Sending orders (architecture C2, design MH-02, MH-09): the only order is "move to space X", and the space the unit is
 * in means stop (Q2 in #196). An order rides a free bearer from the sender's hold, which chases the unit (`bearers.ts`)
 * and hands the order over (`receiveOrder` in `units.ts`). Nothing tells the sender whether it was applied or ignored;
 * they see their own units live. With no bearer free, an order waits in a queue and leaves when one is back
 * (`send-queue.ts`).
 */
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { freeBearer, startHop } from "./bearers.ts";
import { scheduleEvent } from "./game.ts";
import { NO_PLAYER, holdsSeat, requireNotFrozen } from "./seat-access.ts";
import type { SeatActor } from "./seat-access.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { logAction, runCommand } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";
import type { Ruleset } from "./ruleset.ts";
import { earlierQueuedSend, hasQueuedSends, queueSend } from "./send-queue-store.ts";
import { ownUnitSpace, receiveOrder, requireSpace, requireWay, unitPosition } from "./units.ts";
import type { Moment, OrderResult, Scheduler } from "./units.ts";

/** The event-log kind for an order handed over at send, which has no bearer arrival to record its outcome. */
export const ORDER_AT_HOLD = "order_at_hold";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendOrderInput {
  gameId: string;
  /** The caller must already have checked that the account holds this seat. */
  fromSeat: number;
  /**
   * The signed-in account sending it: it must still hold `fromSeat` once the game is settled, or the call is refused
   * like a non-member's (a kick, #299). A caller with no player says so with `NO_PLAYER`.
   */
  accountId: SeatActor;
  unitId: string;
  destination: string;
  /** A client-generated UUID; repeating it returns the first result and creates nothing. */
  idempotencyKey: string;
}

/** Sent, or waiting for a free bearer (#496); a waiting one keeps its id when it leaves. */
export type SentOrder = { orderId: string; sentAt: number } | { orderId: string; queued: true };

/**
 * The next number for an order to a unit (C2): the server's game time, or one more than the last number issued for the
 * unit when that is later, so two sends at one game time (a paused clock) still have an order. Call under the game lock.
 */
async function nextSequence(client: pg.PoolClient, gameId: string, unitId: string, now: number): Promise<number> {
  const result = await client.query<{ last: string | null }>(
    "SELECT max(seq) AS last FROM orders WHERE game_id = $1 AND unit_id = $2",
    [gameId, unitId],
  );
  const last = result.rows[0]?.last ?? null;
  return last === null ? now : Math.max(now, Number(last) + 1);
}

export interface OrderAtOnce {
  /** The id to store the order with. */
  orderId: string;
  unitId: string;
  destination: string;
}

/**
 * QA only (architecture 10.2): gives a unit an order with no bearer. It counts as an order its owner sends now (decided
 * 2026-11-29, #200): it takes the unit's next sequence number, so an older order still on the way is ignored when it
 * arrives. A frozen seat's unit may still be ordered this way, a tester tool (designer, 2026-12-12, #301); every other
 * send is refused. Call under the game lock.
 */
export async function orderAtOnce(
  client: pg.PoolClient,
  config: Ruleset,
  map: WorldMap,
  gameId: string,
  order: OrderAtOnce,
  now: number,
  schedule: Scheduler,
): Promise<{ seat: number; result: OrderResult }> {
  const { orderId, unitId, destination } = order;
  requireSpace(map, destination);
  const unit = await unitPosition(client, gameId, unitId);
  if (unit === null) {
    throw new AppError(404, "unit_not_found", "That unit is not in this game.");
  }
  requireWay(map, unit.space, destination);
  const { seat } = unit;
  const seq = await nextSequence(client, gameId, unitId, now);
  // No client sent it, so the order's own id serves as its idempotency key.
  await client.query(
    `INSERT INTO orders (id, game_id, sender_seat, unit_id, destination, sent_at, seq, idempotency_key)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $1::uuid)`,
    [orderId, gameId, seat, unitId, destination, now, seq],
  );
  const received = { gameId, seat, unitId, destination, seq };
  return { seat, result: await receiveOrder(client, config, map, received, now, schedule) };
}

/** A checked order whose bearer is about to leave. */
export interface Dispatch {
  /** The id of the queued item it was; an order sent at once gets a new one. */
  id?: string;
  /** The send command's idempotency key, lower case. */
  key: string;
  seat: number;
  /** An own unit. */
  unitId: string;
  destination: string;
  /** The space the unit is in now. */
  target: SpaceId;
}

/**
 * Stores the order, sent now, which is what "newest order wins" compares, and launches its free bearer. A unit in the
 * sender's hold receives it at once and the bearer stays. Returns its id.
 */
export async function departOrder(
  client: pg.PoolClient,
  { gameId, config, map, now, schedule }: Moment,
  slot: number,
  order: Dispatch,
): Promise<string> {
  const { seat, unitId, destination, target } = order;
  const seq = await nextSequence(client, gameId, unitId, now);
  const created = await client.query<{ id: string }>(
    `INSERT INTO orders (id, game_id, sender_seat, unit_id, destination, sent_at, seq, idempotency_key)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [order.id ?? null, gameId, seat, unitId, destination, now, seq, order.key],
  );
  const orderId = (created.rows[0] as { id: string }).id;
  const hold: SpaceId = map.holdForSeat(seat);
  if (target === hold) {
    const received = { gameId, seat, unitId, destination, seq };
    const result = await receiveOrder(client, config, map, received, now, schedule);
    const record = { kind: ORDER_AT_HOLD, payload: { seat, slot, orderId } };
    await logAction(client, gameId, record, now, { seat, slot, at: hold, result }, "system");
  } else {
    const hop = { seat, slot, state: "outbound", messageId: null, orderId, from: hold, target, now } as const;
    await startHop(client, gameId, config, map, hop, schedule);
  }
  return orderId;
}

/**
 * Sends an order: validates it against what the sender can see (their own unit, a space on the map), takes a free bearer
 * from the sender's hold and launches it. A unit in the sender's hold is no distance away, so it receives the order at
 * once and the bearer never leaves, though one must still be free. With none free, or with earlier sends still waiting,
 * the order joins the sender's queue instead (#496). A unit that is not the sender's, unknown or removed gets the same
 * 404 as a game the caller is not in.
 */
export async function sendOrder(deps: WorldDeps, input: SendOrderInput): Promise<SentOrder> {
  const sent = await runCommand<SentOrder | null>(deps, input.gameId, async ({ client, game, map, now }) => {
    // First, and answered instead of thrown, so a kick the settle just made is kept.
    if (input.accountId !== NO_PLAYER && !(await holdsSeat(client, game.id, input.fromSeat, input.accountId))) {
      return { value: null, changed: false };
    }
    if (!UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    // Before the replay: a frozen seat is refused whatever it asks.
    await requireNotFrozen(client, game.id, input.fromSeat);

    // A repeat is answered before anything else is checked, so a retry gets the first result even when the unit is
    // gone or every bearer is away.
    const earlier = await client.query<{ id: string; sent_at: string }>(
      "SELECT id, sent_at FROM orders WHERE game_id = $1 AND sender_seat = $2 AND idempotency_key = $3",
      [game.id, input.fromSeat, key],
    );
    const first = earlier.rows[0];
    if (first !== undefined) {
      return { value: { orderId: first.id, sentAt: Number(first.sent_at) }, changed: false };
    }
    // Only while no row exists: a queued item that has left answers as a sent one.
    const queued = await earlierQueuedSend(client, game.id, input.fromSeat, "order", key);
    if (queued !== undefined) {
      return { value: { orderId: queued, queued: true }, changed: false };
    }

    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const unitId = input.unitId.toLowerCase();
    const target = await ownUnitSpace(client, game.id, input.fromSeat, unitId);
    if (target === null) {
      throw gameNotFound();
    }
    const destination: string = input.destination;
    requireSpace(map, destination);
    requireWay(map, target, destination);
    const slot = (await hasQueuedSends(client, game.id, input.fromSeat))
      ? null
      : await freeBearer(client, game.id, input.fromSeat);
    if (slot === null) {
      const send = { kind: "order", seat: input.fromSeat, idempotencyKey: key, unitId, destination } as const;
      const orderId = await queueSend(client, game.id, game.config.send_queue_limit, send);
      return { value: { orderId, queued: true }, changed: true };
    }
    const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
      scheduleEvent(client, game.id, kind, dueAt, payload);
    const moment = { gameId: game.id, config: game.config, map, now, schedule };
    const dispatch = { key, seat: input.fromSeat, unitId, destination, target };
    return { value: { orderId: await departOrder(client, moment, slot, dispatch), sentAt: now }, changed: true };
  });
  if (sent === null) {
    throw gameNotFound();
  }
  return sent;
}
