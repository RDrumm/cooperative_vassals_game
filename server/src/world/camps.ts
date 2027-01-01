/**
 * Raider camps and their ruins (design MH-06, #573). On a rhythm a raider left alone becomes a camp: not fighting, on no
 * space any seat has at full intel, and where a camp may form, which is where a raider may be but no nearer than
 * `camp_range_hexes` to a hold, an owned town or another camp, or `ruin_range_hexes` to ruins. No raider appears that
 * near a camp or ruins: a pick there goes elsewhere, and near a camp it also gives the camp a unit (`enemies.ts`).
 *
 * Nothing here reaches a player: no view reads the `camps` table, and no player command depends on it. Camps form and
 * grow only inside the raider batch (`enemies.ts`), so they move no revision at a time of their own.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { raiderBan, raiderSpaces, removeEnemy, seatHolds, loadCoverSources } from "./enemies.ts";
import type { RaiderMoment } from "./enemies.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { FULL_INTEL, intelGround, intelLevelAt } from "./intel.ts";
import type { RandomSource } from "./rng.ts";
import type { Ruleset } from "./ruleset.ts";
import { requireSpace } from "./units.ts";

const HOUR_MS = 3_600_000;

export interface Camp {
  id: string;
  space: SpaceId;
  trolls: number;
  warriors: number;
  /** Ruins: permanent, and without units. */
  ruined: boolean;
}

/** The camps and ruins of a game, by space as the database sorts it; a draw among them sorts them by the map. */
export async function loadCamps(db: pg.Pool | pg.PoolClient, gameId: string): Promise<Camp[]> {
  const found = await db.query<Camp>(
    "SELECT id, space, trolls, warriors, ruined FROM camps WHERE game_id = $1 ORDER BY space",
    [gameId],
  );
  return found.rows;
}

type Ranges = Pick<Ruleset, "camp_range_hexes" | "ruin_range_hexes">;

/** Whether a camp or ruins keep raiders off a space. */
export function keptClear(map: WorldMap, config: Ranges, camps: readonly Camp[], space: SpaceId): boolean {
  return camps.some(
    (camp) => map.distance(camp.space, space) <= (camp.ruined ? config.ruin_range_hexes : config.camp_range_hexes),
  );
}

/** What a new camp keeps away from. */
export interface CampGround {
  /** The holds of the game's seats. */
  holds: readonly SpaceId[];
  /** The owned towns. */
  towns: readonly SpaceId[];
  camps: readonly Camp[];
}

/** Whether a camp may form on a space. */
export function campMayForm(map: WorldMap, config: Ranges, ground: CampGround, space: SpaceId): boolean {
  return (
    raiderBan(map, ground.holds, space) === null &&
    !keptClear(map, config, ground.camps, space) &&
    [...ground.holds, ...ground.towns].every((place) => map.distance(place, space) > config.camp_range_hexes)
  );
}

/**
 * The camps due at a batch time: one every `camp_interval_hours` for every `camp_interval_players` seats, spread evenly
 * over the batches (designer, 2026-12-31), so 4 seats get one every 2 days and 8 seats one a day.
 */
export function campsDue(
  config: Pick<Ruleset, "camp_interval_hours" | "camp_interval_players" | "raider_batch_hours">,
  seats: number,
  now: number,
): number {
  const interval = config.camp_interval_hours * config.camp_interval_players * HOUR_MS;
  const by = (time: number): number => Math.floor((time * seats) / interval);
  return by(now) - by(now - config.raider_batch_hours * HOUR_MS);
}

/**
 * Gives one unit to the nearest camp in range of a space that has room, a random one of equally near ones (designer,
 * 2026-12-31): a troll while it has fewer than `camp_trolls`, else a warrior. Ruins near the space change nothing.
 * Does nothing when no camp in range has room. `camps` is updated as the rows are.
 */
export async function feedCamp(
  client: pg.PoolClient,
  { gameId, config, map, rng }: { gameId: string; config: Ruleset; map: WorldMap; rng: RandomSource },
  camps: readonly Camp[],
  space: SpaceId,
): Promise<void> {
  const inRange = camps.filter(
    (camp) =>
      !camp.ruined &&
      camp.trolls + camp.warriors < config.camp_max_units &&
      map.distance(camp.space, space) <= config.camp_range_hexes,
  );
  const least = Math.min(...inRange.map((camp) => map.distance(camp.space, space)));
  // In the map's order, so the same draw picks the same camp, however the database sorts.
  const nearest = inRange
    .filter((camp) => map.distance(camp.space, space) === least)
    .sort((a, b) => map.indexOf(a.space) - map.indexOf(b.space));
  const camp = nearest[nearest.length > 1 ? rng.nextInt(nearest.length) : 0];
  if (camp === undefined) {
    return;
  }
  if (camp.trolls < config.camp_trolls) {
    camp.trolls += 1;
  } else {
    camp.warriors += 1;
  }
  await client.query("UPDATE camps SET trolls = $3, warriors = $4 WHERE game_id = $1 AND id = $2", [
    gameId,
    camp.id,
    camp.trolls,
    camp.warriors,
  ]);
}

async function ownedTowns(client: pg.PoolClient, gameId: string): Promise<SpaceId[]> {
  const towns = await client.query<{ space: SpaceId }>("SELECT space FROM towns WHERE game_id = $1", [gameId]);
  return towns.rows.map((row) => row.space);
}

async function insertCamp(
  client: pg.PoolClient,
  gameId: string,
  { space, trolls, warriors }: Pick<Camp, "space" | "trolls" | "warriors">,
  id?: string,
): Promise<Camp> {
  const created = await client.query<Camp>(
    `INSERT INTO camps (game_id, id, space, trolls, warriors)
     VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), $3, $4, $5) RETURNING id, space, trolls, warriors, ruined`,
    [gameId, id ?? null, space, trolls, warriors],
  );
  return created.rows[0] as Camp;
}

/**
 * Turns up to `due` raiders into empty camps, each drawn from those left alone, rough ground counting
 * `camp_rough_weight` times. With none left alone no camp forms, and it is not owed later.
 */
export async function formCamps(moment: RaiderMoment & { rng: RandomSource }, due: number): Promise<void> {
  const { client, gameId, config, map, rng } = moment;
  const ground = {
    holds: await seatHolds(client, gameId, map),
    towns: await ownedTowns(client, gameId),
    camps: await loadCamps(client, gameId),
  };
  const { intel, now } = await loadCoverSources(client, moment);
  const scouted = new Set(
    intel
      .filter((state) => intelLevelAt(config, intelGround(map, state.space), state, now) === FULL_INTEL)
      .map((state) => state.space),
  );
  const fights = await client.query<{ space: SpaceId }>("SELECT space FROM fights WHERE game_id = $1", [gameId]);
  const fighting = new Set(fights.rows.map((row) => row.space));
  const raiders = await client.query<{ id: string; space: SpaceId }>(
    "SELECT id, space FROM enemies WHERE game_id = $1 AND kind = 'raider'",
    [gameId],
  );
  // In the map's order, so the same draws always pick the same raiders.
  const alone = raiders.rows
    .filter(({ space }) => !scouted.has(space) && !fighting.has(space))
    .sort((a, b) => map.indexOf(a.space) - map.indexOf(b.space));
  const weight = (space: SpaceId): number => (map.groundOf(space) === "rough" ? config.camp_rough_weight : 1);
  for (let formed = 0; formed < due; formed += 1) {
    const open = alone.filter(({ space }) => campMayForm(map, config, ground, space));
    if (open.length === 0) {
      return;
    }
    let left = rng.nextInt(open.reduce((sum, { space }) => sum + weight(space), 0));
    const chosen = open.find(({ space }) => (left -= weight(space)) < 0) as { id: string; space: SpaceId };
    await removeEnemy(client, gameId, chosen.id);
    ground.camps.push(await insertCamp(client, gameId, { space: chosen.space, trolls: 0, warriors: 0 }));
  }
}

/**
 * Makes a camp of the caller's choosing (QA), inside a transaction that holds the game lock. The places a camp may not
 * form, and a space with a raider, are refused.
 */
export async function createCamp(
  { client, gameId, config, map }: RaiderMoment,
  camp: Pick<Camp, "space" | "trolls" | "warriors">,
  id?: string,
): Promise<string> {
  const { space, trolls, warriors } = camp;
  requireSpace(map, space);
  if (trolls > config.camp_trolls || trolls + warriors > config.camp_max_units) {
    throw new AppError(
      400,
      "invalid_camp",
      `A camp has at most ${String(config.camp_max_units)} units, ${String(config.camp_trolls)} of them trolls.`,
    );
  }
  const ground = {
    holds: await seatHolds(client, gameId, map),
    towns: await ownedTowns(client, gameId),
    camps: await loadCamps(client, gameId),
  };
  if (!campMayForm(map, config, ground, space)) {
    throw new AppError(400, "no_camp_here", "No camp may form on that space.");
  }
  if ((await raiderSpaces(client, gameId)).has(space)) {
    throw new AppError(409, "space_has_raider", "That space has a raider.");
  }
  return (await insertCamp(client, gameId, camp, id)).id;
}

/** Turns a standing camp into ruins, as its destruction will (#575). Call under the game lock. */
export async function ruinCamp(client: pg.PoolClient, gameId: string, id: string): Promise<void> {
  const ruined = await client.query(
    "UPDATE camps SET ruined = true, trolls = 0, warriors = 0 WHERE game_id = $1 AND id = $2 AND NOT ruined",
    [gameId, id],
  );
  if (ruined.rowCount === 0) {
    throw new AppError(404, "camp_not_found", "That camp is not standing in this game.");
  }
}
