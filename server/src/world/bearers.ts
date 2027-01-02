/**
 * Bearers (architecture C1, C2, design MH-02): a seat has a fixed number of them, each carrying a message or an order
 * one hop at a time; each arrival is an event that starts the next hop. A bearer's path is the one with the least total
 * travel time under the current terrain and roads, chosen again when each hop starts, as a unit's is (`movement.ts`). A
 * message's bearer heads for the recipient's hold, delivers there and heads home. An order's bearer (launched by
 * `orders.ts`) chases its unit: at every space it heads for the space the unit is in now. It hands the order over as
 * soon as the two are in the same space, whether the bearer or the unit arrived there, and heads home. Each is in the
 * space it left until it arrives (MH-22). A raider destroys it and a fight stops it (`noncombatants.ts`). With no
 * bearer free, a send waits in a queue and leaves when one is back (`send-queue.ts`).
 */
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { NO_PLAYER, holdsSeat, requireNotFrozen } from "./seat-access.ts";
import type { SeatActor } from "./seat-access.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { scheduleEvent } from "./game.ts";
import type { Json } from "./game.ts";
import { bearerPace, fastestRoute } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";
import { runCommand } from "./settle.ts";
import type { EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import { BEARER_ARRIVE, cancelBearerArrival, isDeadly, loseBearer } from "./noncombatants.ts";
import { bearerFreed, earlierQueuedSend, hasQueuedSends, queueSend } from "./send-queue-store.ts";
import { noteSeenDeliveries } from "./sightings.ts";
import { loadRoadConditions, ownUnitSpace, receiveOrder, requireSpace } from "./units.ts";
import type { Moment, OrderResult } from "./units.ts";

export { BEARER_ARRIVE };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendMessageInput {
  gameId: string;
  fromSeat: number;
  /**
   * The signed-in account sending it: it must still hold `fromSeat` once the game is settled, or the call is refused
   * like a non-member's (a kick, #299). A caller with no player says so with `NO_PLAYER`.
   */
  accountId: SeatActor;
  toSeat: number;
  body: string;
  /** A space of the game's map the letter points at (#577), or absent. Only the id is stored. */
  place?: string;
  /** A client-generated UUID; repeating it returns the first result and creates nothing. */
  idempotencyKey: string;
}

/** Sent, or waiting for a free bearer (#496); a waiting one keeps its id when it leaves. */
export type SentMessage = { messageId: string; sentAt: number } | { messageId: string; queued: true };

/** A message as one seat sees it. `deliveredAt` is null until that seat may know of the delivery. */
export interface MessageView {
  id: string;
  fromSeat: number;
  toSeat: number;
  body: string;
  /** The one place the letter carries (#577): a space id, with nothing about the space. Absent without one. */
  place?: SpaceId;
  sentAt: number;
  deliveredAt: number | null;
  /** Sent to the sender only, while `deliveredAt` is null: the bearer that carried it was destroyed (#444). */
  bearerKilled?: true;
}

type Direction = "outbound" | "returning";

interface Hop {
  seat: number;
  slot: number;
  state: Direction;
  messageId: string | null;
  orderId: string | null;
  from: SpaceId;
  /** Where the bearer is heading: the far end going out, its own hold coming back. */
  target: SpaceId;
  now: number;
}

/** Where a started hop's arrival event gets queued: the settle's own `schedule`, or a plain insert for a command. */
export type BearerScheduler = (kind: string, dueAt: number, payload: { seat: number; slot: number }) => Promise<void>;

/**
 * Starts a hop now: picks the fastest route from where the bearer is under the current roads, stores it on the bearer and
 * queues the arrival, with the travel time fixed at this moment. A route is stored hold-first on the way home and walked
 * from its far end, so `route[0]` is always where a returning bearer is heading. A hop with a fight at either end is
 * stored paused, with no arrival queued, until the fight is over. Returns false, doing nothing, when
 * there is no hop to make; only a caller that can refuse its command uses this, every other one calls `startHop`.
 */
export async function tryStartHop(
  client: pg.PoolClient,
  gameId: string,
  config: Ruleset,
  map: WorldMap,
  hop: Hop,
  schedule: BearerScheduler,
): Promise<boolean> {
  const changed = await loadRoadConditions(client, gameId, map, config);
  const fastest = fastestRoute(bearerPace(config), map, changed, hop.from, hop.target);
  if (fastest === null) {
    return false;
  }
  const returning = hop.state === "returning";
  const route = returning ? fastest.path.toReversed() : fastest.path;
  const fromIndex = returning ? route.length - 1 : 0;
  const toIndex = returning ? route.length - 2 : 1;
  const arrivesAt = hop.now + fastest.first.durationMs;
  const fought = await client.query<{ space: SpaceId }>(
    "SELECT space FROM fights WHERE game_id = $1 AND space = ANY($2)",
    [gameId, [hop.from, fastest.first.to]],
  );
  const paused = fought.rows.length > 0;
  const outside = paused && !fought.rows.some((row) => row.space === hop.from);
  await client.query(
    `UPDATE bearers SET state = $4, message_id = $5, route = $6, from_index = $7, to_index = $8,
       departed_at = $9, arrives_at = $10, order_id = $11, paused_at = $12, waiting_outside = $13
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [gameId, hop.seat, hop.slot, hop.state, hop.messageId, route, fromIndex, toIndex, hop.now, arrivesAt, hop.orderId,
      paused ? hop.now : null, outside],
  );
  if (!paused) {
    await schedule(BEARER_ARRIVE, arrivesAt, { seat: hop.seat, slot: hop.slot });
  }
  return true;
}

/** As `tryStartHop`, but throws when there is no hop to make: a bearer must never be left travelling with no arrival. */
export async function startHop(
  client: pg.PoolClient,
  gameId: string,
  config: Ruleset,
  map: WorldMap,
  hop: Hop,
  schedule: BearerScheduler,
): Promise<void> {
  if (!(await tryStartHop(client, gameId, config, map, hop, schedule))) {
    throw new Error(
      `No route for bearer ${String(hop.seat)}/${String(hop.slot)} from ${hop.from} to ${hop.target} (game ${gameId})`,
    );
  }
}

/** The seat's lowest-slot bearer waiting at the hold, locked; null when every one is away. */
export async function freeBearer(client: pg.PoolClient, gameId: string, seat: number): Promise<number | null> {
  const bearer = await client.query<{ slot: number }>(
    `SELECT slot FROM bearers WHERE game_id = $1 AND seat = $2 AND state = 'at_hold'
     ORDER BY slot LIMIT 1 FOR UPDATE`,
    [gameId, seat],
  );
  return bearer.rows[0]?.slot ?? null;
}

/** A checked message whose bearer is about to leave. */
export interface Letter {
  /** The id of the queued item it was; a message sent at once gets a new one. */
  id?: string;
  /** The send command's idempotency key, lower case. */
  key: string;
  fromSeat: number;
  toSeat: number;
  body: string;
  place?: SpaceId | undefined;
}

/**
 * Stores the message, sent now, and launches its free bearer. Returns its id, or null, storing nothing, when there is no
 * route to the recipient's hold.
 */
export async function departMessage(
  client: pg.PoolClient,
  { gameId, config, map, now, schedule }: Moment,
  slot: number,
  letter: Letter,
): Promise<string | null> {
  const created = await client.query<{ id: string }>(
    `INSERT INTO messages (id, game_id, sender_seat, recipient_seat, body, sent_at, idempotency_key, place)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [letter.id ?? null, gameId, letter.fromSeat, letter.toSeat, letter.body, now, letter.key, letter.place ?? null],
  );
  const messageId = (created.rows[0] as { id: string }).id;
  const hop = {
    seat: letter.fromSeat,
    slot,
    state: "outbound",
    messageId,
    orderId: null,
    from: map.holdForSeat(letter.fromSeat),
    target: map.holdForSeat(letter.toSeat),
    now,
  } as const;
  if (!(await tryStartHop(client, gameId, config, map, hop, schedule))) {
    await client.query("DELETE FROM messages WHERE id = $1", [messageId]);
    return null;
  }
  return messageId;
}

interface MessageDbRow {
  id: string;
  sent_at: string;
}

/**
 * Sends a message: validates, takes a free bearer from the sender's hold and launches it. With none free, or with
 * earlier sends still waiting, it joins the sender's queue instead (#496).
 */
export async function sendMessage(deps: WorldDeps, input: SendMessageInput): Promise<SentMessage> {
  const sent = await runCommand<SentMessage | null>(deps, input.gameId, async ({ client, game, map, now }) => {
    // First, and answered instead of thrown, so a kick the settle just made is kept.
    if (input.accountId !== NO_PLAYER && !(await holdsSeat(client, game.id, input.fromSeat, input.accountId))) {
      return { value: null, changed: false };
    }
    if (typeof input.idempotencyKey !== "string" || !UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    const validSeat = (seat: number): boolean => Number.isSafeInteger(seat) && seat >= 0 && seat < 32_767;
    if (!validSeat(input.fromSeat) || !validSeat(input.toSeat)) {
      throw new AppError(404, "seat_not_found", "That seat is not in this game.");
    }
    // Before the replay: a frozen seat is refused whatever it asks.
    await requireNotFrozen(client, game.id, input.fromSeat);

    // A repeat is answered before anything else is checked, so a retry after the first call used the last bearer
    // still gets the first result.
    const earlier = await client.query<MessageDbRow>(
      "SELECT id, sent_at FROM messages WHERE game_id = $1 AND sender_seat = $2 AND idempotency_key = $3",
      [game.id, input.fromSeat, key],
    );
    const first = earlier.rows[0];
    if (first !== undefined) {
      return { value: { messageId: first.id, sentAt: Number(first.sent_at) }, changed: false };
    }
    // Only while no row exists: a queued item that has left answers as a sent one.
    const queued = await earlierQueuedSend(client, game.id, input.fromSeat, "message", key);
    if (queued !== undefined) {
      return { value: { messageId: queued, queued: true }, changed: false };
    }

    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const seats = await client.query<{ index: number }>(
      "SELECT index FROM seats WHERE game_id = $1 AND index = ANY($2::int[])",
      [game.id, [input.fromSeat, input.toSeat]],
    );
    const known = new Set(seats.rows.map((row) => row.index));
    if (!known.has(input.fromSeat) || !known.has(input.toSeat)) {
      throw new AppError(404, "seat_not_found", "That seat is not in this game.");
    }
    if (input.fromSeat === input.toSeat) {
      throw new AppError(400, "message_to_self", "A message must go to a different seat.");
    }
    if (typeof input.body !== "string" || input.body.trim() === "") {
      throw new AppError(400, "message_empty", "The message is empty.");
    }
    if (Array.from(input.body).length > game.config.message_max_length) {
      throw new AppError(
        400,
        "message_too_long",
        `A message may be at most ${String(game.config.message_max_length)} characters.`,
      );
    }

    if (input.place !== undefined) {
      requireSpace(map, input.place);
    }

    const noRoute = new AppError(409, "no_route", "There is no route to that hold.");
    const letter = { key, fromSeat: input.fromSeat, toSeat: input.toSeat, body: input.body, place: input.place };
    const slot = (await hasQueuedSends(client, game.id, input.fromSeat))
      ? null
      : await freeBearer(client, game.id, input.fromSeat);
    if (slot === null) {
      const roads = await loadRoadConditions(client, game.id, map, game.config);
      const [from, to] = [map.holdForSeat(input.fromSeat), map.holdForSeat(input.toSeat)];
      if (fastestRoute(bearerPace(game.config), map, roads, from, to) === null) {
        throw noRoute;
      }
      const messageId = await queueSend(client, game.id, game.config.send_queue_limit, {
        kind: "message",
        seat: input.fromSeat,
        idempotencyKey: key,
        toSeat: input.toSeat,
        body: input.body,
        ...(input.place === undefined ? {} : { place: input.place }),
      });
      return { value: { messageId, queued: true }, changed: true };
    }

    const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
      scheduleEvent(client, game.id, kind, dueAt, payload);
    const moment = { gameId: game.id, config: game.config, map, now, schedule };
    const messageId = await departMessage(client, moment, slot, letter);
    if (messageId === null) {
      throw noRoute;
    }
    return { value: { messageId, sentAt: now }, changed: true };
  });
  if (sent === null) {
    throw gameNotFound();
  }
  return sent;
}

interface BearerDbRow {
  state: "at_hold" | Direction;
  message_id: string | null;
  order_id: string | null;
  route: SpaceId[] | null;
  to_index: number | null;
}

interface BearerLookup {
  seat: number;
  slot: number;
  bearer: BearerDbRow;
}

async function lockBearer(context: EventContext, seat: number, slot: number): Promise<BearerLookup | null> {
  const found = await context.client.query<BearerDbRow>(
    `SELECT state, message_id, order_id, route, to_index FROM bearers
     WHERE game_id = $1 AND seat = $2 AND slot = $3 FOR UPDATE`,
    [context.gameId, seat, slot],
  );
  const bearer = found.rows[0];
  return bearer === undefined ? null : { seat, slot, bearer };
}

type ArrivalOutcome = {
  seat: number;
  slot: number;
  at: string;
  result: string;
};

/** A bearer reached the end of a hop: start the next one, deliver and turn around, or arrive home. */
async function onArrive(context: EventContext): Promise<ArrivalOutcome> {
  const { seat, slot } = context.event.payload as { seat: number; slot: number };
  const found = await lockBearer(context, seat, slot);
  if (
    found === null ||
    found.bearer.state === "at_hold" ||
    found.bearer.route === null ||
    found.bearer.to_index === null
  ) {
    throw new Error(`Bearer ${String(seat)}/${String(slot)} arrived but is not travelling (game ${context.gameId})`);
  }
  return arriveAt(context, found, found.bearer.to_index);
}

/** Handles a bearer being at route index `at`: the shared body of a normal arrival and a QA delivery. */
async function arriveAt(context: EventContext, { seat, slot, bearer }: BearerLookup, at: number): Promise<ArrivalOutcome> {
  const route = bearer.route as SpaceId[];
  const space = route[at] as SpaceId;
  // It is in the space it entered from here on, whatever happens next.
  await context.client.query(
    "UPDATE bearers SET from_index = $4, to_index = $4, paused_at = NULL WHERE game_id = $1 AND seat = $2 AND slot = $3",
    [context.gameId, seat, slot, at],
  );
  if (await isDeadly(context.client, context.gameId, space)) {
    await loseBearer(context.client, momentOf(context), seat, slot);
    return { seat, slot, at: space, result: "destroyed" };
  }
  const hop = (state: Direction): Promise<void> =>
    startHop(
      context.client,
      context.gameId,
      context.config,
      context.map,
      {
        seat,
        slot,
        state,
        messageId: bearer.message_id,
        orderId: bearer.order_id,
        from: space,
        target: state === "returning" ? context.map.holdForSeat(seat) : (route[route.length - 1] as SpaceId),
        now: context.now,
      },
      context.schedule,
    );

  if (bearer.state === "outbound" && bearer.order_id !== null) {
    const result = await chaseUnit(context, { seat, slot, orderId: bearer.order_id, here: space });
    return { seat, slot, at: space, result };
  }

  if (bearer.state === "outbound") {
    if (at < route.length - 1) {
      await hop("outbound");
      return { seat, slot, at: space, result: "onward" };
    }
    if (bearer.message_id !== null) {
      await context.client.query("UPDATE messages SET delivered_at = $2 WHERE id = $1", [
        bearer.message_id,
        context.now,
      ]);
      // One outbox row per delivery (the key is the message id), in this transaction. The push itself is sent after
      // the commit, outside the game lock, to the recipient seat's devices only.
      await context.client.query(
        `INSERT INTO push_outbox (message_id, game_id, recipient_seat)
         SELECT id, game_id, recipient_seat FROM messages WHERE id = $1
         ON CONFLICT (message_id) DO NOTHING`,
        [bearer.message_id],
      );
    }
    await hop("returning");
    // The bearer is still at the recipient's hold, so this is also where a sender sees the delivery happen.
    await noteSeenDeliveries(context.client, context.gameId, context.config, context.map);
    return { seat, slot, at: space, result: "delivered" };
  }

  if (at > 0) {
    await hop("returning");
    await noteSeenDeliveries(context.client, context.gameId, context.config, context.map);
    return { seat, slot, at: space, result: "homeward" };
  }
  if (bearer.message_id !== null) {
    // Home with the news: the sender learns of the delivery now, if they did not see it (design OQ-24).
    await context.client.query(
      "UPDATE messages SET bearer_returned_at = $2 WHERE id = $1 AND delivered_at IS NOT NULL",
      [bearer.message_id, context.now],
    );
  }
  await restAtHold(context, seat, slot);
  return { seat, slot, at: space, result: "home" };
}

const momentOf = ({ gameId, config, map, now, schedule }: EventContext): Moment =>
  ({ gameId, config, map, now, schedule });

/** Puts a bearer back at its hold, carrying nothing. */
async function restAtHold(context: BearerContext, seat: number, slot: number): Promise<void> {
  await context.client.query(
    `UPDATE bearers SET state = 'at_hold', message_id = NULL, order_id = NULL, route = NULL, from_index = NULL,
       to_index = NULL, departed_at = NULL, arrives_at = NULL, paused_at = NULL
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [context.gameId, seat, slot],
  );
  await bearerFreed(context.client, context.gameId, seat, context.now, context.schedule);
}

interface OrderErrand {
  seat: number;
  slot: number;
  orderId: string;
  /** The space the bearer has just reached. */
  here: SpaceId;
}

/**
 * An order's bearer at a space (Q1 in #196). If its unit is elsewhere, the bearer takes one hop along the fastest path
 * to where the unit is now (the space it left, while it is on an edge); the route is replaced at every space. If the
 * unit is here or gone, the errand ends (`handOver`).
 */
async function chaseUnit(context: EventContext, errand: OrderErrand): Promise<string> {
  const found = await context.client.query<CarriedOrder>("SELECT unit_id, destination, seq FROM orders WHERE id = $1", [
    errand.orderId,
  ]);
  const order = found.rows[0] as CarriedOrder;
  const target = await ownUnitSpace(context.client, context.gameId, errand.seat, order.unit_id);
  if (target !== null && target !== errand.here) {
    await walkWithOrder(context, errand, "outbound", target);
    return "onward";
  }
  return handOver(context, errand, order);
}

interface CarriedOrder {
  unit_id: string;
  destination: SpaceId;
  seq: string;
}

/** Starts one hop of an order's bearer now, from where it is towards `target`. */
function walkWithOrder(
  context: EventContext,
  { seat, slot, orderId, here }: OrderErrand,
  state: Direction,
  target: SpaceId,
): Promise<void> {
  return startHop(
    context.client,
    context.gameId,
    context.config,
    context.map,
    { seat, slot, state, messageId: null, orderId, from: here, target, now: context.now },
    context.schedule,
  );
}

/**
 * Gives the order to its unit (which drops it if the unit is gone) and turns the bearer home from the space it is in;
 * at its own hold it is home already.
 */
async function handOver(context: EventContext, errand: OrderErrand, order: CarriedOrder): Promise<OrderResult> {
  const { seat, slot, here } = errand;
  const received = {
    gameId: context.gameId,
    seat,
    unitId: order.unit_id,
    destination: order.destination,
    seq: Number(order.seq),
  };
  const result = await receiveOrder(context.client, context.config, context.map, received, context.now, context.schedule);
  const hold = context.map.holdForSeat(seat);
  if (here === hold) {
    await restAtHold(context, seat, slot);
  } else {
    await walkWithOrder(context, errand, "returning", hold);
  }
  return result;
}

export type UnitDelivery = {
  seat: number;
  slot: number;
  orderId: string;
  result: OrderResult;
};

/**
 * The other side of the meeting (designer, 2026-11-29, #198): a unit has just entered `space`. Every outbound bearer
 * that carries an order for it and is in that space (the one it left, while on an edge) drops the hop it is on, hands
 * its order over now and turns home. Several hand over in the order their orders were sent.
 */
export async function deliverToArrivedUnit(
  context: EventContext,
  unitId: string,
  space: SpaceId,
): Promise<UnitDelivery[]> {
  // SQL arrays count from 1, `from_index` from 0.
  const waiting = await context.client.query<CarriedOrder & { seat: number; slot: number; order_id: string }>(
    `SELECT b.seat, b.slot, b.order_id, o.unit_id, o.destination, o.seq
     FROM bearers b JOIN orders o ON o.id = b.order_id
     WHERE b.game_id = $1 AND b.state = 'outbound' AND o.unit_id = $2 AND b.route[b.from_index + 1] = $3
     ORDER BY o.seq FOR UPDATE OF b`,
    [context.gameId, unitId, space],
  );
  const delivered: UnitDelivery[] = [];
  for (const row of waiting.rows) {
    const { seat, slot, order_id: orderId } = row;
    await cancelBearerArrival(context.client, context.gameId, seat, slot);
    // Its old step is over, so nothing the hand-over changes may set it going again.
    await context.client.query(
      "UPDATE bearers SET paused_at = NULL WHERE game_id = $1 AND seat = $2 AND slot = $3",
      [context.gameId, seat, slot],
    );
    const result = await handOver(context, { seat, slot, orderId, here: space }, row);
    delivered.push({ seat, slot, orderId, result });
  }
  return delivered;
}

/** What turning a bearer round needs; an event handler's context has it all. */
export type BearerContext = Pick<EventContext, "client" | "config" | "map" | "gameId" | "now" | "schedule">;

/**
 * Drops every message and order the seat has on the way out (a frozen seat, #301): each outbound bearer leaves its hop
 * and turns home empty from the space it is in, so nothing it carried is ever delivered. A returning bearer is left
 * alone, as its errand has already taken effect. One inside a fight turns but stays until the fight is over.
 */
export async function dropOutboundBearers(context: BearerContext, seat: number): Promise<void> {
  const { client, gameId } = context;
  // SQL arrays count from 1, `from_index` from 0.
  const outbound = await client.query<{ slot: number; space: SpaceId }>(
    `SELECT slot, route[from_index + 1] AS space FROM bearers
     WHERE game_id = $1 AND seat = $2 AND state = 'outbound' ORDER BY slot FOR UPDATE`,
    [gameId, seat],
  );
  const hold = context.map.holdForSeat(seat);
  for (const { slot, space } of outbound.rows) {
    await cancelBearerArrival(client, gameId, seat, slot);
    if (space === hold) {
      await restAtHold(context, seat, slot);
    } else {
      const hop = { seat, slot, state: "returning", messageId: null, orderId: null } as const;
      const homeward = { ...hop, from: space, target: hold, now: context.now };
      await startHop(client, gameId, context.config, context.map, homeward, context.schedule);
    }
  }
}

export interface DestroyBearerInput {
  gameId: string;
  seat: number;
  slot: number;
}

/**
 * Destroys a bearer as a raider would (`loseBearer`): whatever it carried is lost (a message stays undelivered, an
 * order never reaches its unit) and it comes back at its hold later. Server-side only: no route calls it.
 */
export async function destroyBearer(deps: WorldDeps, input: DestroyBearerInput): Promise<void> {
  const done = await runCommand<true>(deps, input.gameId, async ({ client, game, map, now }) => {
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const found = await client.query(
      "SELECT 1 FROM bearers WHERE game_id = $1 AND seat = $2 AND slot = $3 AND state <> 'lost'",
      [game.id, input.seat, input.slot],
    );
    if (found.rows.length === 0) {
      throw new AppError(404, "bearer_not_found", "That bearer is not in this game.");
    }
    const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
      scheduleEvent(client, game.id, kind, dueAt, payload);
    await loseBearer(client, { gameId: game.id, config: game.config, map, now, schedule }, input.seat, input.slot);
    return { value: true, changed: true };
  });
  if (done === null) {
    throw gameNotFound();
  }
}

/** QA only (architecture 10.2): the event a sandbox QA call queues to deliver a bearer's message right now. */
export const QA_DELIVER_NOW = "qa_deliver_now";

/**
 * Jumps an outbound bearer to the end of its route: its pending arrival is cancelled, the message is delivered at
 * this event's time and the bearer starts home. Only the QA API queues this event.
 */
async function onQaDeliverNow(context: EventContext): Promise<Json> {
  const { seat, slot } = context.event.payload as { seat: number; slot: number };
  const found = await lockBearer(context, seat, slot);
  if (found === null) {
    throw new AppError(404, "bearer_not_found", "That bearer is not in this game.");
  }
  const { bearer } = found;
  if (bearer.state !== "outbound" || bearer.route === null || bearer.message_id === null) {
    throw new AppError(409, "nothing_to_deliver", "That bearer is not carrying a message out.");
  }
  const cancelled = await cancelBearerArrival(context.client, context.gameId, seat, slot);
  const last = bearer.route.length - 1;
  const outcome = await arriveAt(context, found, last);
  // Record what was skipped: the pending arrival that was cancelled and the spaces the bearer never passed.
  return {
    ...outcome,
    cancelledArrivalDueAt: cancelled,
    skippedSpaces: bearer.route.slice(bearer.to_index ?? last, last),
  };
}

/** The event handlers bearers need; the server merges them into the table it gives the world. */
export const bearerHandlers: EventHandlers = {
  [BEARER_ARRIVE]: onArrive,
  [QA_DELIVER_NOW]: onQaDeliverNow,
};

/**
 * The messages a seat may see, oldest first: what it sent, and what was sent to it once delivered. A message it sent
 * has a null `deliveredAt` until it has learned of the delivery (design OQ-24, #123: seen, or the bearer is home). Until
 * then it says `bearerKilled` when the bearer was destroyed with it (#444), delivered or not. This is the one query that
 * reads message bodies for a seat; both delivery filters live in it so no caller can skip them.
 * It trusts the seat it is given and does not settle: any route exposing it must first check that the logged-in account
 * holds that seat, as `GET /games/:id/view` does (`seatHeldBy`).
 */
export async function queryVisibleMessages(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  seat: number,
): Promise<MessageView[]> {
  const rows = await db.query<{
    id: string;
    sender_seat: number;
    recipient_seat: number;
    body: string;
    sent_at: string;
    delivered_at: string | null;
    bearer_killed: boolean;
    place: SpaceId | null;
  }>(
    `SELECT id, sender_seat, recipient_seat, body, sent_at, bearer_killed, place,
       CASE WHEN recipient_seat = $2 OR sender_saw_delivery OR bearer_returned_at IS NOT NULL
         THEN delivered_at END AS delivered_at
     FROM messages
     WHERE game_id = $1 AND (sender_seat = $2 OR (recipient_seat = $2 AND delivered_at IS NOT NULL))
     ORDER BY sent_at, id`,
    [gameId, seat],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    fromSeat: row.sender_seat,
    toSeat: row.recipient_seat,
    body: row.body,
    ...(row.place === null ? {} : { place: row.place }),
    sentAt: Number(row.sent_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    // Never the recipient's, and not once the sender has learned of the delivery.
    ...(row.bearer_killed && row.sender_seat === seat && row.delivered_at === null
      ? { bearerKilled: true as const }
      : {}),
  }));
}
