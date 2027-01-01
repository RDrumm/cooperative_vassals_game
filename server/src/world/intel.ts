/**
 * Scout intel (design MH-03): how well each seat knows each space. A Scout standing still raises its seat's intel on
 * its own space and the adjacent ones; two Scouts raise it no faster than one, and rough terrain slows the space being
 * scouted, and Mountains, River or Lake without a road are never scouted. Without such a Scout the level drains in a straight line, and the row is deleted once it reaches 0.
 *
 * A level is stored with the time it was true and whether it is rising, and computed for any later time, so the result
 * does not depend on when the game is settled. It is rewritten only when Scout coverage changes (`refreshIntel`).
 * A seat's own town is another source (#587): full intel on its space at once, stored as a full, rising row, for as
 * long as the seat owns the town. Everything that reads the table treats it as a Scout's.
 * Each threshold crossing is an event: full reached, full lost (1 ms after the last Scout stops covering a full space,
 * when the level first drops below full) and empty (the row goes).
 *
 * Intel is what the view needs in order to show enemies inside vision; it reveals nothing by itself (`view.ts`). Full
 * intel on a raider that shares a space with the seat's Soldier also starts a fight (`combat.ts`, #416).
 */
import type pg from "pg";
import { syncFights } from "./combat.ts";
import type { Ground, SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

export const INTEL_FULL_EVENT = "intel_full";
export const INTEL_LOST_EVENT = "intel_lost";
export const INTEL_EMPTY_EVENT = "intel_empty";

/** A full level; levels are whole millionths of this. */
export const FULL_INTEL = 1_000_000;

/** A Scout scouts its own space and this many hops around it (design MH-03: own and adjacent spaces). */
export const SCOUT_REACH_HOPS = 1;

export type IntelConfig = Pick<Ruleset, "intel_rise_seconds" | "rough_intel_time_percent" | "intel_drain_seconds">;

/** A seat's stored intel on a space: the level at `since`, and which way it goes from there. */
export interface IntelState {
  level: number;
  since: number;
  rising: boolean;
}

/** Game milliseconds to go from empty to full. */
export function riseTimeMs(config: IntelConfig, terrain: Ground): number {
  const percent = terrain === "rough" ? config.rough_intel_time_percent : 100;
  // seconds * 1000 ms * percent / 100
  return config.intel_rise_seconds * percent * 10;
}

const drainTimeMs = (config: IntelConfig): number => config.intel_drain_seconds * 1000;

/** `a * b / c` rounded down, exact even when `a * b` is too large for a number. All three are whole and not negative. */
function mulDiv(a: number, b: number, c: number): number {
  return Number((BigInt(a) * BigInt(b)) / BigInt(c));
}

function mulDivUp(a: number, b: number, c: number): number {
  return Number((BigInt(a) * BigInt(b) + BigInt(c) - 1n) / BigInt(c));
}

/**
 * The level at game time `now` (at or after `since`). A gain is rounded down and a loss up, so a level is full only
 * once the whole rise time has passed, and stops being full as soon as any drain time has.
 */
export function intelLevelAt(config: IntelConfig, terrain: Ground, state: IntelState, now: number): number {
  const full = state.rising ? riseTimeMs(config, terrain) : drainTimeMs(config);
  const elapsed = Math.min(Math.max(0, now - state.since), full);
  return state.rising
    ? Math.min(FULL_INTEL, state.level + mulDiv(elapsed, FULL_INTEL, full))
    : Math.max(0, state.level - mulDivUp(elapsed, FULL_INTEL, full));
}

/**
 * The game time at which the level reaches its end: full while rising, 0 while draining. Null for a state stored as
 * already full and rising, since nothing more will happen. Because a loss is rounded up, a level reaches 0 up to one
 * millionth of the drain time early.
 */
export function intelChangesAt(config: IntelConfig, terrain: Ground, state: IntelState): number | null {
  if (state.rising) {
    return state.level >= FULL_INTEL
      ? null
      : state.since + mulDivUp(FULL_INTEL - state.level, riseTimeMs(config, terrain), FULL_INTEL);
  }
  // The first whole millisecond at which the rounded-up loss covers the whole level.
  return state.level <= 0 ? state.since : state.since + mulDiv(state.level - 1, drainTimeMs(config), FULL_INTEL) + 1;
}

/** Queues an event: the settle's own `schedule`, or a plain insert for a command. */
export type IntelScheduler = (kind: string, dueAt: number, payload: { seat: number; space: SpaceId }) => Promise<void>;

export interface IntelRefresh {
  client: pg.PoolClient;
  gameId: string;
  config: IntelConfig;
  map: WorldMap;
  /** The game time at which coverage changed. */
  now: number;
  schedule: IntelScheduler;
}

interface IntelDbRow {
  seat: number;
  space: SpaceId;
  level: number;
  since: string;
  rising: boolean;
}

const keyOf = (seat: number, space: SpaceId): string => `${String(seat)} ${space}`;

/** The seat and space pairs that an idle Scout is scouting now. */
async function coverage(
  client: pg.PoolClient,
  gameId: string,
  map: WorldMap,
): Promise<Map<string, [number, SpaceId]>> {
  const scouts = await client.query<{ seat: number; space: SpaceId }>(
    `SELECT DISTINCT seat, space FROM units
     WHERE game_id = $1 AND kind = 'scout' AND destination IS NULL ORDER BY seat, space`,
    [gameId],
  );
  const covered = new Map<string, [number, SpaceId]>();
  for (const { seat, space } of scouts.rows) {
    for (const near of map.hopsWithin(space, SCOUT_REACH_HOPS).keys()) {
      if (map.scoutGround(near) !== null) {
        covered.set(keyOf(seat, near), [seat, near]);
      }
    }
  }
  return covered;
}

/** The seat and space pairs of the owned towns, which are at full intel at once and stay so (#587). */
async function townSpaces(client: pg.PoolClient, gameId: string): Promise<Map<string, [number, SpaceId]>> {
  const towns = await client.query<{ seat: number; space: SpaceId }>(
    "SELECT seat, space FROM towns WHERE game_id = $1 ORDER BY seat, space",
    [gameId],
  );
  return new Map(towns.rows.map(({ seat, space }) => [keyOf(seat, space), [seat, space]]));
}

/** The ground intel is timed by. An unscoutable space never rises, and draining does not depend on the ground. */
export const intelGround = (map: WorldMap, space: SpaceId): Ground => map.scoutGround(space) ?? "rough";

/**
 * Drops a pair's events that are not due yet. One already due stays: its crossing happened. The integer cast of `seat`
 * is safe on any event kind: the database refuses a payload whose `seat` is not a whole number from 0 to 32767
 * (migration 0011).
 */
async function cancelPending(refresh: IntelRefresh, seat: number, space: SpaceId): Promise<void> {
  await refresh.client.query(
    `DELETE FROM events WHERE game_id = $1 AND kind = ANY($2) AND due_at > $3
       AND (payload->>'seat')::int = $4 AND payload->>'space' = $5`,
    [refresh.gameId, [INTEL_FULL_EVENT, INTEL_LOST_EVENT, INTEL_EMPTY_EVENT], refresh.now, seat, space],
  );
}

/** Writes a pair's new state and queues the crossings that now lie ahead. */
async function turn(refresh: IntelRefresh, seat: number, space: SpaceId, state: IntelState): Promise<void> {
  const { client, gameId, config, schedule } = refresh;
  await cancelPending(refresh, seat, space);
  if (!state.rising && state.level === 0) {
    await client.query("DELETE FROM intel WHERE game_id = $1 AND seat = $2 AND space = $3", [gameId, seat, space]);
    return;
  }
  await client.query(
    `INSERT INTO intel (game_id, seat, space, level, since, rising) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (game_id, seat, space)
     DO UPDATE SET level = EXCLUDED.level, since = EXCLUDED.since, rising = EXCLUDED.rising`,
    [gameId, seat, space, state.level, state.since, state.rising],
  );
  const end = intelChangesAt(config, intelGround(refresh.map, space), state);
  if (end === null) {
    return;
  }
  if (state.rising) {
    await schedule(INTEL_FULL_EVENT, end, { seat, space });
    return;
  }
  if (state.level === FULL_INTEL) {
    await schedule(INTEL_LOST_EVENT, refresh.now + 1, { seat, space });
  }
  await schedule(INTEL_EMPTY_EVENT, end, { seat, space });
}

/**
 * Brings the stored intel in line with where the Scouts now are and which towns are owned. Call it, inside the game's
 * transaction, after any change to which units exist, where they are or whether they are moving, or to a town's owner.
 * Pairs whose direction does not change are left alone, so calling it again does nothing.
 */
export async function refreshIntel(refresh: IntelRefresh): Promise<void> {
  const { client, gameId, config, now } = refresh;
  const covered = await coverage(client, gameId, refresh.map);
  const towns = await townSpaces(client, gameId);
  const stored = await client.query<IntelDbRow>(
    "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1 ORDER BY seat, space",
    [gameId],
  );
  for (const row of stored.rows) {
    const key = keyOf(row.seat, row.space);
    if (towns.delete(key)) {
      covered.delete(key);
      // Also a level set lower by hand (QA), or one a Scout was still filling when the town was claimed.
      if (row.level !== FULL_INTEL || !row.rising) {
        await turn(refresh, row.seat, row.space, { level: FULL_INTEL, since: now, rising: true });
      }
      continue;
    }
    const wanted = covered.has(key);
    covered.delete(key);
    if (wanted !== row.rising) {
      const state = { level: row.level, since: Number(row.since), rising: row.rising };
      const level = intelLevelAt(config, intelGround(refresh.map, row.space), state, now);
      await turn(refresh, row.seat, row.space, { level, since: now, rising: wanted });
    }
  }
  for (const [key, [seat, space]] of towns) {
    covered.delete(key);
    await turn(refresh, seat, space, { level: FULL_INTEL, since: now, rising: true });
  }
  for (const [seat, space] of covered.values()) {
    await turn(refresh, seat, space, { level: 0, since: now, rising: true });
  }
}

/**
 * QA only (architecture 10.2): sets a seat's level on a space as of now. The normal rules apply from there (decided
 * 2026-11-29, #200): it rises if one of the seat's Scouts or an own town covers the space and drains otherwise, so a
 * full level that neither covers is full only until game time moves on. A lower level set on an own town is full again
 * at the next `refreshIntel` (#587).
 */
export async function setIntel(
  refresh: IntelRefresh,
  seat: number,
  space: SpaceId,
  level: number,
): Promise<{ rising: boolean }> {
  const { client, gameId, map } = refresh;
  const key = keyOf(seat, space);
  const rising = (await coverage(client, gameId, map)).has(key) || (await townSpaces(client, gameId)).has(key);
  await turn(refresh, seat, space, { level, since: refresh.now, rising });
  return { rising };
}

type Crossing = { seat: number; space: SpaceId; crossing: "full" | "lost" | "empty" };

/** Full reached: a Soldier that now has full intel on a raider beside it starts fighting (`combat.ts`). */
async function onFull(context: EventContext): Promise<Crossing> {
  const { client, gameId, config, map, now, schedule } = context;
  await syncFights(client, { gameId, config, map, now, schedule });
  return record("full")(context);
}

/** Full reached or lost: the stored rows already say so, so the event only records it (and moves the revision). */
const record =
  (crossing: "full" | "lost") =>
  (context: EventContext): Crossing => {
    const { seat, space } = context.event.payload as { seat: number; space: SpaceId };
    return { seat, space, crossing };
  };

/** A level drained away: its row is deleted, unless it has since started rising again. */
async function onEmpty(context: EventContext): Promise<Crossing> {
  const { seat, space } = context.event.payload as { seat: number; space: SpaceId };
  const found = await context.client.query<IntelDbRow>(
    "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1 AND seat = $2 AND space = $3",
    [context.gameId, seat, space],
  );
  const row = found.rows[0];
  if (row !== undefined && !row.rising) {
    const state = { level: row.level, since: Number(row.since), rising: false };
    if (intelLevelAt(context.config, intelGround(context.map, space), state, context.now) === 0) {
      await context.client.query("DELETE FROM intel WHERE game_id = $1 AND seat = $2 AND space = $3", [
        context.gameId,
        seat,
        space,
      ]);
    }
  }
  return { seat, space, crossing: "empty" };
}

/** The event handlers intel needs. */
export const intelHandlers: EventHandlers = {
  [INTEL_FULL_EVENT]: onFull,
  [INTEL_LOST_EVENT]: record("lost"),
  [INTEL_EMPTY_EVENT]: onEmpty,
};
