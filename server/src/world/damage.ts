/**
 * What a raid does to a space (design MH-15, #507): everything on it is damaged or robbed. A road is fully damaged at
 * once; a claimed town and a finished building take `raid_damage_steps` raids; a town and a build site lose
 * `raid_take_percent` of each stored good, rounded up, and their owner gets a `raid` entry in `losses`. A finished
 * building stores nothing and a site is never damaged. The hold's supply, Wagons, a piece a town is refining and
 * unclaimed towns are not touched, nor anything in the King's land.
 *
 * Nothing here needs a raider, and protection is the caller's to look at (`raids.ts`).
 */
import type pg from "pg";
import { inKingsLand } from "./enemies.ts";
import type { SpaceId } from "./game-map.ts";
import { inGoodsOrder } from "./goods.ts";
import type { Good, GoodAmount } from "./goods.ts";
import { syncRepairs } from "./repairs.ts";
import { RAW_GOODS, feedLine, paceTown } from "./town-store.ts";
import type { Moment } from "./units.ts";

export type DamageKind = "road" | "town" | "building";

/** What a raid did to one thing on a space. */
export type Hit = {
  kind: DamageKind | "site";
  /** The owner; null for a road. */
  seat: number | null;
  /** How damaged it is now, when this raid damaged it; null when it did not. */
  level: number | null;
  taken: { good: Good; amount: number }[];
};

/** One thing on a space a raid can reach, whether or not there is anything left to do to it. */
export interface Thing {
  space: SpaceId;
  kind: Hit["kind"];
  seat: number | null;
  /** The raids it has taken. */
  level: number;
  stores: boolean;
  /** Where else patrol and intel protect it: a fishery's bank. */
  bank: SpaceId | null;
}

/** Every road, town, building and site of the game that is on the map or holds goods. */
export async function loadThings(client: pg.PoolClient, { gameId, map }: Moment): Promise<Thing[]> {
  const found = await client.query<{
    space: SpaceId;
    kind: "town" | "building" | "site";
    seat: number;
    level: number;
    stores: boolean;
    bank: SpaceId | null;
  }>(
    `SELECT t.space, 'town' AS kind, t.seat, COALESCE(d.level, 0) AS level, EXISTS (
         SELECT 1 FROM stores s WHERE s.game_id = t.game_id AND s.place_kind IN ('town', 'refinery')
           AND s.place_id = t.space AND s.amount > 0) AS stores, NULL AS bank
       FROM towns t LEFT JOIN space_damage d ON d.game_id = t.game_id AND d.space = t.space AND d.kind = 'town'
       WHERE t.game_id = $1
     UNION ALL
     SELECT b.space, CASE WHEN b.built THEN 'building' ELSE 'site' END, b.seat, COALESCE(d.level, 0), EXISTS (
         SELECT 1 FROM stores s WHERE s.game_id = b.game_id AND s.place_kind = 'site' AND s.place_id = b.id::text
           AND s.amount > 0), NULLIF(b.access, b.space)
       FROM buildings b LEFT JOIN space_damage d
         ON d.game_id = b.game_id AND d.space = b.space AND d.kind = 'building' AND b.built
       WHERE b.game_id = $1 AND (b.revealed OR EXISTS (
         SELECT 1 FROM stores s WHERE s.game_id = b.game_id AND s.place_kind = 'site' AND s.place_id = b.id::text
           AND s.amount > 0))
     ORDER BY 1, 2, 3`,
    [gameId],
  );
  const roads = await client.query<{ space: SpaceId }>(
    "SELECT space FROM space_damage WHERE game_id = $1 AND kind = 'road'",
    [gameId],
  );
  const broken = new Set(roads.rows.map((row) => row.space));
  const things: Thing[] = map.spaces
    .filter((space) => map.hasRoad(space))
    .map((space) => ({ space, kind: "road", seat: null, level: broken.has(space) ? 1 : 0, stores: false, bank: null }));
  // The query leaves out a site nobody else sees yet with nothing in it, so its bank protects nothing.
  return [...things, ...found.rows];
}

/** Whether a raid has anything to do to the thing. */
export function canBeHit(config: Moment["config"], thing: Thing): boolean {
  const steps = thing.kind === "road" ? 1 : thing.kind === "site" ? 0 : config.raid_damage_steps;
  return thing.level < steps || thing.stores;
}

/**
 * Takes the raid's portion out of a place's stores and says what went, a good at a time. A town's good is rounded once
 * over its pool and line storage together (designer, 2026-12-31), and comes out of the pool first.
 */
async function takeFrom(
  client: pg.PoolClient,
  { gameId, config }: Moment,
  placeKinds: readonly string[],
  placeId: string,
): Promise<GoodAmount[]> {
  const taken = await client.query<{ good: Good; amount: number }>(
    `WITH held AS (
       SELECT place_kind, good, amount, sum(amount) OVER (PARTITION BY good) AS total,
         sum(amount) OVER (PARTITION BY good ORDER BY place_kind = 'refinery') - amount AS ahead
       FROM stores WHERE game_id = $1 AND place_kind = ANY($2::text[]) AND place_id = $3 AND amount > 0
     ), portion AS (
       SELECT place_kind, good,
         LEAST(amount, GREATEST((total * $4 + 99) / 100 - ahead, 0))::integer AS amount
       FROM held
     ), gone AS (
       UPDATE stores s SET amount = s.amount - p.amount FROM portion p
       WHERE s.game_id = $1 AND s.place_kind = p.place_kind AND s.place_id = $3 AND s.good = p.good
     )
     SELECT good, sum(amount)::integer AS amount FROM portion WHERE amount > 0 GROUP BY good`,
    [gameId, placeKinds, placeId, config.raid_take_percent],
  );
  return inGoodsOrder(taken.rows);
}

/** Tells the owner, and nobody else, what was taken. */
async function noteTaken(
  client: pg.PoolClient,
  { gameId, now }: Moment,
  seat: number,
  space: SpaceId,
  robbed: "town" | "site",
  taken: readonly GoodAmount[],
): Promise<void> {
  if (taken.length === 0) {
    return;
  }
  await client.query(
    `INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, cargo, robbed)
     VALUES ($1, $2, gen_random_uuid(), 'raid', $3, $4, $5, $6)`,
    [gameId, seat, space, now, JSON.stringify(taken), robbed],
  );
}

/** One raid's worth of damage to a road, town or building; the progress of a repair on it stays. */
async function mark(
  client: pg.PoolClient,
  { gameId, now }: Moment,
  space: SpaceId,
  kind: DamageKind,
): Promise<void> {
  await client.query(
    `INSERT INTO space_damage AS d (game_id, space, kind, damaged_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (game_id, space, kind) DO UPDATE SET level = d.level + 1`,
    [gameId, space, kind, now],
  );
}

/**
 * Damages and robs everything on the space, as one raid does, and says what was hit; an empty list when there was
 * nothing to do.
 */
export async function damageSpace(client: pg.PoolClient, moment: Moment, space: SpaceId): Promise<Hit[]> {
  const { gameId, config, map } = moment;
  if (inKingsLand(map, space)) {
    return [];
  }
  // Credits the work done on a site with what is there, before any of it goes.
  await syncRepairs(client, moment);
  const hits: Hit[] = [];
  const things = (await loadThings(client, moment)).filter((thing) => thing.space === space);
  for (const thing of things.filter((each) => canBeHit(config, each))) {
    const { kind, seat } = thing;
    let level: number | null = null;
    if (kind !== "site" && thing.level < (kind === "road" ? 1 : config.raid_damage_steps)) {
      await mark(client, moment, space, kind);
      level = thing.level + 1;
    }
    let taken: GoodAmount[] = [];
    if (kind === "town") {
      if (level !== null) {
        await paceTown(client, moment, space, thing.level, level);
      }
      taken = await takeFrom(client, moment, ["town", "refinery"], space);
      await noteTaken(client, moment, seat as number, space, "town", taken);
      // A line with room again takes from the pool.
      for (const good of RAW_GOODS) {
        await feedLine(client, moment, space, good);
      }
    } else if (kind === "site") {
      const site = await client.query<{ id: string }>(
        "SELECT id FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3 AND NOT built",
        [gameId, seat, space],
      );
      for (const { id } of site.rows) {
        taken = await takeFrom(client, moment, ["site"], id);
        await noteTaken(client, moment, seat as number, space, "site", taken);
      }
    }
    if (level !== null || taken.length > 0) {
      hits.push({ kind, seat, level, taken });
    }
  }
  if (hits.length > 0) {
    // A Builder working beside it takes it up, and a site that lost materials stops where they no longer reach.
    await syncRepairs(client, moment);
  }
  return hits;
}
