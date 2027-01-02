/**
 * Units (design MH-02, MH-10; architecture A2): Soldiers and Scouts, each owned by a seat. A unit is in
 * exactly one space. Given a destination it moves one hop at a time along the fastest path; the next hop and its
 * travel time are fixed when the hop starts, and each arrival is an event that starts the following one.
 *
 * A player's orders arrive by bearer (`orders.ts`, `bearers.ts`) and end in `receiveOrder`, which checks that the
 * sender's seat owns the unit. The exported commands (`spawnUnit`, `setUnitDestination`, `setRoadCondition`) are
 * server-side only: no route calls them. `createUnit` and `removeUnit` are reached by the QA events (`qa.ts`) of
 * sandbox games. None of these check who is asking, so a caller that acts for a player must first check that the
 * player's seat owns the unit.
 *
 * A Soldier in a fight (`combat.ts`, #416) does not move: it keeps its step's progress until the fight is over, unless
 * it is given a destination meanwhile, which starts the step over.
 */
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { hasFight, syncFights } from "./combat.ts";
import { scheduleEvent } from "./game.ts";
import { refreshIntel } from "./intel.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { nextHop, unitPace, withDamage } from "./movement.ts";
import type { Hop, RoadCondition } from "./movement.ts";
import { runCommand } from "./settle.ts";
import type { CommandContext, CommandOutcome, EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import type { Ruleset } from "./ruleset.ts";
import { dropQueuedOrders } from "./send-queue-store.ts";
import { noteSeenDeliveries } from "./sightings.ts";

export const UNIT_ARRIVE = "unit_arrive";

export const UNIT_KINDS = ["soldier", "scout"] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Refuses (400) a space that is not on the game's map. */
export function requireSpace(map: WorldMap, space: string): void {
  if (!map.has(space)) {
    throw new AppError(400, "unknown_space", "That space is not on the map.");
  }
}

/** Refuses (400) a destination there is no way to from where the unit is: Mountains or water without a road. */
export function requireWay(map: WorldMap, from: SpaceId, destination: SpaceId): void {
  if (!map.reachable(from, destination)) {
    throw new AppError(400, "unreachable_space", "There is no way to that space.");
  }
}

/** Runs a command on a running game; a missing or finished game is an error. */
async function command<T>(
  deps: WorldDeps,
  gameId: string,
  body: (context: CommandContext) => Promise<CommandOutcome<T>>,
): Promise<T> {
  const done = await runCommand<{ value: T }>(deps, gameId, async (context) => {
    if (context.game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const outcome = await body(context);
    return { value: { value: outcome.value }, changed: outcome.changed };
  });
  if (done === null) {
    throw gameNotFound();
  }
  return done.value;
}

/** The raids the town or building on a space has taken and not had repaired (#507). */
export async function damageLevel(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  space: SpaceId,
  kind: "town" | "building",
): Promise<number> {
  const found = await db.query<{ level: number }>(
    "SELECT level FROM space_damage WHERE game_id = $1 AND space = $2 AND kind = $3",
    [gameId, space, kind],
  );
  return found.rows[0]?.level ?? 0;
}

/** The spaces whose road a raid has damaged (`damage.ts`) and nobody has repaired yet. */
export async function loadDamagedSpaces(db: pg.Pool | pg.PoolClient, gameId: string): Promise<Set<SpaceId>> {
  const result = await db.query<{ space: SpaceId }>(
    "SELECT space FROM space_damage WHERE game_id = $1 AND kind = 'road' ORDER BY space",
    [gameId],
  );
  return new Set(result.rows.map((row) => row.space));
}

/** The road conditions in force where they differ from the map's: what is stored, with road damage on top. */
export async function loadRoadConditions(
  db: pg.Pool | pg.PoolClient,
  gameId: string,
  map: WorldMap,
  config: Pick<Ruleset, "damaged_road_condition">,
): Promise<RoadCondition[]> {
  const stored = await loadStoredRoadConditions(db, gameId);
  return withDamage(map, stored, await loadDamagedSpaces(db, gameId), config.damaged_road_condition);
}

/** The road conditions a game has stored, without raid damage. */
async function loadStoredRoadConditions(db: pg.Pool | pg.PoolClient, gameId: string): Promise<RoadCondition[]> {
  const result = await db.query<{ from_space: SpaceId; to_space: SpaceId; condition: number }>(
    "SELECT from_space, to_space, condition FROM road_conditions WHERE game_id = $1 ORDER BY from_space, to_space",
    [gameId],
  );
  return result.rows.map((row) => ({ from: row.from_space, to: row.to_space, condition: row.condition }));
}

/** Where a started hop's arrival event gets queued: the settle's own `schedule`, or a plain insert for a command. */
export type Scheduler = (kind: string, dueAt: number, payload: Record<string, string | number>) => Promise<void>;

interface Departure {
  gameId: string;
  unitId: string;
  space: SpaceId;
  destination: SpaceId;
  now: number;
}

/** The hop a unit would start now, from the road conditions as they are now. */
async function planHop(client: pg.PoolClient, config: Ruleset, map: WorldMap, departure: Departure): Promise<Hop> {
  const changed = await loadRoadConditions(client, departure.gameId, map, config);
  const hop = nextHop(unitPace(config), map, changed, departure.space, departure.destination);
  if (hop === null) {
    throw new Error(`No hop from ${departure.space} to ${departure.destination} (game ${departure.gameId})`);
  }
  return hop;
}

/** What changing a unit needs besides the change: the game's numbers, the game time and where to queue events. */
export interface Moment {
  gameId: string;
  config: Ruleset;
  map: WorldMap;
  now: number;
  schedule: Scheduler;
}

/** Brings what follows from where units are up to date, after one appeared, moved or changed what it is doing. */
async function afterUnitChange(client: pg.PoolClient, moment: Moment): Promise<void> {
  await refreshIntel({ client, ...moment });
  await syncFights(client, moment);
  // After the sync, so that nothing it destroys counts as having seen.
  await noteSeenDeliveries(client, moment.gameId, moment.config, moment.map);
}

/**
 * Starts a hop: stores it on the unit and queues its arrival, with the travel time fixed at this moment. A unit that
 * moves stops scouting, so intel is brought up to date.
 */
async function startHop(client: pg.PoolClient, departure: Departure, hop: Hop, moment: Moment): Promise<void> {
  const arrivesAt = departure.now + hop.durationMs;
  await client.query(
    `UPDATE units SET space = $3, destination = $4, next_space = $5, departed_at = $6, arrives_at = $7
     WHERE game_id = $1 AND id = $2`,
    [departure.gameId, departure.unitId, departure.space, departure.destination, hop.to, departure.now, arrivesAt],
  );
  await moment.schedule(UNIT_ARRIVE, arrivesAt, { unitId: departure.unitId });
  await afterUnitChange(client, moment);
}

/** Leaves a unit idle in `space`: no destination and no hop. An idle Scout scouts, so intel is brought up to date. */
async function stopUnit(client: pg.PoolClient, unitId: string, space: SpaceId, moment: Moment): Promise<void> {
  await client.query(
    `UPDATE units SET space = $3, destination = NULL, next_space = NULL, departed_at = NULL, arrives_at = NULL
     WHERE game_id = $1 AND id = $2`,
    [moment.gameId, unitId, space],
  );
  await afterUnitChange(client, moment);
}

export interface SpawnUnitInput {
  gameId: string;
  seat: number;
  kind: UnitKind;
  space: SpaceId;
}

export interface NewUnit {
  /** The id to create the unit with; the database picks a random one when it is absent. */
  id?: string;
  seat: number;
  kind: UnitKind;
  space: SpaceId;
}

/** Creates an idle unit inside a transaction that holds the game lock, and returns its id. */
export async function createUnit(client: pg.PoolClient, moment: Moment, unit: NewUnit): Promise<string> {
  if (!UNIT_KINDS.includes(unit.kind)) {
    throw new AppError(400, "bad_request", "That is not a kind of unit.");
  }
  requireSpace(moment.map, unit.space);
  if (!moment.map.canStand(unit.space)) {
    throw new AppError(400, "impassable_space", "A unit cannot be on Mountains, a River or a Lake without a road.");
  }
  await requireSeat(client, moment.gameId, unit.seat);
  // No bearer can get to a pocket the seat's hold has no way to, so no unit is put in one.
  if (!moment.map.reachable(moment.map.holdForSeat(unit.seat), unit.space)) {
    throw new AppError(400, "unreachable_space", "There is no way from the seat's hold to that space.");
  }
  const created = await client.query<{ id: string }>(
    `INSERT INTO units (game_id, id, seat, kind, space, arrived_at)
     VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), $3, $4, $5, $6) RETURNING id`,
    [moment.gameId, unit.id ?? null, unit.seat, unit.kind, unit.space, moment.now],
  );
  await afterUnitChange(client, moment);
  return (created.rows[0] as { id: string }).id;
}

/** Creates an idle unit for a seat and returns its id, beside the units every domain starts with. */
export function spawnUnit(deps: WorldDeps, input: SpawnUnitInput): Promise<string> {
  return command(deps, input.gameId, async ({ client, game, map, now }) => {
    const schedule: Scheduler = (kind, dueAt, payload) => scheduleEvent(client, game.id, kind, dueAt, payload);
    const moment: Moment = { gameId: game.id, config: game.config, map, now, schedule };
    return { value: await createUnit(client, moment, input), changed: true };
  });
}

/** Refuses (404) a seat number that is not one of the game's seats. */
export async function requireSeat(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  const found = Number.isSafeInteger(seat) && seat >= 0 && seat < 32_767
    ? await client.query("SELECT 1 FROM seats WHERE game_id = $1 AND index = $2", [gameId, seat])
    : null;
  if (found === null || found.rowCount === 0) {
    throw new AppError(404, "seat_not_found", "That seat is not in this game.");
  }
}

/**
 * Deletes a unit and its pending arrival, and brings intel up to date. Orders still on the way to it are dropped when
 * their bearers find it gone. Returns false when the game has no such unit. Call under the game lock.
 */
export async function removeUnit(client: pg.PoolClient, moment: Moment, unitId: string): Promise<boolean> {
  const unit = UUID.test(unitId) ? await lockUnit(client, moment.gameId, unitId) : undefined;
  if (unit === undefined) {
    return false;
  }
  await cancelArrival(client, moment.gameId, unit.id);
  await client.query("DELETE FROM units WHERE game_id = $1 AND id = $2", [moment.gameId, unit.id]);
  await dropQueuedOrders(client, moment.gameId, unit.id);
  await refreshIntel({ client, ...moment });
  await syncFights(client, moment);
  return true;
}

interface UnitDbRow {
  id: string;
  seat: number;
  kind: UnitKind;
  space: SpaceId;
  destination: SpaceId | null;
  next_space: SpaceId | null;
  held_destination: SpaceId | null;
  held_next: SpaceId | null;
  held_done_ms: string | null;
  held_left_ms: string | null;
  order_seq: string | null;
}

async function lockUnit(client: pg.PoolClient, gameId: string, unitId: string): Promise<UnitDbRow | undefined> {
  const found = await client.query<UnitDbRow>(
    `SELECT id, seat, kind, space, destination, next_space, held_destination, held_next, held_done_ms, held_left_ms,
       order_seq FROM units
     WHERE game_id = $1 AND id = $2 FOR UPDATE`,
    [gameId, unitId],
  );
  return found.rows[0];
}

export interface SetDestinationInput {
  gameId: string;
  unitId: string;
  destination: SpaceId;
}

/** Deletes a unit's pending arrival. */
async function cancelArrival(client: pg.PoolClient, gameId: string, unitId: string): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'unitId' = $3", [
    gameId,
    UNIT_ARRIVE,
    unitId,
  ]);
}

/**
 * Makes a locked unit head for `destination`, replacing what it was doing, and returns whether anything changed. The
 * space it is in (the one it left, while it is on an edge) stops it at once. Otherwise, if the fastest path now starts
 * with the hop under way, that hop keeps its timing (so repeating a destination changes nothing); if not, the hop is
 * dropped and the new one starts now. A Soldier in a fight only remembers the destination; its own space forgets it.
 */
async function applyDestination(
  client: pg.PoolClient,
  config: Ruleset,
  map: WorldMap,
  gameId: string,
  unit: UnitDbRow,
  destination: SpaceId,
  now: number,
  schedule: Scheduler,
): Promise<boolean> {
  // The stored id is the canonical (lower-case) one, which is what the event payload holds.
  const { id, space } = unit;
  if (unit.kind === "soldier" && (await hasFight(client, gameId, space))) {
    const held = destination === space ? null : destination;
    await client.query(
      `UPDATE units SET held_destination = $3, held_next = NULL, held_done_ms = NULL, held_left_ms = NULL
       WHERE game_id = $1 AND id = $2`,
      [gameId, id, held],
    );
    return held !== unit.held_destination || unit.held_next !== null;
  }
  const stopping = destination === space;
  if (stopping && unit.next_space === null) {
    return false;
  }
  const departure: Departure = { gameId, unitId: id, space, destination, now };
  const hop = stopping ? null : await planHop(client, config, map, departure);
  if (hop !== null && hop.to === unit.next_space) {
    await client.query("UPDATE units SET destination = $3 WHERE game_id = $1 AND id = $2", [gameId, id, destination]);
    return destination !== unit.destination;
  }
  await cancelArrival(client, gameId, id);
  const moment: Moment = { gameId, config, map, now, schedule };
  if (hop === null) {
    await stopUnit(client, id, space, moment);
  } else {
    await startHop(client, departure, hop, moment);
  }
  return true;
}

/** Tells a unit to move to a space at once, with no bearer (see `applyDestination` for what that does mid-hop). */
export function setUnitDestination(deps: WorldDeps, input: SetDestinationInput): Promise<void> {
  return command<undefined>(deps, input.gameId, async ({ client, game, map, now }) => {
    requireSpace(map, input.destination);
    const unit = UUID.test(input.unitId) ? await lockUnit(client, game.id, input.unitId) : undefined;
    if (unit === undefined) {
      throw new AppError(404, "unit_not_found", "That unit is not in this game.");
    }
    requireWay(map, unit.space, input.destination);
    const schedule: Scheduler = (kind, dueAt, payload) => scheduleEvent(client, game.id, kind, dueAt, payload);
    const changed = await applyDestination(client, game.config, map, game.id, unit, input.destination, now, schedule);
    return { value: undefined, changed };
  });
}

/** A unit's owner and the space it is in, or null when the game has no such unit. Locks the unit's row. */
export async function unitPosition(
  client: pg.PoolClient,
  gameId: string,
  unitId: string,
): Promise<{ seat: number; space: SpaceId } | null> {
  const unit = UUID.test(unitId) ? await lockUnit(client, gameId, unitId) : undefined;
  return unit === undefined ? null : { seat: unit.seat, space: unit.space };
}

/** The space a seat's own unit is in, or null when the seat has no unit with that id (removed, or another seat's). */
export async function ownUnitSpace(
  client: pg.PoolClient,
  gameId: string,
  seat: number,
  unitId: string,
): Promise<SpaceId | null> {
  const unit = UUID.test(unitId) ? await lockUnit(client, gameId, unitId) : undefined;
  return unit === undefined || unit.seat !== seat ? null : unit.space;
}

/**
 * Starts a Soldier that a fight held on its way again, from where it is: with the step it was on and what was left of
 * it, or a new step when it was given a destination during the fight. Call under the game lock, with no fight there.
 */
export async function releaseHeldSoldier(client: pg.PoolClient, moment: Moment, unitId: string): Promise<void> {
  const unit = (await lockUnit(client, moment.gameId, unitId)) as UnitDbRow;
  const destination = unit.held_destination as SpaceId;
  await client.query(
    `UPDATE units SET held_destination = NULL, held_next = NULL, held_done_ms = NULL, held_left_ms = NULL
     WHERE game_id = $1 AND id = $2`,
    [moment.gameId, unitId],
  );
  if (unit.held_next !== null) {
    const arrivesAt = moment.now + Number(unit.held_left_ms);
    await client.query(
      `UPDATE units SET destination = $3, next_space = $4, departed_at = $5, arrives_at = $6
       WHERE game_id = $1 AND id = $2`,
      [moment.gameId, unitId, destination, unit.held_next, moment.now - Number(unit.held_done_ms), arrivesAt],
    );
    await moment.schedule(UNIT_ARRIVE, arrivesAt, { unitId });
    await afterUnitChange(client, moment);
    return;
  }
  const departure = { gameId: moment.gameId, unitId, space: unit.space, destination, now: moment.now };
  await startHop(client, departure, await planHop(client, moment.config, moment.map, departure), moment);
}

export interface ReceivedOrder {
  gameId: string;
  /** The seat that sent the order; it must own the unit. */
  seat: number;
  unitId: string;
  destination: SpaceId;
  /** The order's per-unit sequence number. */
  seq: number;
}

export type OrderResult = "applied" | "ignored" | "unit_gone";

/**
 * An order reaching its unit (architecture C2). It is validated again here: the unit must still exist and be the
 * sender's. Only a number higher than the highest the unit has received is applied, and it fully replaces what the
 * unit was doing; any other order is ignored.
 */
export async function receiveOrder(
  client: pg.PoolClient,
  config: Ruleset,
  map: WorldMap,
  order: ReceivedOrder,
  now: number,
  schedule: Scheduler,
): Promise<OrderResult> {
  const unit = await lockUnit(client, order.gameId, order.unitId);
  if (unit === undefined || unit.seat !== order.seat) {
    return "unit_gone";
  }
  if (unit.order_seq !== null && order.seq <= Number(unit.order_seq)) {
    return "ignored";
  }
  await client.query("UPDATE units SET order_seq = $3 WHERE game_id = $1 AND id = $2", [
    order.gameId,
    unit.id,
    order.seq,
  ]);
  await applyDestination(client, config, map, order.gameId, unit, order.destination, now, schedule);
  return "applied";
}

export interface SetRoadConditionInput {
  gameId: string;
  /** The two ends of the road, in either order. */
  between: readonly [SpaceId, SpaceId];
  /** A whole percentage, 0 to 100. */
  condition: number;
}

/** Sets a road's condition. Hops already under way keep their timing; later ones use the new condition. */
export function setRoadCondition(deps: WorldDeps, input: SetRoadConditionInput): Promise<void> {
  return command<undefined>(deps, input.gameId, async ({ client, game, map }) => {
    const edge = map.edgeBetween(...input.between);
    if (edge === undefined || edge.road === null) {
      throw new AppError(404, "road_not_found", "There is no road between those spaces.");
    }
    if (!Number.isInteger(input.condition) || input.condition < 0 || input.condition > 100) {
      throw new AppError(400, "bad_request", "A road condition is a whole number from 0 to 100.");
    }
    const changed = await loadStoredRoadConditions(client, game.id);
    const current = changed.find((road) => road.from === edge.from && road.to === edge.to)?.condition;
    if ((current ?? edge.road.condition) === input.condition) {
      return { value: undefined, changed: false };
    }
    await client.query(
      `INSERT INTO road_conditions (game_id, from_space, to_space, condition) VALUES ($1, $2, $3, $4)
       ON CONFLICT (game_id, from_space, to_space) DO UPDATE SET condition = EXCLUDED.condition`,
      [game.id, edge.from, edge.to, input.condition],
    );
    return { value: undefined, changed: true };
  });
}

export type ArrivalOutcome = {
  unitId: string;
  at: SpaceId;
  /** `held`: a fight caught the Soldier here, on its way to somewhere else (#416). */
  result: "onward" | "arrived" | "held";
};

/** A unit reached the end of a hop: it enters that space, then stops there or starts the next hop. */
export async function onUnitArrive(context: EventContext): Promise<ArrivalOutcome> {
  const { unitId } = context.event.payload as { unitId: string };
  const unit = await lockUnit(context.client, context.gameId, unitId);
  if (unit === undefined || unit.next_space === null || unit.destination === null) {
    throw new Error(`Unit ${unitId} arrived but is not travelling (game ${context.gameId})`);
  }
  const at = unit.next_space;
  const { gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  // Which side of a fight came last (`combat.ts`). Stored before the step, which syncs the fights.
  await context.client.query("UPDATE units SET arrived_at = $3 WHERE game_id = $1 AND id = $2", [gameId, unitId, now]);
  if (at === unit.destination) {
    await stopUnit(context.client, unitId, at, moment);
    return { unitId, at, result: "arrived" };
  }
  const departure = { gameId: context.gameId, unitId, space: at, destination: unit.destination, now: context.now };
  const hop = await planHop(context.client, context.config, context.map, departure);
  await startHop(context.client, departure, hop, moment);
  // Starting the step syncs the fights, which drops it again for a Soldier caught by one.
  const held = unit.kind === "soldier" && (await hasFight(context.client, gameId, at));
  return { unitId, at, result: held ? "held" : "onward" };
}

/** The event handlers units need. The server's table (`handlers.ts`) also hands waiting orders over on arrival. */
export const unitHandlers: EventHandlers = {
  [UNIT_ARRIVE]: onUnitArrive,
};
