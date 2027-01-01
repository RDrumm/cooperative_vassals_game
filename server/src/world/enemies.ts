/**
 * Enemies (design MH-06, #415): for now raiders only. Every batch time, one raider per seat appears, each on its own
 * space drawn with equal chance from those where a raider may appear, and leaves after its stay. A space is closed to
 * them when a unit cannot get there, in the King's land, on any seat's hold (#419), when it has a raider already, or
 * while it is covered: patrolled by a seat's standing Soldier and at full intel from that same seat's Scouts. A
 * wounded or fighting Soldier does not patrol (#416).
 *
 * Camps and ruins (#573, `camps.ts`) keep raiders off the spaces around them: a pick there goes to a space outside
 * every one of them instead, and near a camp also gives the camp a unit. The batch is also when camps form.
 *
 * Enemies belong to no seat. A raider stays where it appeared unless a raid takes it to a patrol (`raids.ts`). A seat
 * sees one only where the space is in its vision and either at its full intel or with a fight running (`view.ts`); when
 * it appeared and leaves never leaves the server. One that is fighting when its stay ends leaves when the fight is over
 * (`combat.ts`).
 *
 * Batches run whether or not they place anyone, and a stay is a whole number of batch intervals (`ruleset.ts`), so
 * appearing and leaving move the revision at times that say nothing about raiders. Other things do move it off the
 * batch times, among them: a raider placed by QA in a sandbox game, which appears, is removed and leaves when it
 * happens to; the rounds of a fight, from which a player could guess that one runs somewhere; and a destroyed bearer
 * or Builder coming back 24 hours after its loss, from which a player could guess that someone lost one (both accepted
 * by the designer, 2026-12-25).
 * Random draws happen only in events: the batch here (its camps included), and the raid.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { campsDue, feedCamp, formCamps, keptClear, loadCamps } from "./camps.ts";
import { syncFights } from "./combat.ts";
import { scheduleEvent } from "./game.ts";
import { FULL_INTEL, intelGround, intelLevelAt } from "./intel.ts";
import type { IntelConfig, IntelState } from "./intel.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { RAIDER_RAID } from "./raids.ts";
import type { Ruleset } from "./ruleset.ts";
import { runCommand } from "./settle.ts";
import type { EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import { requireSpace } from "./units.ts";
import type { Scheduler } from "./units.ts";

export const RAIDER_BATCH = "raider_batch";
export const RAIDER_LEAVE = "raider_leave";

/** A standing Soldier patrols its own space and this many hops around it. */
export const PATROL_HOPS = 1;

const HOUR_MS = 3_600_000;

/** Why no raider can ever be on a space, or null when one can. */
export type RaiderBan = "kings_land" | "hold" | "impassable_space" | "unreachable_space" | null;

/** The capital, its market included. */
export const inKingsLand = (map: WorldMap, space: SpaceId): boolean =>
  space === map.places.market || map.places.capital.includes(space);

/** `holds` are the holds of the game's seats: a space none of them has a way to is a pocket no unit gets into. */
export function raiderBan(map: WorldMap, holds: readonly SpaceId[], space: SpaceId): RaiderBan {
  if (inKingsLand(map, space)) {
    return "kings_land";
  }
  if (holds.includes(space)) {
    return "hold";
  }
  if (!map.canStand(space)) {
    return "impassable_space";
  }
  return holds.some((hold) => map.reachable(hold, space)) ? null : "unreachable_space";
}

export interface CoverSources {
  map: WorldMap;
  config: IntelConfig;
  now: number;
  units: readonly { seat: number; kind: string; space: SpaceId; destination: SpaceId | null }[];
  intel: readonly (IntelState & { seat: number; space: SpaceId })[];
}

/**
 * The spaces some one seat both patrols and has at full intel: no raider appears there. `units` holds only those able to
 * patrol; a standing Soldier among them does.
 */
export function coveredSpaces(sources: CoverSources): Set<SpaceId> {
  return new Set(covering(sources).map(({ space }) => space));
}

/** Every space each standing Soldier of `units` covers, with the Soldier's place in that list, in the list's order. */
export function covering({ map, config, now, units, intel }: CoverSources): { unit: number; space: SpaceId }[] {
  const full = new Set<string>();
  for (const state of intel) {
    if (intelLevelAt(config, intelGround(map, state.space), state, now) === FULL_INTEL) {
      full.add(`${String(state.seat)} ${state.space}`);
    }
  }
  return units.flatMap((unit, index) =>
    unit.kind === "soldier" && unit.destination === null
      ? [...map.hopsWithin(unit.space, PATROL_HOPS).keys()]
          .filter((space) => full.has(`${String(unit.seat)} ${space}`))
          .map((space) => ({ unit: index, space }))
      : [],
  );
}

/** What placing a raider needs: the game, its time and where to queue the leaving. */
export interface RaiderMoment {
  client: pg.PoolClient;
  gameId: string;
  config: Ruleset;
  map: WorldMap;
  now: number;
  schedule: Scheduler;
}

export async function seatHolds(client: pg.PoolClient, gameId: string, map: WorldMap): Promise<SpaceId[]> {
  const seats = await client.query<{ index: number }>("SELECT index FROM seats WHERE game_id = $1 ORDER BY index", [
    gameId,
  ]);
  return seats.rows.map((row) => map.holdForSeat(row.index));
}

/** What covering is judged from, as stored now. */
export async function loadCoverSources(
  client: pg.PoolClient,
  { gameId, config, map, now }: Pick<RaiderMoment, "gameId" | "config" | "map" | "now">,
): Promise<CoverSources> {
  const units = await client.query<CoverSources["units"][number]>(
    // Only those that can patrol: not the wounded, nor anyone in a fight.
    `SELECT u.seat, u.kind, u.space, u.destination FROM units u WHERE u.game_id = $1 AND u.damage = 0
       AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space)
     ORDER BY u.seat, u.id`,
    [gameId],
  );
  const intel = await client.query<{ seat: number; space: SpaceId; level: number; since: string; rising: boolean }>(
    "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1",
    [gameId],
  );
  return {
    map,
    config,
    now,
    units: units.rows,
    intel: intel.rows.map((row) => ({ ...row, since: Number(row.since) })),
  };
}

/** The spaces that hold a raider. */
export async function raiderSpaces(client: pg.PoolClient, gameId: string): Promise<Set<SpaceId>> {
  const taken = await client.query<{ space: SpaceId }>(
    "SELECT space FROM enemies WHERE game_id = $1 AND kind = 'raider'",
    [gameId],
  );
  return new Set(taken.rows.map((row) => row.space));
}

/** Stores a raider and queues its raids and leaving; the database picks the id when none is given. Checks nothing. */
async function insertRaider(moment: RaiderMoment, space: SpaceId, id?: string): Promise<string> {
  const { client, gameId, now } = moment;
  const leavesAt = now + moment.config.raider_stay_hours * HOUR_MS;
  const created = await client.query<{ id: string }>(
    `INSERT INTO enemies (game_id, id, kind, space, appeared_at, leaves_at)
     VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), 'raider', $3, $4, $5) RETURNING id`,
    [gameId, id ?? null, space, now, leavesAt],
  );
  const enemyId = (created.rows[0] as { id: string }).id;
  // Every raid of its stay is queued now, before the leaving, so that one due as it leaves comes first (designer,
  // 2026-12-25). A move keeps these times, and one that falls during a fight is skipped.
  for (let at = now + moment.config.raid_interval_hours * HOUR_MS; at <= leavesAt; ) {
    await moment.schedule(RAIDER_RAID, at, { enemyId });
    at += moment.config.raid_interval_hours * HOUR_MS;
  }
  await moment.schedule(RAIDER_LEAVE, leavesAt, { enemyId });
  return enemyId;
}

/**
 * Puts a raider of the caller's choosing in a space (QA and server code), inside a transaction that holds the game lock.
 * Coverage does not apply; everything else about where a raider may be does, the range of camps and ruins included.
 */
export async function createRaider(moment: RaiderMoment, space: SpaceId, id?: string): Promise<string> {
  const { client, gameId, map } = moment;
  requireSpace(map, space);
  const ban = raiderBan(map, await seatHolds(client, gameId, map), space);
  if (ban === "kings_land") {
    throw new AppError(400, ban, "Nothing hostile appears in the King's land.");
  }
  if (ban === "hold") {
    throw new AppError(400, ban, "A raider does not appear on a hold.");
  }
  if (ban === "impassable_space") {
    throw new AppError(400, ban, "A raider cannot be on Mountains, a River or a Lake without a road.");
  }
  if (ban === "unreachable_space") {
    throw new AppError(400, ban, "There is no way from any hold to that space.");
  }
  if (keptClear(map, moment.config, await loadCamps(client, gameId), space)) {
    throw new AppError(400, "near_camp_or_ruins", "No raider appears that near a camp or ruins.");
  }
  if ((await raiderSpaces(client, gameId)).has(space)) {
    throw new AppError(409, "space_has_raider", "That space already has a raider.");
  }
  const enemyId = await insertRaider(moment, space, id);
  await syncFights(client, moment);
  return enemyId;
}

/**
 * Deletes an enemy and its pending raids and leaving; false when the game has no such enemy. `id` must be a lower-case
 * UUID. Call under the game lock.
 */
export async function removeEnemy(client: pg.PoolClient, gameId: string, id: string): Promise<boolean> {
  const deleted = await client.query("DELETE FROM enemies WHERE game_id = $1 AND id = $2", [gameId, id]);
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = ANY($2) AND payload->>'enemyId' = $3", [
    gameId,
    [RAIDER_RAID, RAIDER_LEAVE],
    id,
  ]);
  return deleted.rowCount !== 0;
}

const batchMs = (config: Ruleset): number => config.raider_batch_hours * HOUR_MS;

/** Queues a new game's first batch, one interval after it starts. */
export async function startRaiders(client: pg.PoolClient, config: Ruleset, gameId: string): Promise<void> {
  await scheduleEvent(client, gameId, RAIDER_BATCH, batchMs(config));
}

/**
 * One raider per seat, empty and frozen seats included, as far as there are spaces; then any camp that is due forms, and
 * the next batch is queued.
 */
async function onRaiderBatch(context: EventContext): Promise<{ appeared: string[] }> {
  const { client, gameId, config, map, now, rng, schedule } = context;
  const holds = await seatHolds(client, gameId, map);
  const covered = coveredSpaces(await loadCoverSources(client, context));
  const taken = await raiderSpaces(client, gameId);
  // In the map's order, so the same draws always pick the same spaces.
  const open = map.spaces.filter(
    (space) => !taken.has(space) && !covered.has(space) && raiderBan(map, holds, space) === null,
  );
  const camps = await loadCamps(client, gameId);
  const appeared: string[] = [];
  const wanted = holds.length * config.raiders_per_player_per_batch;
  for (let pick = 0; pick < wanted && open.length > 0; pick += 1) {
    let [space] = open.splice(rng.nextInt(open.length), 1) as [SpaceId];
    if (keptClear(map, config, camps, space)) {
      await feedCamp(client, context, camps, space);
      // The raider goes outside every range instead, so one raider adds at most one unit; with no such space, nowhere.
      const outside = open.filter((other) => !keptClear(map, config, camps, other));
      if (outside.length === 0) {
        continue;
      }
      space = outside[rng.nextInt(outside.length)] as SpaceId;
      open.splice(open.indexOf(space), 1);
    }
    appeared.push(await insertRaider({ client, gameId, config, map, now, schedule }, space));
  }
  // A new raider can be beside a Soldier that does not patrol (wounded or moving) and whose seat has full intel.
  await syncFights(client, { gameId, config, map, now, schedule });
  // After the fights have started: a fighting raider is not left alone.
  await formCamps({ client, gameId, config, map, now, schedule, rng }, campsDue(config, holds.length, now));
  await schedule(RAIDER_BATCH, now + batchMs(config));
  return { appeared };
}

/** A raider's stay is over. It adds to nothing (MH-06). One that is fighting stays until the fight is over (#416). */
async function onRaiderLeave(context: EventContext): Promise<{ enemyId: string }> {
  const { enemyId } = context.event.payload as { enemyId: string };
  const { client, gameId, config, map, now, schedule } = context;
  await client.query(
    `DELETE FROM enemies e WHERE e.game_id = $1 AND e.id = $2
       AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = e.game_id AND f.space = e.space)`,
    [gameId, enemyId],
  );
  // Leaving a hold lets the destroyed bearers and Builders of that seat come back.
  await syncFights(client, { gameId, config, map, now, schedule });
  return { enemyId };
}

export const raiderHandlers: EventHandlers = {
  [RAIDER_BATCH]: onRaiderBatch,
  [RAIDER_LEAVE]: onRaiderLeave,
};

export interface SpawnEnemyInput {
  gameId: string;
  space: SpaceId;
}

/** Puts a raider in a space of a running game and returns its id. */
export async function spawnEnemy(deps: WorldDeps, input: SpawnEnemyInput): Promise<string> {
  const done = await runCommand<string>(deps, input.gameId, async ({ client, game, map, now }) => {
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    const schedule: Scheduler = (kind, dueAt, payload) => scheduleEvent(client, game.id, kind, dueAt, payload);
    const moment = { client, gameId: game.id, config: game.config, map, now, schedule };
    return { value: await createRaider(moment, input.space), changed: true };
  });
  if (done === null) {
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  return done;
}
