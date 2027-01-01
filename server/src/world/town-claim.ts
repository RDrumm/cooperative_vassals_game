/**
 * Claiming an outer town (#505, design MH-25): the reserved seat sends a supply Wagon with the materials from its hold,
 * and the town is its own when the Wagon arrives, under the same rules as a starting town. A lost Wagon claims nothing
 * and its materials are gone. One Wagon at a time is on its way to a town; sending it needs no bearer.
 *
 * Both calls take the seat from the account and check it under the game lock. What they tell is only about the seat's own
 * reserved towns, and whether a Wagon is on its way to one is told to that seat alone.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { AppError } from "../errors.ts";
import { addBuilder, queueCommand } from "./builders.ts";
import type { QueueActor } from "./builders.ts";
import { syncFights } from "./combat.ts";
import type { SpaceId } from "./game-map.ts";
import { inGoodsOrder } from "./goods.ts";
import type { GoodAmount } from "./goods.ts";
import { refreshIntel } from "./intel.ts";
import { fastestRoute, wagonPace } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";
import type { WorldDeps } from "./settle.ts";
import { noteSeenDeliveries } from "./sightings.ts";
import { createTown } from "./town-store.ts";
import { loadRoadConditions } from "./units.ts";
import type { Moment } from "./units.ts";
import { sendWagon } from "./wagons.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function claimCost(config: Pick<Ruleset, "claim_cost_wood" | "claim_cost_food">): GoodAmount[] {
  return inGoodsOrder([
    { good: "wood", amount: config.claim_cost_wood },
    { good: "food", amount: config.claim_cost_food },
  ]);
}

/**
 * Makes the town the seat's: its lines as a starting town has them, one more Builder (#530), and vision and full intel on
 * its space (#587), which can start a fight there and let a sender see a delivery.
 */
export async function claimTown(client: pg.PoolClient, moment: Moment, seat: number, space: SpaceId): Promise<void> {
  await createTown(client, moment.config, moment.gameId, seat, space);
  await addBuilder(client, moment.gameId, seat);
  await refreshIntel({ client, ...moment });
  await syncFights(client, moment);
  await noteSeenDeliveries(client, moment.gameId, moment.config, moment.map);
}

/**
 * Refuses a town that is not the seat's to claim: one answer for another seat's outer town, another's starting town and
 * a space without any, and another for a town the seat already owns.
 */
async function requireClaimable(client: pg.PoolClient, moment: Moment, seat: number, space: string): Promise<void> {
  const { gameId, map } = moment;
  // The map first: the path may hold text the database refuses to compare, such as a NUL.
  if (!map.places.towns.some((town) => town.space === space && town.reservedFor === seat)) {
    throw new AppError(400, "not_reserved_for_you", "That is not a town reserved for you.");
  }
  const owned = await client.query("SELECT 1 FROM towns WHERE game_id = $1 AND space = $2", [gameId, space]);
  if (owned.rows.length > 0) {
    throw new AppError(409, "already_claimed", "That town is already yours.");
  }
}

async function onItsWay(client: pg.PoolClient, gameId: string, space: SpaceId): Promise<boolean> {
  const found = await client.query("SELECT 1 FROM wagons WHERE game_id = $1 AND destination = $2 AND claim", [
    gameId,
    space,
  ]);
  return found.rows.length > 0;
}

/** Takes the claim's cost from the hold's supply, or refuses (409) and takes nothing. */
async function pay(client: pg.PoolClient, gameId: string, hold: SpaceId, cost: readonly GoodAmount[]): Promise<void> {
  for (const { good, amount } of cost) {
    const taken = await client.query(
      `UPDATE stores SET amount = amount - $4::integer
       WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3 AND amount >= $4::integer`,
      [gameId, hold, good, amount],
    );
    if (taken.rowCount === 0) {
      // The command's transaction rolls back what was already taken.
      throw new AppError(409, "cannot_afford", "Your supply does not hold enough goods for that.");
    }
  }
}

export interface ClaimPreview {
  space: string;
  cost: GoodAmount[];
  /** The spaces a Wagon would take from the hold to the town now, both ends included. */
  route: SpaceId[];
  /** A claim's Wagon is on its way there, so no other can be sent. */
  onItsWay: boolean;
}

/** What the reserved seat is shown for one of its unclaimed outer towns. Changes nothing. */
export function previewTownClaim(deps: WorldDeps, input: QueueActor & { space: string }): Promise<ClaimPreview> {
  return queueCommand(deps, input, async ({ client, map }, moment) => {
    const { gameId, seat, space } = input;
    await requireClaimable(client, moment, seat, space);
    const roads = await loadRoadConditions(client, gameId, map, moment.config);
    const found = fastestRoute(wagonPace(moment.config), map, roads, map.holdForSeat(seat), space);
    if (found === null) {
      throw new AppError(400, "unreachable_space", "There is no way from your hold to that space.");
    }
    return {
      value: {
        space,
        cost: claimCost(moment.config),
        route: [...found.path],
        onItsWay: await onItsWay(client, gameId, space),
      },
      changed: false,
    };
  });
}

/**
 * Sends the claim's Wagon. A repeat of the key answers as the first time did and sends and charges nothing, also after
 * that Wagon was lost.
 */
export function claimOuterTown(
  deps: WorldDeps,
  input: QueueActor & { space: string; idempotencyKey: string },
): Promise<{ space: string }> {
  return queueCommand(deps, input, async ({ client, map }, moment) => {
    const { gameId, seat, space } = input;
    if (!UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    const key = input.idempotencyKey.toLowerCase();
    const earlier = await client.query(
      "SELECT 1 FROM town_command_keys WHERE game_id = $1 AND seat = $2 AND idempotency_key = $3",
      [gameId, seat, key],
    );
    if (earlier.rows.length > 0) {
      return { value: { space }, changed: false };
    }
    await requireClaimable(client, moment, seat, space);
    if (await onItsWay(client, gameId, space)) {
      throw new AppError(409, "wagon_on_its_way", "A Wagon is already on its way to that town.");
    }
    const hold = map.holdForSeat(seat);
    const cost = claimCost(moment.config);
    await pay(client, gameId, hold, cost);
    await client.query("INSERT INTO town_command_keys (game_id, seat, idempotency_key) VALUES ($1, $2, $3)", [
      gameId,
      seat,
      key,
    ]);
    await sendWagon(client, moment, { id: randomUUID(), seat, from: hold, to: space, cargo: cost, claim: true });
    return { value: { space }, changed: true };
  });
}
