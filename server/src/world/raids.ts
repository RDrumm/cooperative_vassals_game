/**
 * Raids (design MH-06 and MH-15, #418). Once a day a raider picks a random space with a road among those beside it that
 * are not damaged yet, outside the King's land. An unprotected one is damaged (`space_damage`): every road step into or
 * out of it loses nearly all of its speed-up (`movement.ts`), until it is repaired. A protected one, covered as in `enemies.ts`, is
 * not: the raider goes to a protecting Soldier and a fight starts, intel or not.
 *
 * Every seat sees the roads' conditions and the damaged spaces (#421), nothing else of a raid: not what did it, nor
 * when. Random draws happen only here, in the event. The raid events are queued with the raider (`enemies.ts`).
 */
import type pg from "pg";
import { hasFight, openFight, syncFights } from "./combat.ts";
import { covering, inKingsLand, loadCoverSources, raiderSpaces } from "./enemies.ts";
import type { SpaceId } from "./game-map.ts";
import { syncRepairs } from "./repairs.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { loadDamagedSpaces } from "./units.ts";

export const RAIDER_RAID = "raider_raid";

/** `target` is null when there was nothing to raid; `movedTo` is set when the raider attacked a patrol. */
type RaidOutcome = { enemyId: string; target: SpaceId | null; damaged: boolean; movedTo: SpaceId | null };

async function onRaid(context: EventContext): Promise<RaidOutcome> {
  const { client, gameId, map, now, rng } = context;
  const { enemyId } = context.event.payload as { enemyId: string };
  const outcome: RaidOutcome = { enemyId, target: null, damaged: false, movedTo: null };
  const found = await client.query<{ space: SpaceId }>(
    "SELECT space FROM enemies WHERE game_id = $1 AND id = $2 AND kind = 'raider'",
    [gameId, enemyId],
  );
  const from = found.rows[0]?.space;
  if (from === undefined || (await hasFight(client, gameId, from))) {
    return outcome;
  }
  const damaged = await loadDamagedSpaces(client, gameId);
  const targets = map
    .neighbours(from)
    .map(({ to }) => to)
    .filter((space) => map.hasRoad(space) && !damaged.has(space) && !inKingsLand(map, space));
  if (targets.length === 0) {
    return outcome;
  }
  const target = targets[rng.nextInt(targets.length)] as SpaceId;
  outcome.target = target;

  const sources = await loadCoverSources(client, context);
  // The spaces of the Soldiers that protect the target, each once and in the map's order.
  const standing = covering(sources)
    .filter(({ space }) => space === target)
    .map(({ unit }) => (sources.units[unit] as (typeof sources.units)[number]).space);
  const protectors = [...new Set(standing)].sort((a, b) => map.indexOf(a) - map.indexOf(b));
  if (protectors.length === 0) {
    await client.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, $2, 'road', $3)", [
      gameId,
      target,
      now,
    ]);
    outcome.damaged = true;
    // Builders in reach start on it.
    await syncRepairs(client, { gameId, config: context.config, map, now, schedule: context.schedule });
    return outcome;
  }

  // A raider goes neither into the King's land nor onto another raider; if no protector stands elsewhere, nothing
  // happens at all (designer, 2026-12-25).
  const taken = await raiderSpaces(client, gameId);
  taken.delete(from);
  const open = protectors.filter((space) => !taken.has(space) && !inKingsLand(map, space));
  if (open.length === 0) {
    return outcome;
  }
  // The target's own space, or else a random one, each as likely as another however many Soldiers stand there
  // (designer, 2026-12-25).
  const to = open.includes(target) ? target : (open[rng.nextInt(open.length)] as SpaceId);
  await attack(client, context, enemyId, to);
  outcome.movedTo = to;
  return outcome;
}

/** Moves a raider onto a patrolling Soldier and starts their fight, whatever the Soldier's seat knows of the space. */
async function attack(client: pg.PoolClient, context: EventContext, enemyId: string, space: SpaceId): Promise<void> {
  const { gameId, config, map, now, schedule } = context;
  const moment = { gameId, config, map, now, schedule };
  await client.query("UPDATE enemies SET space = $3 WHERE game_id = $1 AND id = $2", [gameId, enemyId, space]);
  await openFight(client, moment, space);
  // Holds the Soldiers that are passing through.
  await syncFights(client, moment);
}

export const raidHandlers: EventHandlers = {
  [RAIDER_RAID]: onRaid,
};
