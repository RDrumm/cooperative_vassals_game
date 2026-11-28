/**
 * Message bearers (architecture C1, design MH-02): a seat has a fixed number of bearers. Sending a message launches
 * one along the shortest path to the recipient's hold, one hop at a time; each arrival is an event that starts the
 * next hop. At the recipient's hold the message is delivered and the bearer walks the same route home.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { edgeBetween, holdForSeat, shortestPath } from "./map.ts";
import type { SpaceId } from "./map.ts";
import type { Json } from "./game.ts";
import { runCommand, settle } from "./settle.ts";
import type { EventContext, EventHandlers, WorldDeps } from "./settle.ts";

export const BEARER_ARRIVE = "bearer_arrive";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendMessageInput {
  gameId: string;
  fromSeat: number;
  toSeat: number;
  body: string;
  /** A client-generated UUID; repeating it returns the first result and creates nothing. */
  idempotencyKey: string;
}

export interface SentMessage {
  messageId: string;
  sentAt: number;
}

/** A message as one seat sees it. */
export interface MessageView {
  id: string;
  fromSeat: number;
  toSeat: number;
  body: string;
  sentAt: number;
  deliveredAt: number | null;
}

type Direction = "outbound" | "returning";

interface Hop {
  seat: number;
  slot: number;
  state: Direction;
  messageId: string | null;
  route: readonly SpaceId[];
  fromIndex: number;
  toIndex: number;
  now: number;
}

/** Where a started hop's arrival event gets queued: the settle's own `schedule`, or a plain insert for a command. */
type Scheduler = (kind: string, dueAt: number, payload: { seat: number; slot: number }) => Promise<void>;

/** Starts a hop now: stores it on the bearer and queues its arrival, with the travel time fixed at this moment. */
async function startHop(
  client: pg.PoolClient,
  gameId: string,
  secondsPerLength: number,
  hop: Hop,
  schedule: Scheduler,
): Promise<void> {
  const from = hop.route[hop.fromIndex];
  const to = hop.route[hop.toIndex];
  const edge = from === undefined || to === undefined ? undefined : edgeBetween(from, to);
  if (edge === undefined) {
    throw new Error(`Bearer route ${hop.route.join(">")} has no edge at ${String(hop.fromIndex)}>${String(hop.toIndex)}`);
  }
  const arrivesAt = hop.now + edge.length * secondsPerLength * 1000;
  await client.query(
    `UPDATE bearers SET state = $4, message_id = $5, route = $6, from_index = $7, to_index = $8,
       departed_at = $9, arrives_at = $10
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [gameId, hop.seat, hop.slot, hop.state, hop.messageId, hop.route, hop.fromIndex, hop.toIndex, hop.now, arrivesAt],
  );
  await schedule(BEARER_ARRIVE, arrivesAt, { seat: hop.seat, slot: hop.slot });
}

interface MessageDbRow {
  id: string;
  sent_at: string;
}

/** Sends a message: validates, takes a free bearer from the sender's hold and launches it. */
export async function sendMessage(deps: WorldDeps, input: SendMessageInput): Promise<SentMessage> {
  const sent = await runCommand<SentMessage>(deps, input.gameId, async ({ client, game, now }) => {
    if (typeof input.idempotencyKey !== "string" || !UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    const validSeat = (seat: number): boolean => Number.isSafeInteger(seat) && seat >= 0 && seat < 32_767;
    if (!validSeat(input.fromSeat) || !validSeat(input.toSeat)) {
      throw new AppError(404, "seat_not_found", "That seat is not in this game.");
    }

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

    const bearer = await client.query<{ slot: number }>(
      `SELECT slot FROM bearers WHERE game_id = $1 AND seat = $2 AND state = 'at_hold'
       ORDER BY slot LIMIT 1 FOR UPDATE`,
      [game.id, input.fromSeat],
    );
    const free = bearer.rows[0];
    if (free === undefined) {
      throw new AppError(409, "no_bearer_available", "Every bearer is away from the hold.");
    }

    const route = shortestPath(holdForSeat(input.fromSeat), holdForSeat(input.toSeat));
    if (route === null || route.length < 2) {
      throw new AppError(409, "no_route", "There is no route to that hold.");
    }
    const created = await client.query<{ id: string }>(
      `INSERT INTO messages (game_id, sender_seat, recipient_seat, body, sent_at, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [game.id, input.fromSeat, input.toSeat, input.body, now, key],
    );
    const messageId = (created.rows[0] as { id: string }).id;
    await startHop(
      client,
      game.id,
      game.config.bearer_seconds_per_length,
      { seat: input.fromSeat, slot: free.slot, state: "outbound", messageId, route, fromIndex: 0, toIndex: 1, now },
      async (kind, dueAt, payload) => {
        await client.query("INSERT INTO events (game_id, due_at, kind, payload) VALUES ($1, $2, $3, $4)", [
          game.id,
          dueAt,
          kind,
          JSON.stringify(payload),
        ]);
      },
    );
    return { value: { messageId, sentAt: now }, changed: true };
  });
  if (sent === null) {
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  return sent;
}

interface BearerDbRow {
  state: "at_hold" | Direction;
  message_id: string | null;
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
    `SELECT state, message_id, route, to_index FROM bearers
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
  const space = route[at] as string;
  const hop = (state: Direction, toIndex: number): Promise<void> =>
    startHop(
      context.client,
      context.gameId,
      context.config.bearer_seconds_per_length,
      { seat, slot, state, messageId: bearer.message_id, route, fromIndex: at, toIndex, now: context.now },
      context.schedule,
    );

  if (bearer.state === "outbound") {
    if (at < route.length - 1) {
      await hop("outbound", at + 1);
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
    await hop("returning", at - 1);
    return { seat, slot, at: space, result: "delivered" };
  }

  if (at > 0) {
    await hop("returning", at - 1);
    return { seat, slot, at: space, result: "homeward" };
  }
  await context.client.query(
    `UPDATE bearers SET state = 'at_hold', message_id = NULL, route = NULL, from_index = NULL, to_index = NULL,
       departed_at = NULL, arrives_at = NULL
     WHERE game_id = $1 AND seat = $2 AND slot = $3`,
    [context.gameId, seat, slot],
  );
  return { seat, slot, at: space, result: "home" };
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
  const cancelled = await context.client.query<{ due_at: string }>(
    `DELETE FROM events WHERE game_id = $1 AND kind = $2 AND (payload->>'seat')::int = $3 AND (payload->>'slot')::int = $4
     RETURNING due_at`,
    [context.gameId, BEARER_ARRIVE, seat, slot],
  );
  const last = bearer.route.length - 1;
  const outcome = await arriveAt(context, found, last);
  // Record what was skipped: the pending arrival that was cancelled and the spaces the bearer never passed.
  return {
    ...outcome,
    cancelledArrivalDueAt: cancelled.rows.map((row) => Number(row.due_at)),
    skippedSpaces: bearer.route.slice(bearer.to_index ?? last, last),
  };
}

/** The event handlers bearers need; the server merges them into the table it gives the world. */
export const bearerHandlers: EventHandlers = {
  [BEARER_ARRIVE]: onArrive,
  [QA_DELIVER_NOW]: onQaDeliverNow,
};

/**
 * The messages a seat may see, oldest first: everything it sent, and what was sent to it only once delivered.
 * Bodies are read through `queryVisibleMessages`, which this calls and the view calls directly; the delivery filter
 * lives in its query so no caller can skip it.
 * It trusts the seat it is given: any route exposing it must first check that the logged-in account holds that seat,
 * as `GET /games/:id/view` does (`seatHeldBy`).
 */
export async function listMessages(deps: WorldDeps, gameId: string, seat: number): Promise<MessageView[]> {
  const result = await settle(deps, gameId);
  if (!result.found) {
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  const seats = Number.isSafeInteger(seat) && seat >= 0 && seat < 32_767
    ? await deps.pool.query("SELECT 1 FROM seats WHERE game_id = $1 AND index = $2", [gameId, seat])
    : null;
  if (seats === null || seats.rowCount === 0) {
    throw new AppError(404, "seat_not_found", "That seat is not in this game.");
  }
  return queryVisibleMessages(deps.pool, gameId, seat);
}

/** The one query that reads message bodies for a seat: what it sent, and what was sent to it once delivered. */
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
  }>(
    `SELECT id, sender_seat, recipient_seat, body, sent_at, delivered_at FROM messages
     WHERE game_id = $1 AND (sender_seat = $2 OR (recipient_seat = $2 AND delivered_at IS NOT NULL))
     ORDER BY sent_at, id`,
    [gameId, seat],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    fromSeat: row.sender_seat,
    toSeat: row.recipient_seat,
    body: row.body,
    sentAt: Number(row.sent_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
  }));
}
