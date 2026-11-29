/**
 * Units (design MH-02, MH-10; architecture A2): Soldiers, Scouts and Builders, each owned by a seat. A unit is in
 * exactly one space. Given a destination it moves one hop at a time along the fastest path; the next hop and its
 * travel time are fixed when the hop starts, and each arrival is an event that starts the following one.
 *
 * The exported commands are server-side only: no route calls them. They do not check who is asking, so a caller that
 * acts for a player must first check that the player's seat owns the unit.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { scheduleEvent } from "./game.ts";
import { SPACES, edgeBetween } from "./map.ts";
import type { SpaceId } from "./map.ts";
import { currentEdges, nextHop } from "./movement.ts";
import type { RoadCondition } from "./movement.ts";
import { runCommand } from "./settle.ts";
import type { CommandContext, CommandOutcome, EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import type { Ruleset } from "./ruleset.ts";

export const UNIT_ARRIVE = "unit_arrive";

export const UNIT_KINDS = ["soldier", "scout", "builder"] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSpace(value: string): value is SpaceId {
  return (SPACES as readonly string[]).includes(value);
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
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  return done.value;
}

/** The road conditions a game has changed from the map's. */
export async function loadRoadConditions(db: pg.Pool | pg.PoolClient, gameId: string): Promise<RoadCondition[]> {
  const result = await db.query<{ from_space: SpaceId; to_space: SpaceId; condition: number }>(
    "SELECT from_space, to_space, condition FROM road_conditions WHERE game_id = $1 ORDER BY from_space, to_space",
    [gameId],
  );
  return result.rows.map((row) => ({ from: row.from_space, to: row.to_space, condition: row.condition }));
}

/** Where a started hop's arrival event gets queued: the settle's own `schedule`, or a plain insert for a command. */
type Scheduler = (kind: string, dueAt: number, payload: { unitId: string }) => Promise<void>;

interface Departure {
  gameId: string;
  unitId: string;
  space: SpaceId;
  destination: SpaceId;
  now: number;
}

interface Hop {
  to: SpaceId;
  durationMs: number;
}

/** The hop a unit would start now, from the road conditions as they are now. */
async function planHop(client: pg.PoolClient, config: Ruleset, departure: Departure): Promise<Hop> {
  const edges = currentEdges(await loadRoadConditions(client, departure.gameId));
  const hop = nextHop(config, edges, departure.space, departure.destination);
  if (hop === null) {
    throw new Error(`No hop from ${departure.space} to ${departure.destination} (game ${departure.gameId})`);
  }
  return hop;
}

/** Starts a hop: stores it on the unit and queues its arrival, with the travel time fixed at this moment. */
async function startHop(client: pg.PoolClient, departure: Departure, hop: Hop, schedule: Scheduler): Promise<void> {
  const arrivesAt = departure.now + hop.durationMs;
  await client.query(
    `UPDATE units SET space = $3, destination = $4, next_space = $5, departed_at = $6, arrives_at = $7
     WHERE game_id = $1 AND id = $2`,
    [departure.gameId, departure.unitId, departure.space, departure.destination, hop.to, departure.now, arrivesAt],
  );
  await schedule(UNIT_ARRIVE, arrivesAt, { unitId: departure.unitId });
}

/** Leaves a unit idle in `space`: no destination and no hop. */
async function stopUnit(client: pg.PoolClient, gameId: string, unitId: string, space: SpaceId): Promise<void> {
  await client.query(
    `UPDATE units SET space = $3, destination = NULL, next_space = NULL, departed_at = NULL, arrives_at = NULL
     WHERE game_id = $1 AND id = $2`,
    [gameId, unitId, space],
  );
}

export interface SpawnUnitInput {
  gameId: string;
  seat: number;
  kind: UnitKind;
  space: SpaceId;
}

/** Creates an idle unit for a seat and returns its id. Games start with no units (Q3 in #196). */
export function spawnUnit(deps: WorldDeps, input: SpawnUnitInput): Promise<string> {
  return command(deps, input.gameId, async ({ client, game }) => {
    if (!UNIT_KINDS.includes(input.kind)) {
      throw new AppError(400, "bad_request", "That is not a kind of unit.");
    }
    if (!isSpace(input.space)) {
      throw new AppError(400, "unknown_space", "That space is not on the map.");
    }
    const seat = Number.isSafeInteger(input.seat) && input.seat >= 0 && input.seat < 32_767
      ? await client.query("SELECT 1 FROM seats WHERE game_id = $1 AND index = $2", [game.id, input.seat])
      : null;
    if (seat === null || seat.rowCount === 0) {
      throw new AppError(404, "seat_not_found", "That seat is not in this game.");
    }
    const created = await client.query<{ id: string }>(
      "INSERT INTO units (game_id, seat, kind, space) VALUES ($1, $2, $3, $4) RETURNING id",
      [game.id, input.seat, input.kind, input.space],
    );
    return { value: (created.rows[0] as { id: string }).id, changed: true };
  });
}

interface UnitDbRow {
  id: string;
  space: SpaceId;
  destination: SpaceId | null;
  next_space: SpaceId | null;
}

async function lockUnit(client: pg.PoolClient, gameId: string, unitId: string): Promise<UnitDbRow | undefined> {
  const found = await client.query<UnitDbRow>(
    "SELECT id, space, destination, next_space FROM units WHERE game_id = $1 AND id = $2 FOR UPDATE",
    [gameId, unitId],
  );
  return found.rows[0];
}

export interface SetDestinationInput {
  gameId: string;
  unitId: string;
  destination: SpaceId;
}

/**
 * Tells a unit to move to a space, replacing what it was doing. The space it is in (the one it left, while it is on an
 * edge) stops it at once. Otherwise, if the fastest path now starts with the hop under way, that hop keeps its timing
 * (so repeating a destination changes nothing); if not, the hop is dropped and the new one starts now.
 */
export function setUnitDestination(deps: WorldDeps, input: SetDestinationInput): Promise<void> {
  return command<undefined>(deps, input.gameId, async ({ client, game, now }) => {
    if (!isSpace(input.destination)) {
      throw new AppError(400, "unknown_space", "That space is not on the map.");
    }
    const unit = UUID.test(input.unitId) ? await lockUnit(client, game.id, input.unitId) : undefined;
    if (unit === undefined) {
      throw new AppError(404, "unit_not_found", "That unit is not in this game.");
    }
    // The stored id is the canonical (lower-case) one, which is what the event payload holds.
    const { id, space } = unit;
    const stopping = input.destination === space;
    if (stopping && unit.next_space === null) {
      return { value: undefined, changed: false };
    }
    const departure: Departure = { gameId: game.id, unitId: id, space, destination: input.destination, now };
    const hop = stopping ? null : await planHop(client, game.config, departure);
    if (hop !== null && hop.to === unit.next_space) {
      await client.query("UPDATE units SET destination = $3 WHERE game_id = $1 AND id = $2", [
        game.id,
        id,
        input.destination,
      ]);
      return { value: undefined, changed: input.destination !== unit.destination };
    }
    await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'unitId' = $3", [
      game.id,
      UNIT_ARRIVE,
      id,
    ]);
    if (hop === null) {
      await stopUnit(client, game.id, id, space);
    } else {
      const schedule: Scheduler = (kind, dueAt, payload) => scheduleEvent(client, game.id, kind, dueAt, payload);
      await startHop(client, departure, hop, schedule);
    }
    return { value: undefined, changed: true };
  });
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
  return command<undefined>(deps, input.gameId, async ({ client, game }) => {
    const edge = edgeBetween(...input.between);
    if (edge === undefined || edge.road === null) {
      throw new AppError(404, "road_not_found", "There is no road between those spaces.");
    }
    if (!Number.isInteger(input.condition) || input.condition < 0 || input.condition > 100) {
      throw new AppError(400, "bad_request", "A road condition is a whole number from 0 to 100.");
    }
    const changed = await loadRoadConditions(client, game.id);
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

type ArrivalOutcome = {
  unitId: string;
  at: SpaceId;
  result: "onward" | "arrived";
};

/** A unit reached the end of a hop: it enters that space, then stops there or starts the next hop. */
async function onArrive(context: EventContext): Promise<ArrivalOutcome> {
  const { unitId } = context.event.payload as { unitId: string };
  const unit = await lockUnit(context.client, context.gameId, unitId);
  if (unit === undefined || unit.next_space === null || unit.destination === null) {
    throw new Error(`Unit ${unitId} arrived but is not travelling (game ${context.gameId})`);
  }
  const at = unit.next_space;
  if (at === unit.destination) {
    await stopUnit(context.client, context.gameId, unitId, at);
    return { unitId, at, result: "arrived" };
  }
  const departure = { gameId: context.gameId, unitId, space: at, destination: unit.destination, now: context.now };
  const hop = await planHop(context.client, context.config, departure);
  await startHop(context.client, departure, hop, context.schedule);
  return { unitId, at, result: "onward" };
}

/** The event handlers units need. */
export const unitHandlers: EventHandlers = {
  [UNIT_ARRIVE]: onArrive,
};
