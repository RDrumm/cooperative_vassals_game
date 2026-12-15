/**
 * What a sender learns by sight of their message's delivery (design OQ-24, #123). A delivered message's bearer walks
 * home from the recipient's hold; the sender learns of the delivery as soon as the space that bearer is in is in their
 * vision, the delivery instant included. It is decided as the world stands when something moves, in event order, and
 * stored, so it stays learned. The other way to learn is the bearer getting home (`bearers.ts`).
 */
import type pg from "pg";
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";
import { visionOf } from "./vision.ts";

/**
 * Marks every message whose returning bearer its sender can see now. Anything that moves a message bearer onto a hop
 * home, or can widen a seat's vision, must call this inside its transaction, with the game lock held.
 */
export async function noteSeenDeliveries(
  client: pg.PoolClient,
  gameId: string,
  config: Ruleset,
  map: WorldMap,
): Promise<void> {
  // A returning bearer is in the space it left until it arrives (MH-22). SQL arrays count from 1, `from_index` from 0.
  const unseen = await client.query<{ seat: number; message_id: string; space: SpaceId }>(
    `SELECT b.seat, b.message_id, b.route[b.from_index + 1] AS space
     FROM bearers b JOIN messages m ON m.id = b.message_id
     WHERE b.game_id = $1 AND b.state = 'returning' AND NOT m.sender_saw_delivery`,
    [gameId],
  );
  if (unseen.rows.length === 0) {
    return;
  }
  const units = await client.query<{ seat: number; space: SpaceId }>(
    "SELECT seat, space FROM units WHERE game_id = $1",
    [gameId],
  );
  const seen = unseen.rows
    .filter((bearer) => visionOf({ config, map, units: units.rows }, bearer.seat).has(bearer.space))
    .map((bearer) => bearer.message_id);
  if (seen.length > 0) {
    await client.query("UPDATE messages SET sender_saw_delivery = true WHERE id = ANY($1::uuid[])", [seen]);
  }
}
