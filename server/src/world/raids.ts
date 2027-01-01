/**
 * Raids (design MH-06 and MH-15, #418, #507). Once a day a raider picks a random space in reach with something to raid,
 * its own or one beside it, outside the King's land: a road not damaged yet, a claimed town or finished building not yet
 * fully damaged, or a town or build site that stores goods. If neither that space nor the raider's own is protected
 * (covered as in `enemies.ts`, a space with a fishery also by covering its bank), everything on it is damaged or robbed
 * (`damage.ts`). Otherwise nothing is: the raider goes to a protecting Soldier and a fight starts, intel or not. One
 * protecting the raider's own space comes first, and counts even with nothing to raid (#441).
 *
 * Every seat sees the damage (#421), and only an owner what was taken from it; nothing else of a raid: not what did it.
 * Random draws happen only here, in the event. The raid events are queued with the raider (`enemies.ts`); a QA command
 * can make an extra raid at once (`qa.ts`, #466).
 */
import type pg from "pg";
import { hasFight, openFight, syncFights } from "./combat.ts";
import { canBeHit, damageSpace, loadThings } from "./damage.ts";
import type { Hit } from "./damage.ts";
import { covering, inKingsLand, loadCoverSources, raiderSpaces } from "./enemies.ts";
import type { SpaceId } from "./game-map.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

export const RAIDER_RAID = "raider_raid";

/**
 * `target` is null when there was nothing to raid; `damaged` says whether anything was damaged or taken, and `hit` what;
 * `movedTo` is where the raider attacked a patrol, its own space included.
 */
export type RaidOutcome = {
  enemyId: string;
  target: SpaceId | null;
  damaged: boolean;
  movedTo: SpaceId | null;
  hit: Hit[];
};

/** One raid by the raider, now. Does nothing when the game has no such raider or it is in a fight. */
export async function raid(context: EventContext, enemyId: string): Promise<RaidOutcome> {
  const { client, gameId, map, now, rng } = context;
  const outcome: RaidOutcome = { enemyId, target: null, damaged: false, movedTo: null, hit: [] };
  const found = await client.query<{ space: SpaceId }>(
    "SELECT space FROM enemies WHERE game_id = $1 AND id = $2 AND kind = 'raider'",
    [gameId, enemyId],
  );
  const from = found.rows[0]?.space;
  if (from === undefined || (await hasFight(client, gameId, from))) {
    return outcome;
  }
  const moment = { gameId, config: context.config, map, now, schedule: context.schedule };
  const things = await loadThings(client, moment);
  const reach = new Set([from, ...map.neighbours(from).map(({ to }) => to)]);
  const targets = map.spaces.filter(
    (space) =>
      reach.has(space) &&
      !inKingsLand(map, space) &&
      things.some((thing) => thing.space === space && canBeHit(context.config, thing)),
  );
  const target = targets.length === 0 ? null : (targets[rng.nextInt(targets.length)] as SpaceId);
  outcome.target = target;

  const sources = await loadCoverSources(client, context);
  const cover = covering(sources);
  // The spaces of the Soldiers that protect a space, or the bank of a fishery on it, each once and in the map's order.
  const protectorsOf = (space: SpaceId): SpaceId[] => {
    const watched = new Set([space, ...things.flatMap((thing) => (thing.space === space ? (thing.bank ?? []) : []))]);
    const standing = cover
      .filter((covered) => watched.has(covered.space))
      .map(({ unit }) => (sources.units[unit] as (typeof sources.units)[number]).space);
    return [...new Set(standing)].sort((a, b) => map.indexOf(a) - map.indexOf(b));
  };
  const own = protectorsOf(from);
  const raided = target === null ? [] : protectorsOf(target);
  if (own.length === 0 && raided.length === 0) {
    if (target !== null) {
      outcome.hit = await damageSpace(client, moment, target);
      outcome.damaged = outcome.hit.length > 0;
    }
    return outcome;
  }

  // A raider goes neither into the King's land nor onto another raider; if no protector stands elsewhere, nothing
  // happens at all (designer, 2026-12-25).
  const taken = await raiderSpaces(client, gameId);
  taken.delete(from);
  const reachable = (spaces: SpaceId[]): SpaceId[] =>
    spaces.filter((space) => !taken.has(space) && !inKingsLand(map, space));
  // A protector of the raider's own space comes before one of the raided space (designer, 2026-12-26).
  const ownOpen = reachable(own);
  const [watched, open] = ownOpen.length > 0 ? [from, ownOpen] : [target, reachable(raided)];
  if (open.length === 0) {
    return outcome;
  }
  // A Soldier on the watched space itself, or else a random protecting space, each as likely as another however many
  // Soldiers stand there (designer, 2026-12-25).
  const to = (open.find((space) => space === watched) ?? open[rng.nextInt(open.length)]) as SpaceId;
  await attack(client, context, enemyId, to);
  outcome.movedTo = to;
  return outcome;
}

/** Moves a raider onto a patrolling Soldier and starts their fight, whatever the Soldier's seat knows of the space. */
async function attack(client: pg.PoolClient, context: EventContext, enemyId: string, space: SpaceId): Promise<void> {
  const { gameId, config, map, now, schedule } = context;
  const moment = { gameId, config, map, now, schedule };
  await client.query("UPDATE enemies SET space = $3 WHERE game_id = $1 AND id = $2", [gameId, enemyId, space]);
  await openFight(client, moment, space, "enemies");
  // Holds the Soldiers that are passing through.
  await syncFights(client, moment);
}

export const raidHandlers: EventHandlers = {
  [RAIDER_RAID]: (context) => raid(context, (context.event.payload as { enemyId: string }).enemyId),
};
