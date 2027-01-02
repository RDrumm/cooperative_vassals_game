/**
 * Sending what waits for a free bearer, and the owner's two changes of the list (#496, design MH-02). Items leave in the
 * order of the list, each with the next free bearer, and count as sent at that moment. Until then the owner can remove
 * one or move it. The rows are in `send-queue-store.ts`.
 */
import { AppError } from "../errors.ts";
import { departMessage, freeBearer } from "./bearers.ts";
import { queueCommand } from "./builders.ts";
import type { QueueActor } from "./builders.ts";
import { departOrder } from "./orders.ts";
import { SEND_QUEUED, deleteQueuedSend, loadQueuedSends } from "./send-queue-store.ts";
import type { QueuedSend } from "./send-queue-store.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { ownUnitSpace } from "./units.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sends the seat's waiting items, first first, while it has a free bearer. */
async function onSendQueued(context: EventContext): Promise<{ seat: number; sent: string[] }> {
  const { client, gameId, config, map, now, schedule } = context;
  const { seat } = context.event.payload as { seat: number };
  const moment = { gameId, config, map, now, schedule };
  const sent: string[] = [];
  for (const item of await loadQueuedSends(client, gameId, seat)) {
    const slot = await freeBearer(client, gameId, seat);
    if (slot === null) {
      break;
    }
    await deleteQueuedSend(client, gameId, seat, item.id);
    const { id, idempotencyKey: key } = item;
    if (item.kind === "message") {
      const letter = { id, key, fromSeat: seat, toSeat: item.toSeat, body: item.body, place: item.place };
      if ((await departMessage(client, moment, slot, letter)) !== null) {
        sent.push(id);
      }
      continue;
    }
    // An order for a unit that is gone is dropped when the unit goes; this keeps one that was missed from leaving.
    const target = await ownUnitSpace(client, gameId, seat, item.unitId);
    if (target !== null) {
      // A unit in the hold gets it at once and the bearer stays, so the next item takes the same one.
      await departOrder(client, moment, slot, { id, key, seat, unitId: item.unitId, destination: item.destination, target });
      sent.push(id);
    }
  }
  return { seat, sent };
}

export const sendQueueHandlers: EventHandlers = { [SEND_QUEUED]: onSendQueued };

/** The actor's waiting items, and the named one of them: another seat's, or one that has left, is not there. */
function find(items: readonly QueuedSend[], id: string): QueuedSend {
  const found = UUID.test(id) ? items.find((item) => item.id === id.toLowerCase()) : undefined;
  if (found === undefined) {
    throw new AppError(404, "queued_not_found", "That is not waiting to be sent.");
  }
  return found;
}

export interface QueuedSendInput extends QueueActor {
  itemId: string;
}

/** Takes a waiting order or message off the list, for good. */
export function removeQueuedSend(deps: Parameters<typeof queueCommand>[0], input: QueuedSendInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client, game }) => {
    const item = find(await loadQueuedSends(client, game.id, input.seat), input.itemId);
    await deleteQueuedSend(client, game.id, input.seat, item.id);
    return { value: undefined, changed: true };
  });
}

export interface MoveQueuedSendInput extends QueuedSendInput {
  /** The waiting item to put it in front of, or null for the end. */
  before: string | null;
}

/** Puts a waiting item in front of another. Items are named, not numbered, so one leaving meanwhile shifts nothing. */
export function moveQueuedSend(deps: Parameters<typeof queueCommand>[0], input: MoveQueuedSendInput): Promise<void> {
  return queueCommand<undefined>(deps, input, async ({ client, game }) => {
    const items = await loadQueuedSends(client, game.id, input.seat);
    const item = find(items, input.itemId);
    const before = input.before === null ? null : find(items, input.before);
    const was = items.map((one) => one.id);
    const order = was.filter((id) => id !== item.id);
    order.splice(before === null ? order.length : order.indexOf(before.id), 0, item.id);
    // In front of itself is where it is: `indexOf` does not find it in the others.
    if (before?.id === item.id || order.every((id, index) => id === was[index])) {
      return { value: undefined, changed: false };
    }
    await client.query(
      `UPDATE queued_sends q SET position = o.position - 1
       FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, position)
       WHERE q.game_id = $1 AND q.seat = $2 AND q.id = o.id`,
      [game.id, input.seat, order],
    );
    return { value: undefined, changed: true };
  });
}
