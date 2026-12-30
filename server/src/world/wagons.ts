/**
 * Wagons (#503, design MH-22): each carries a cargo from one place to another by itself, one hop at a time, by the
 * fastest way under the current terrain and roads, chosen again when each hop starts. It takes no orders. A raider
 * destroys it and a fight stops it as they do bearers and Builders (`noncombatants.ts`). At a hold its cargo joins the
 * supply, where what goes over a cap is lost; at a town it goes into the town's refining lines and pool (`town-store.ts`).
 * Towns send them (`towns.ts`), and so does a QA command.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { addGoods, setGoods, supplyCap, takeCargo } from "./goods.ts";
import type { GoodAmount } from "./goods.ts";
import type { SpaceId } from "./game-map.ts";
import { nextHop, wagonPace } from "./movement.ts";
import { WAGON_ARRIVE, isDeadly, loseWagon, syncNonCombatants } from "./noncombatants.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { receiveAtTown } from "./town-store.ts";
import { loadRoadConditions } from "./units.ts";
import type { Moment } from "./units.ts";

export interface NewWagon {
  id: string;
  seat: number;
  from: SpaceId;
  to: SpaceId;
  cargo: readonly GoodAmount[];
}

interface Departure {
  id: string;
  from: SpaceId;
  destination: SpaceId;
}

/** The hop a Wagon takes now from `from`, with its arrival time. There is always one: its places are joined. */
async function hopFrom(
  client: pg.PoolClient,
  { gameId, config, map, now }: Moment,
  { id, from, destination }: Departure,
): Promise<{ to: SpaceId; arrivesAt: number }> {
  const changed = await loadRoadConditions(client, gameId, map, config);
  const hop = nextHop(wagonPace(config), map, changed, from, destination);
  if (hop === null) {
    throw new Error(`No hop for Wagon ${id} from ${from} to ${destination} (game ${gameId})`);
  }
  return { to: hop.to, arrivesAt: now + hop.durationMs };
}

/** Refuses a space that is neither the seat's hold nor one of its own towns. */
function requireOwnPlace({ map }: Moment, seat: number, space: SpaceId): void {
  const own = map.holdForSeat(seat) === space || map.places.towns.some((town) => town.seat === seat && town.space === space);
  if (!own) {
    throw new AppError(400, "not_your_place", "A Wagon goes from and to the seat's own hold and towns only.");
  }
}

/**
 * Creates a Wagon and sets it off at once, whatever stands in its space: with a raider there and no Soldier it is
 * destroyed in the same instant. The caller has checked that the seat is in the game.
 */
export async function sendWagon(client: pg.PoolClient, moment: Moment, wagon: NewWagon): Promise<void> {
  const { id, seat, from, to, cargo } = wagon;
  requireOwnPlace(moment, seat, from);
  requireOwnPlace(moment, seat, to);
  if (from === to) {
    throw new AppError(400, "bad_request", "A Wagon goes from one place to another.");
  }
  if (!moment.map.reachable(from, to)) {
    throw new AppError(400, "unreachable_space", "There is no way from the one place to the other.");
  }
  const hop = await hopFrom(client, moment, { id, from, destination: to });
  await client.query(
    `INSERT INTO wagons (id, game_id, seat, space, destination, next_space, departed_at, arrives_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, moment.gameId, seat, from, to, hop.to, moment.now, hop.arrivesAt],
  );
  for (const { good, amount } of cargo) {
    await setGoods(client, moment.gameId, { kind: "wagon", id }, good, amount);
  }
  await moment.schedule(WAGON_ARRIVE, hop.arrivesAt, { wagonId: id });
  // Destroys it or stops it for a fight, where that is so.
  await syncNonCombatants(client, moment);
}

/** Empties a Wagon into its destination and removes it. */
async function deliver(
  client: pg.PoolClient,
  moment: Moment,
  wagon: { id: string; seat: number; space: SpaceId },
): Promise<void> {
  const { gameId, config, map } = moment;
  const atHold = map.holdForSeat(wagon.seat) === wagon.space;
  const cargo = await takeCargo(client, gameId, wagon.id);
  // Gone before a town takes the goods, so nothing counts them as still on the way.
  await client.query("DELETE FROM wagons WHERE game_id = $1 AND id = $2", [gameId, wagon.id]);
  if (!atHold) {
    await receiveAtTown(client, moment, wagon.space, cargo);
    return;
  }
  for (const { good, amount } of cargo) {
    await addGoods(client, gameId, { kind: "hold", id: wagon.space }, good, amount, supplyCap(config, good));
  }
}

/** A Wagon enters the next space: it is destroyed, delivers or starts its next hop. */
async function onWagonArrive(context: EventContext): Promise<{ result: "gone" | "destroyed" | "delivered" | "moved" }> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  const { wagonId } = context.event.payload as { wagonId: string };
  const found = await client.query<{ id: string; seat: number; space: SpaceId; destination: SpaceId }>(
    `UPDATE wagons SET space = next_space WHERE game_id = $1 AND id = $2
     RETURNING id, seat, space, destination`,
    [gameId, wagonId],
  );
  const wagon = found.rows[0];
  if (wagon === undefined) {
    return { result: "gone" };
  }
  if (await isDeadly(client, gameId, wagon.space)) {
    await loseWagon(client, moment, wagon);
    return { result: "destroyed" };
  }
  if (wagon.space === wagon.destination) {
    await deliver(client, moment, wagon);
    return { result: "delivered" };
  }
  const hop = await hopFrom(client, moment, { id: wagon.id, from: wagon.space, destination: wagon.destination });
  await client.query(
    "UPDATE wagons SET next_space = $3, departed_at = $4, arrives_at = $5 WHERE game_id = $1 AND id = $2",
    [gameId, wagon.id, hop.to, now, hop.arrivesAt],
  );
  await schedule(WAGON_ARRIVE, hop.arrivesAt, { wagonId: wagon.id });
  await syncNonCombatants(client, moment);
  return { result: "moved" };
}

export const wagonHandlers: EventHandlers = {
  [WAGON_ARRIVE]: onWagonArrive,
};
