/**
 * Wagons (#503, design MH-22): each carries a cargo from one place to another by itself, one hop at a time, by the
 * fastest way under the current terrain and roads, chosen again when each hop starts. It takes no orders. A raider
 * destroys it and a fight stops it as they do bearers and Builders (`noncombatants.ts`). At a hold its cargo joins the
 * supply, where what goes over a cap is lost; at a town it goes into the town's refining lines and pool (`town-store.ts`);
 * at a build site it joins what has arrived (`buildings.ts`); a claim's cargo is used up and the town it reaches becomes
 * the seat's (#505, `town-claim.ts`). Towns, buildings, build sites and claims have them sent, and so does a QA command.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { receiveAtSite } from "./buildings.ts";
import { addGoods, setGoods, supplyCap, takeCargo } from "./goods.ts";
import type { GoodAmount } from "./goods.ts";
import type { SpaceId } from "./game-map.ts";
import { nextHop, wagonPace } from "./movement.ts";
import { WAGON_ARRIVE, isDeadly, loseWagon, syncNonCombatants } from "./noncombatants.ts";
import { syncRepairs } from "./repairs.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { claimTown } from "./town-claim.ts";
import { receiveAtTown } from "./town-store.ts";
import { loadRoadConditions } from "./units.ts";
import type { Moment } from "./units.ts";

export interface NewWagon {
  id: string;
  seat: number;
  from: SpaceId;
  to: SpaceId;
  cargo: readonly GoodAmount[];
  /** The seat's own site it brings materials to: `to` is where that site's Wagons stop. */
  siteId?: string;
  /** The seat's own site or building it leaves: `from` is where its Wagons stop. */
  fromSiteId?: string;
  /** It claims `to`, an unclaimed outer town reserved for the seat (#505). */
  claim?: boolean;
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

/**
 * Refuses a space that is neither the seat's hold nor one of the towns it owns, nor, when a site or building is named,
 * where the Wagons of that one stop and it is the seat's.
 */
async function requireOwnPlace(
  client: pg.PoolClient,
  { gameId, map }: Moment,
  seat: number,
  space: SpaceId,
  siteId: string | undefined,
): Promise<void> {
  if (siteId !== undefined) {
    const site = await client.query(
      "SELECT 1 FROM buildings WHERE game_id = $1 AND id = $2 AND seat = $3 AND access = $4",
      [gameId, siteId, seat, space],
    );
    if (site.rows.length > 0) {
      return;
    }
  } else if (map.holdForSeat(seat) === space || (map.has(space) && (await ownsTown(client, gameId, seat, space)))) {
    return;
  }
  throw notYourPlace();
}

const notYourPlace = (): AppError =>
  new AppError(400, "not_your_place", "A Wagon goes from and to the seat's own places only.");

async function ownsTown(client: pg.PoolClient, gameId: string, seat: number, space: SpaceId): Promise<boolean> {
  const found = await client.query("SELECT 1 FROM towns WHERE game_id = $1 AND space = $2 AND seat = $3", [
    gameId,
    space,
    seat,
  ]);
  return found.rows.length > 0;
}

/**
 * Creates a Wagon and sets it off at once, whatever stands in its space: with a raider there and no Soldier it is
 * destroyed in the same instant. The caller has checked that the seat is in the game.
 */
export async function sendWagon(client: pg.PoolClient, moment: Moment, wagon: NewWagon): Promise<void> {
  const { id, seat, from, to, cargo } = wagon;
  await requireOwnPlace(client, moment, seat, from, wagon.fromSiteId);
  // A claim goes to the one kind of place that is not yet the seat's own.
  if (wagon.claim !== true) {
    await requireOwnPlace(client, moment, seat, to, wagon.siteId);
  } else if (!moment.map.isOuterTownOf(to, seat)) {
    throw notYourPlace();
  }
  if (from === to) {
    throw new AppError(400, "bad_request", "A Wagon goes from one place to another.");
  }
  if (!moment.map.reachable(from, to)) {
    throw new AppError(400, "unreachable_space", "There is no way from the one place to the other.");
  }
  const hop = await hopFrom(client, moment, { id, from, destination: to });
  await client.query(
    `INSERT INTO wagons (id, game_id, seat, space, destination, next_space, departed_at, arrives_at, site_id, claim)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, moment.gameId, seat, from, to, hop.to, moment.now, hop.arrivesAt, wagon.siteId ?? null, wagon.claim === true],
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
  wagon: { id: string; seat: number; space: SpaceId; siteId: string | null; claim: boolean },
): Promise<void> {
  const { gameId, config, map } = moment;
  const atHold = map.holdForSeat(wagon.seat) === wagon.space;
  const cargo = await takeCargo(client, gameId, wagon.id);
  // Gone before a town takes the goods, so nothing counts them as still on the way.
  await client.query("DELETE FROM wagons WHERE game_id = $1 AND id = $2", [gameId, wagon.id]);
  // The materials are used up by the claim and never enter the town's store (designer, 2026-12-27).
  if (wagon.claim) {
    await claimTown(client, moment, wagon.seat, wagon.space);
    await syncRepairs(client, moment);
    return;
  }
  // Before the places: a site's Wagons can stop in a town.
  if (wagon.siteId !== null) {
    await receiveAtSite(client, gameId, wagon.siteId, cargo);
    await syncRepairs(client, moment);
    return;
  }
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
  const found = await client.query<{
    id: string;
    seat: number;
    space: SpaceId;
    destination: SpaceId;
    siteId: string | null;
    claim: boolean;
  }>(
    `UPDATE wagons SET space = next_space WHERE game_id = $1 AND id = $2
     RETURNING id, seat, space, destination, site_id AS "siteId", claim`,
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

/**
 * Turns a Wagon bound for a site back to its hold from where it is, with its cargo: the one case where a Wagon changes
 * its destination. A step already going that way keeps its timing; in the hold it delivers at once. Nothing turned
 * home claims anything (#505).
 */
export async function turnHome(client: pg.PoolClient, moment: Moment, wagonId: string): Promise<void> {
  const { gameId, map, now, schedule } = moment;
  const found = await client.query<{ seat: number; space: SpaceId; next_space: SpaceId }>(
    "UPDATE wagons SET site_id = NULL, claim = false WHERE game_id = $1 AND id = $2 RETURNING seat, space, next_space",
    [gameId, wagonId],
  );
  const wagon = found.rows[0];
  if (wagon === undefined) {
    return;
  }
  const hold = map.holdForSeat(wagon.seat);
  const cancel = (): Promise<unknown> =>
    client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'wagonId' = $3", [
      gameId,
      WAGON_ARRIVE,
      wagonId,
    ]);
  await client.query("UPDATE wagons SET destination = $3 WHERE game_id = $1 AND id = $2", [gameId, wagonId, hold]);
  if (wagon.space === hold) {
    await cancel();
    await deliver(client, moment, { id: wagonId, seat: wagon.seat, space: hold, siteId: null, claim: false });
    return;
  }
  const hop = await hopFrom(client, moment, { id: wagonId, from: wagon.space, destination: hold });
  if (hop.to === wagon.next_space) {
    return;
  }
  await cancel();
  await client.query(
    `UPDATE wagons SET next_space = $3, departed_at = $4, arrives_at = $5, paused_at = NULL, waiting_outside = false
     WHERE game_id = $1 AND id = $2`,
    [gameId, wagonId, hop.to, now, hop.arrivesAt],
  );
  await schedule(WAGON_ARRIVE, hop.arrivesAt, { wagonId });
  // Stops it for a fight on its new step.
  await syncNonCombatants(client, moment);
}

export const wagonHandlers: EventHandlers = {
  [WAGON_ARRIVE]: onWagonArrive,
};
