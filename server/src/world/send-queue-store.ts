/**
 * The stored side of the orders and messages that wait for a free bearer (#496, design MH-02): the rows, and the event
 * that sends them. It imports nothing of the world, so everything that frees a bearer, removes a unit or freezes a seat
 * can call it. The commands and the event's handler are in `send-queue.ts`.
 *
 * A row is read for its own seat only. Nothing of it is in `orders` or `messages` until its bearer leaves.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import type { SpaceId } from "./game-map.ts";

/** Sends what a seat has waiting, as far as it has free bearers. */
export const SEND_QUEUED = "send_queued";

export type QueuedKind = "order" | "message";

/** What waits, as the command that queued it gave it. */
export type QueuedContent =
  | { kind: "order"; unitId: string; destination: SpaceId }
  | { kind: "message"; toSeat: number; body: string; place?: SpaceId };

/** One waiting item. Its id becomes the order's or message's id when it leaves. */
export type QueuedSend = { id: string; seat: number; idempotencyKey: string } & QueuedContent;

interface QueuedRow {
  id: string;
  seat: number;
  kind: QueuedKind;
  unit_id: string | null;
  destination: SpaceId | null;
  recipient_seat: number | null;
  body: string | null;
  place: SpaceId | null;
  idempotency_key: string;
}

function queuedOf(row: QueuedRow): QueuedSend {
  const common = { id: row.id, seat: row.seat, idempotencyKey: row.idempotency_key };
  if (row.kind === "order") {
    return { ...common, kind: "order", unitId: row.unit_id as string, destination: row.destination as SpaceId };
  }
  const place = row.place === null ? {} : { place: row.place };
  return { ...common, kind: "message", toSeat: row.recipient_seat as number, body: row.body as string, ...place };
}

/** What the seat has waiting, in the order it leaves. */
export async function loadQueuedSends(db: pg.Pool | pg.PoolClient, gameId: string, seat: number): Promise<QueuedSend[]> {
  const rows = await db.query<QueuedRow>(
    `SELECT id, seat, kind, unit_id, destination, recipient_seat, body, place, idempotency_key FROM queued_sends
     WHERE game_id = $1 AND seat = $2 ORDER BY position`,
    [gameId, seat],
  );
  return rows.rows.map(queuedOf);
}

async function queuedCount(client: pg.PoolClient, gameId: string, seat: number): Promise<number> {
  const result = await client.query<{ n: number }>(
    "SELECT count(*)::integer AS n FROM queued_sends WHERE game_id = $1 AND seat = $2",
    [gameId, seat],
  );
  return (result.rows[0] as { n: number }).n;
}

/** Whether anything waits: a new send then joins the end of the queue and does not pass it. */
export async function hasQueuedSends(client: pg.PoolClient, gameId: string, seat: number): Promise<boolean> {
  return (await queuedCount(client, gameId, seat)) > 0;
}

/** The item an earlier queued send with this key made, whether it still waits or not. */
export async function earlierQueuedSend(
  client: pg.PoolClient,
  gameId: string,
  seat: number,
  kind: QueuedKind,
  key: string,
): Promise<string | undefined> {
  const result = await client.query<{ item_id: string }>(
    "SELECT item_id FROM queued_send_keys WHERE game_id = $1 AND seat = $2 AND kind = $3 AND idempotency_key = $4",
    [gameId, seat, kind, key],
  );
  return result.rows[0]?.item_id;
}

/** Adds a checked send to the end of the seat's queue and returns its id; a full queue is a 409. */
export async function queueSend(
  client: pg.PoolClient,
  gameId: string,
  limit: number,
  send: { seat: number; idempotencyKey: string } & QueuedContent,
): Promise<string> {
  if ((await queuedCount(client, gameId, send.seat)) >= limit) {
    throw new AppError(409, "send_queue_full", "No bearer is free and your waiting list is full.");
  }
  const order = send.kind === "order" ? send : null;
  const message = send.kind === "message" ? send : null;
  const created = await client.query<{ id: string }>(
    `INSERT INTO queued_sends (game_id, seat, position, kind, unit_id, destination, recipient_seat, body, place,
       idempotency_key)
     SELECT $1, $2, COALESCE(max(position) + 1, 0), $3, $4, $5, $6, $7, $8, $9 FROM queued_sends
       WHERE game_id = $1 AND seat = $2
     RETURNING id`,
    [
      gameId, send.seat, send.kind, order?.unitId ?? null, order?.destination ?? null, message?.toSeat ?? null,
      message?.body ?? null, message?.place ?? null, send.idempotencyKey,
    ],
  );
  const id = (created.rows[0] as { id: string }).id;
  await client.query(
    "INSERT INTO queued_send_keys (game_id, seat, kind, idempotency_key, item_id) VALUES ($1, $2, $3, $4, $5)",
    [gameId, send.seat, send.kind, send.idempotencyKey, id],
  );
  return id;
}

export async function deleteQueuedSend(client: pg.PoolClient, gameId: string, seat: number, id: string): Promise<void> {
  await client.query("DELETE FROM queued_sends WHERE game_id = $1 AND seat = $2 AND id = $3", [gameId, seat, id]);
}

/** A frozen seat's waiting items never leave (#301). */
export async function dropQueuedSends(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  await client.query("DELETE FROM queued_sends WHERE game_id = $1 AND seat = $2", [gameId, seat]);
}

/** A unit that is gone takes the orders waiting for it, as an order that reaches a gone unit is dropped. */
export async function dropQueuedOrders(client: pg.PoolClient, gameId: string, unitId: string): Promise<void> {
  await client.query("DELETE FROM queued_sends WHERE game_id = $1 AND unit_id = $2", [gameId, unitId]);
}

/**
 * A bearer of the seat is back at its hold and free: whatever waits is sent by an event due now, so that no bearer
 * leaves in the middle of what freed it. Every write of a bearer's `at_hold` state calls this.
 */
export async function bearerFreed(
  client: pg.PoolClient,
  gameId: string,
  seat: number,
  now: number,
  schedule: (kind: string, dueAt: number, payload: { seat: number }) => Promise<void>,
): Promise<void> {
  if (await hasQueuedSends(client, gameId, seat)) {
    await schedule(SEND_QUEUED, now, { seat });
  }
}
