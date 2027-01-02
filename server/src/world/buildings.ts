/**
 * Resource buildings and their build sites (#506, design MH-25): who may build where, the materials a site gets, the
 * building of it, what a finished building sends, and removal.
 *
 * A site is made when its job's Builder first sets off (`repairs.ts`). The hold sends it a Wagon with what it has of
 * what is missing then, and again every `site_wagon_interval_hours` from then while a Builder is on the job, leaving in
 * the hold what sites higher in the queue still miss. The Builder builds up to the share of the materials that has
 * arrived; what is left over time is worked out from `work_done_ms` and `counted_at` by `syncSites`, which
 * `syncRepairs` runs. Anything that takes goods from a site must run it first. A finished building stores nothing and
 * cannot be removed (#587): `building_output_interval_hours` after it is finished, and again every that long, it sends a
 * fixed amount of its raw good to its owner's nearest town.
 *
 * Every seat sees a site once a Builder has arrived, so only such a site refuses another seat anything.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { AppError } from "../errors.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { addGoods, inGoodsOrder, supplyCap } from "./goods.ts";
import type { Good, GoodAmount } from "./goods.ts";
import { isPassable } from "./mapgen.ts";
import type { MapTerrain } from "./mapgen.ts";
import { fastestRoute, routeTimeMs, wagonPace } from "./movement.ts";
import type { RoadCondition } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";
import { syncRepairs } from "./repairs.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { receiveAtTown } from "./town-store.ts";
import { noteSeenDeliveries } from "./sightings.ts";
import { damageLevel, loadRoadConditions, requireSpace } from "./units.ts";
import type { Moment } from "./units.ts";
import { sendWagon, turnHome } from "./wagons.ts";

export const BUILDING_KINDS = ["farm", "fishery", "lumber_camp", "quarry", "mine", "gold_mine"] as const;
export type BuildingKind = (typeof BUILDING_KINDS)[number];

export function isBuildingKind(value: unknown): value is BuildingKind {
  return (BUILDING_KINDS as readonly unknown[]).includes(value);
}

/** What a kind stands on (a farm: open ground; the others: that mark) and the raw good it makes. */
const KINDS = {
  farm: { mark: null, makes: "grain" },
  fishery: { mark: "fish", makes: "fish" },
  lumber_camp: { mark: "timber", makes: "logs" },
  quarry: { mark: "stone", makes: "stone" },
  mine: { mark: "ore", makes: "ore" },
  gold_mine: { mark: "gold", makes: "gold" },
} as const satisfies Record<BuildingKind, { mark: string | null; makes: Good }>;

/** The building that stands on each deposit mark. The client keeps a copy (golden `world_constants.json`). */
export function markBuildings(): Record<string, BuildingKind> {
  return Object.fromEntries(
    BUILDING_KINDS.flatMap((kind) => {
      const { mark } = KINDS[kind];
      return mark === null ? [] : [[mark, kind]];
    }),
  );
}

export const SITE_SUPPLY = "site_supply";
export const BUILD_DONE = "build_done";
export const BUILDING_OUTPUT = "building_output";

const HOUR_MS = 3_600_000;

export function buildCost(config: Pick<Ruleset, `build_cost_${BuildingKind}_wood`>, kind: BuildingKind): GoodAmount[] {
  return [{ good: "wood", amount: config[`build_cost_${kind}_wood`] }];
}

/** What a building sends each time, `level` raids damaged (#507): a share as large as what is left of it, rounded up. */
export function buildingOutput(
  config: Pick<Ruleset, "building_output_amount" | "raid_damage_steps">,
  kind: BuildingKind,
  level = 0,
): GoodAmount {
  const whole = Math.max(0, config.raid_damage_steps - level);
  return { good: KINDS[kind].makes, amount: Math.ceil((config.building_output_amount * whole) / config.raid_damage_steps) };
}

export const buildMs = (config: Pick<Ruleset, "building_build_hours">): number => config.building_build_hours * HOUR_MS;

/** How far a site can be built with what has arrived: the same share of the whole time. */
export function buildCapMs(
  config: Pick<Ruleset, "building_build_hours" | `build_cost_${BuildingKind}_wood`>,
  kind: BuildingKind,
  arrived: readonly GoodAmount[],
): number {
  const cost = buildCost(config, kind);
  const needed = cost.reduce((sum, each) => sum + each.amount, 0);
  const there = cost.reduce(
    (sum, each) => sum + Math.min(each.amount, arrived.find((one) => one.good === each.good)?.amount ?? 0),
    0,
  );
  return Math.floor((buildMs(config) * there) / needed);
}

interface Town {
  seat: number;
  space: SpaceId;
}

async function loadOwnedTowns(client: pg.PoolClient, gameId: string): Promise<Town[]> {
  const found = await client.query<Town>("SELECT seat, space FROM towns WHERE game_id = $1", [gameId]);
  return found.rows;
}

/** The fewest spaces in a straight line from `space` to any of `centres`; Infinity for none. */
function stepsFrom(map: WorldMap, centres: readonly Town[], space: SpaceId): number {
  return Math.min(...centres.map((centre) => map.distance(centre.space, space)));
}

/** The seat whose hold or town is nearest to `space`, or null with a tie between two seats: the space is nobody's. */
function nearestSeat(map: WorldMap, centres: readonly Town[], space: SpaceId): number | null {
  const steps = stepsFrom(map, centres, space);
  const seats = new Set(centres.filter((centre) => map.distance(centre.space, space) === steps).map(({ seat }) => seat));
  return seats.size === 1 ? ([...seats][0] as number) : null;
}

/** One seat's building range: every space that is its own to build from, in the map's order. */
export interface BuildArea {
  seat: number;
  spaces: SpaceId[];
}

/**
 * Where each seat's building range lies (#521), by the same setting and the same "the closer one's, with a tie nobody's"
 * as `placeRefusal`: the spaces within `build_range_hexes` of its hold or a town it owns that no other seat is as near
 * to, the capital left out. Spaces where nothing can be built (the holds and towns themselves) are inside too. By seat,
 * seats with no space left out. It rests on what every seat knows.
 */
export function buildAreas(
  config: Pick<Ruleset, "build_range_hexes">,
  map: WorldMap,
  towns: readonly Town[],
): BuildArea[] {
  const centres = [...map.places.holds, ...towns];
  const capital = new Set(map.places.capital);
  const areas = new Map<number, SpaceId[]>();
  for (const space of map.spaces) {
    if (capital.has(space) || stepsFrom(map, centres, space) > config.build_range_hexes) {
      continue;
    }
    const seat = nearestSeat(map, centres, space);
    if (seat !== null) {
      const spaces = areas.get(seat) ?? [];
      spaces.push(space);
      areas.set(seat, spaces);
    }
  }
  return [...areas].sort(([a], [b]) => a - b).map(([seat, spaces]) => ({ seat, spaces }));
}

/**
 * Why `seat` may not put a building of `kind` on `space`, or null. It rests on the map, the holds and who owns which
 * town, all of which every seat knows. What stands there already is the caller's to check.
 */
export function placeRefusal(
  config: Pick<Ruleset, "build_range_hexes">,
  map: WorldMap,
  towns: readonly Town[],
  seat: number,
  space: SpaceId,
  kind: BuildingKind,
): AppError | null {
  const { places } = map;
  if (
    places.capital.includes(space) ||
    places.market === space ||
    places.holds.some((hold) => hold.space === space) ||
    places.towns.some((town) => town.space === space) ||
    towns.some((town) => town.space === space)
  ) {
    return new AppError(409, "cannot_build_here", "Nothing can be built on that space.");
  }
  const mark = KINDS[kind].mark;
  if (mark === null ? map.terrain[space] !== "open" || map.deposits[space] !== undefined : map.deposits[space] !== mark) {
    return new AppError(409, "wrong_source", "That building cannot stand on that space.");
  }
  if (kind === "farm") {
    const beside = towns.filter((town) => map.distance(town.space, space) === 1);
    if (!beside.some((town) => town.seat === seat)) {
      return new AppError(409, "not_next_to_town", "A farm stands right next to one of your towns.");
    }
    // A space next to two seats' towns goes to nobody (designer, 2026-12-27).
    if (beside.some((town) => town.seat !== seat)) {
      return new AppError(409, "contested_space", "Another player's town is just as near to that space.");
    }
    return null;
  }
  const centres = [...places.holds, ...towns];
  if (stepsFrom(map, centres.filter((centre) => centre.seat === seat), space) > config.build_range_hexes) {
    return new AppError(409, "out_of_range", "That is too far from your hold and towns.");
  }
  // The space is the closer one's, and with a tie nobody's (designer, 2026-12-27).
  if (nearestSeat(map, centres, space) !== seat) {
    return new AppError(409, "contested_space", "Another player is just as near to that space.");
  }
  return null;
}

/**
 * Where the Builder and the Wagons stop for a building of `kind` on `space`, or null when the hold has no way there: the
 * space itself, or for a fishery the land space beside the water with the fastest Wagon trip from the hold (equal
 * trips: the first in the map's order).
 */
export function accessSpace(
  config: Ruleset,
  map: WorldMap,
  roads: readonly RoadCondition[],
  hold: SpaceId,
  space: SpaceId,
  kind: BuildingKind,
): SpaceId | null {
  if (kind !== "fishery") {
    return map.reachable(hold, space) ? space : null;
  }
  const pace = wagonPace(config);
  const banks = map
    .neighbours(space)
    .map(({ to }) => to)
    .filter((bank) => isPassable(map.terrain[bank] as MapTerrain) && map.reachable(hold, bank))
    .map((bank) => ({ bank, time: routeTimeMs(pace, map, roads, hold, bank) }))
    .sort((a, b) => a.time - b.time || map.indexOf(a.bank) - map.indexOf(b.bank));
  return banks[0]?.bank ?? null;
}

/** The seat's town with the fastest Wagon trip from `from` (equal trips: the first in the map's order), or null. */
function nearestTown(
  config: Ruleset,
  map: WorldMap,
  roads: readonly RoadCondition[],
  towns: readonly Town[],
  seat: number,
  from: SpaceId,
): SpaceId | null {
  const pace = wagonPace(config);
  const own = towns
    .filter((town) => town.seat === seat && map.reachable(from, town.space))
    .map(({ space }) => ({ space, time: routeTimeMs(pace, map, roads, from, space) }))
    .sort((a, b) => a.time - b.time || map.indexOf(a.space) - map.indexOf(b.space));
  return own[0]?.space ?? null;
}

/** What a player is shown before building. */
export interface BuildPreview {
  space: SpaceId;
  building: BuildingKind;
  /** Where the Builder and the Wagons stop: `space`, except for a fishery. */
  access: SpaceId;
  cost: GoodAmount[];
  makes: GoodAmount;
  /** The spaces the materials' Wagons go through, from the hold to `access`, both included. */
  materialsRoute: SpaceId[];
  /** The town its goods would go to now, or null with none in reach. */
  town: SpaceId | null;
  /** From `access` to `town`, both included; empty with no town. */
  productRoute: SpaceId[];
}

/**
 * Refuses what `seat` may not build, and says what it would be. The order of the checks: the space, the rules of the
 * place, what the seat already has there, what everyone sees there, and the way there.
 */
export async function checkBuild(
  client: pg.PoolClient,
  moment: Moment,
  seat: number,
  space: string,
  kind: unknown,
): Promise<BuildPreview> {
  const { gameId, config, map } = moment;
  if (!isBuildingKind(kind)) {
    throw new AppError(400, "bad_request", `building must be one of ${BUILDING_KINDS.join(", ")}.`);
  }
  requireSpace(map, space);
  const towns = await loadOwnedTowns(client, gameId);
  const refused = placeRefusal(config, map, towns, seat, space, kind);
  if (refused !== null) {
    throw refused;
  }
  // The seat's own first: a site nobody else sees is only its own.
  const own = await client.query(
    `SELECT 1 FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3
     UNION ALL SELECT 1 FROM build_jobs WHERE game_id = $1 AND seat = $2 AND space = $3 AND kind = 'build'`,
    [gameId, seat, space],
  );
  if (own.rows.length > 0) {
    throw new AppError(409, "already_queued", "You are already building there, or have built there.");
  }
  if (await isTaken(client, gameId, space)) {
    throw new AppError(409, "space_taken", "Something is built there already.");
  }
  const roads = await loadRoadConditions(client, gameId, map, config);
  const hold = map.holdForSeat(seat);
  const access = accessSpace(config, map, roads, hold, space, kind);
  if (access === null) {
    throw new AppError(400, "unreachable_space", "There is no way from your hold to that space.");
  }
  const pace = wagonPace(config);
  const route = (from: SpaceId, to: SpaceId): SpaceId[] =>
    from === to ? [from] : [...(fastestRoute(pace, map, roads, from, to)?.path ?? [])];
  const town = nearestTown(config, map, roads, towns, seat, access);
  return {
    space,
    building: kind,
    access,
    cost: buildCost(config, kind),
    makes: buildingOutput(config, kind),
    materialsRoute: route(hold, access),
    town,
    productRoute: town === null ? [] : route(access, town),
  };
}

/** Whether a site or building that every seat sees is on the space, `except` that seat's own when it is given. */
export async function isTaken(
  client: pg.PoolClient,
  gameId: string,
  space: SpaceId,
  except: number | null = null,
): Promise<boolean> {
  const found = await client.query(
    "SELECT 1 FROM buildings WHERE game_id = $1 AND space = $2 AND revealed AND seat IS DISTINCT FROM $3::integer",
    [gameId, space, except],
  );
  return found.rows.length > 0;
}

export interface Site {
  id: string;
  seat: number;
  kind: BuildingKind;
  access: SpaceId;
}

/** What has arrived at a site. */
async function arrivedAt(client: pg.PoolClient, gameId: string, siteId: string): Promise<GoodAmount[]> {
  const found = await client.query<GoodAmount>(
    "SELECT good, amount FROM stores WHERE game_id = $1 AND place_kind = 'site' AND place_id = $2",
    [gameId, siteId],
  );
  return found.rows;
}

/** What a site still needs: its cost less what has arrived and what is on the way to it. */
async function missingAt(client: pg.PoolClient, { gameId, config }: Moment, site: Site): Promise<GoodAmount[]> {
  const arrived = await arrivedAt(client, gameId, site.id);
  const coming = await client.query<GoodAmount>(
    `SELECT s.good, sum(s.amount)::integer AS amount FROM wagons w
       JOIN stores s ON s.game_id = w.game_id AND s.place_kind = 'wagon' AND s.place_id = w.id::text
     WHERE w.game_id = $1 AND w.site_id = $2 GROUP BY s.good`,
    [gameId, site.id],
  );
  const have = (rows: readonly GoodAmount[], good: Good): number => rows.find((row) => row.good === good)?.amount ?? 0;
  return buildCost(config, site.kind).map(({ good, amount }) => ({
    good,
    amount: Math.max(0, amount - have(arrived, good) - have(coming.rows, good)),
  }));
}

/** Delivers a site's materials into its store. */
export async function receiveAtSite(
  client: pg.PoolClient,
  gameId: string,
  siteId: string,
  cargo: readonly GoodAmount[],
): Promise<void> {
  for (const { good, amount } of cargo) {
    await addGoods(client, gameId, { kind: "site", id: siteId }, good, amount, 1_000_000_000);
  }
}

/**
 * Sends a site what the hold has of what it misses, in one Wagon, or nothing with none. What the sites higher in the
 * queue still miss stays in the hold for them: the started, unpaused ones that a Builder is on. One with no Builder gets
 * no Wagons, and holding goods for it could leave every Builder waiting at a site below it.
 */
export async function supplySite(client: pg.PoolClient, moment: Moment, site: Site): Promise<void> {
  const { gameId, map } = moment;
  const higher = await client.query<Site>(
    `SELECT o.id, o.seat, o.kind, o.access FROM buildings mine
       JOIN build_jobs m ON m.game_id = mine.game_id AND m.seat = mine.seat AND m.space = mine.space AND m.kind = 'build'
       JOIN build_jobs j ON j.game_id = m.game_id AND j.seat = m.seat AND j.kind = 'build' AND j.position < m.position
         AND j.started AND NOT j.paused AND EXISTS (SELECT 1 FROM builders b WHERE b.job_id = j.id)
       JOIN buildings o ON o.game_id = j.game_id AND o.seat = j.seat AND o.space = j.space AND NOT o.built
     WHERE mine.id = $1`,
    [site.id],
  );
  const reserved = new Map<Good, number>();
  for (const other of higher.rows) {
    for (const { good, amount } of await missingAt(client, moment, other)) {
      reserved.set(good, (reserved.get(good) ?? 0) + amount);
    }
  }
  const hold = map.holdForSeat(site.seat);
  const cargo: GoodAmount[] = [];
  for (const { good, amount } of await missingAt(client, moment, site)) {
    const held = await client.query<{ amount: number }>(
      "SELECT amount FROM stores WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3",
      [gameId, hold, good],
    );
    const sent = Math.min(amount, Math.max(0, (held.rows[0]?.amount ?? 0) - (reserved.get(good) ?? 0)));
    if (sent > 0) {
      await client.query(
        `UPDATE stores SET amount = amount - $4::integer
         WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3`,
        [gameId, hold, good, sent],
      );
      cargo.push({ good, amount: sent });
    }
  }
  if (cargo.length === 0) {
    return;
  }
  // A fishery's bank can be the hold itself, where there is no way to go.
  if (site.access === hold) {
    await receiveAtSite(client, gameId, site.id, cargo);
    return;
  }
  await sendWagon(client, moment, {
    id: randomUUID(), seat: site.seat, from: hold, to: site.access, cargo, siteId: site.id,
  });
}

async function cancelSiteEvents(client: pg.PoolClient, gameId: string, kind: string, siteId: string): Promise<void> {
  await client.query("DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'siteId' = $3", [
    gameId,
    kind,
    siteId,
  ]);
}

/**
 * The Builder of a build job is setting off: the site is made if it is not there, the first Wagon goes and the checks
 * are counted from now.
 */
export async function supplyFromNow(client: pg.PoolClient, moment: Moment, site: Site): Promise<void> {
  const { gameId, config, now, schedule } = moment;
  await cancelSiteEvents(client, gameId, SITE_SUPPLY, site.id);
  await schedule(SITE_SUPPLY, now + config.site_wagon_interval_hours * HOUR_MS, { siteId: site.id });
  await supplySite(client, moment, site);
}

/** The site of a build job, made if there is none; the way there is fixed from then on. */
export async function siteFor(
  client: pg.PoolClient,
  moment: Moment,
  job: { seat: number; space: SpaceId; building: BuildingKind },
): Promise<Site> {
  const { gameId, config, map } = moment;
  const { seat, space, building } = job;
  const found = await client.query<Site>(
    "SELECT id, seat, kind, access FROM buildings WHERE game_id = $1 AND seat = $2 AND space = $3",
    [gameId, seat, space],
  );
  const there = found.rows[0];
  if (there !== undefined) {
    return there;
  }
  const roads = await loadRoadConditions(client, gameId, map, config);
  const access = accessSpace(config, map, roads, map.holdForSeat(seat), space, building);
  if (access === null) {
    throw new Error(`No way to the site on ${space} of game ${gameId}`);
  }
  const made = await client.query<Site>(
    `INSERT INTO buildings (game_id, seat, kind, space, access) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, seat, kind, access`,
    [gameId, seat, building, space, access],
  );
  return made.rows[0] as Site;
}

/**
 * Removes a build site; a finished building cannot be removed. The Wagons on the way to it turn back with their cargo,
 * and what arrived goes home by Wagon. The caller has checked whose it is and takes its job off the queue.
 */
export async function demolish(client: pg.PoolClient, moment: Moment, siteId: string): Promise<void> {
  const { gameId, config, map } = moment;
  const found = await client.query<Site>(
    "SELECT id, seat, kind, access FROM buildings WHERE game_id = $1 AND id = $2 AND NOT built",
    [gameId, siteId],
  );
  const site = found.rows[0] as Site;
  await cancelSiteEvents(client, gameId, SITE_SUPPLY, site.id);
  await cancelSiteEvents(client, gameId, BUILD_DONE, site.id);
  const coming = await client.query<{ id: string }>("SELECT id FROM wagons WHERE game_id = $1 AND site_id = $2 ORDER BY id", [
    gameId,
    site.id,
  ]);
  for (const { id } of coming.rows) {
    await turnHome(client, moment, id);
  }
  const taken = await client.query<GoodAmount>(
    `DELETE FROM stores WHERE game_id = $1 AND place_kind = 'site' AND place_id = $2 RETURNING good, amount`,
    [gameId, site.id],
  );
  const cargo = inGoodsOrder(taken.rows.filter((row) => row.amount > 0));
  const hold = map.holdForSeat(site.seat);
  if (cargo.length > 0) {
    if (site.access === hold) {
      for (const { good, amount } of cargo) {
        await addGoods(client, gameId, { kind: "hold", id: hold }, good, amount, supplyCap(config, good));
      }
    } else {
      await sendWagon(client, moment, {
        id: randomUUID(), seat: site.seat, from: site.access, to: hold, cargo, fromSiteId: site.id,
      });
    }
  }
  await client.query("DELETE FROM buildings WHERE game_id = $1 AND id = $2", [gameId, site.id]);
}

interface SiteRow {
  id: string;
  seat: number;
  kind: BuildingKind;
  space: SpaceId;
  access: SpaceId;
  revealed: boolean;
  work_done_ms: string;
  counted_at: string | null;
  /** Its job, null when it has none. */
  job_id: string | null;
  /** A Builder is at the site, with or without a fight there. */
  there: boolean;
  /** And no fight stops it. */
  able: boolean;
}

/** Credits the work done since the last call, shows a site its Builder has reached, and finishes what is built. */
export async function syncSites(client: pg.PoolClient, moment: Moment): Promise<void> {
  const { gameId, config, map, now, schedule } = moment;
  const sites = await client.query<SiteRow>(
    `SELECT s.id, s.seat, s.kind, s.space, s.access, s.revealed, s.work_done_ms, s.counted_at, j.id AS job_id,
       b.slot IS NOT NULL AS there,
       b.slot IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM fights f WHERE f.game_id = s.game_id AND f.space = s.access) AS able
     FROM buildings s
     LEFT JOIN build_jobs j ON j.game_id = s.game_id AND j.seat = s.seat AND j.space = s.space AND j.kind = 'build'
     LEFT JOIN builders b ON b.job_id = j.id AND b.state = 'working' AND b.space = s.access
     WHERE s.game_id = $1 AND NOT s.built ORDER BY s.seat, s.space`,
    [gameId],
  );
  for (const site of sites.rows) {
    if (site.there && !site.revealed) {
      // Another seat's Builder got there first. Only a change of towns can bring two seats to one space.
      if (await isTaken(client, gameId, site.space)) {
        await client.query("DELETE FROM build_jobs WHERE id = $1", [site.job_id]);
        await demolish(client, moment, site.id);
        continue;
      }
      await client.query("UPDATE buildings SET revealed = true WHERE id = $1", [site.id]);
    }
    const before = Number(site.work_done_ms);
    const since = site.counted_at === null ? null : Number(site.counted_at);
    const cap = buildCapMs(config, site.kind, await arrivedAt(client, gameId, site.id));
    // Never less than was done: goods taken from a site do not undo what is built.
    const done = since === null ? before : Math.max(before, Math.min(cap, before + (now - since)));
    if (done >= buildMs(config)) {
      await client.query("UPDATE buildings SET built = true, work_done_ms = $2, counted_at = NULL WHERE id = $1", [
        site.id,
        done,
      ]);
      await client.query("DELETE FROM stores WHERE game_id = $1 AND place_kind = 'site' AND place_id = $2", [
        gameId,
        site.id,
      ]);
      await cancelSiteEvents(client, gameId, SITE_SUPPLY, site.id);
      await cancelSiteEvents(client, gameId, BUILD_DONE, site.id);
      await client.query("DELETE FROM build_jobs WHERE id = $1", [site.job_id]);
      await startOutput(config, now, schedule, site.id);
      // Its space is in the owner's vision from now on.
      await noteSeenDeliveries(client, gameId, config, map);
      continue;
    }
    const counting = site.able && done < cap;
    if (!counting && since === null) {
      continue;
    }
    await client.query("UPDATE buildings SET work_done_ms = $2, counted_at = $3 WHERE id = $1", [
      site.id,
      done,
      counting ? now : null,
    ]);
    await cancelSiteEvents(client, gameId, BUILD_DONE, site.id);
    if (counting) {
      await schedule(BUILD_DONE, now + (cap - done), { siteId: site.id });
    }
  }
}

/** Queues a building's next Wagon, one interval from `now`: when it is finished, and at each of its own moments. */
async function startOutput(
  config: Pick<Ruleset, "building_output_interval_hours">,
  now: number,
  schedule: Moment["schedule"],
  siteId: string,
): Promise<void> {
  await schedule(BUILDING_OUTPUT, now + config.building_output_interval_hours * HOUR_MS, { siteId });
}

/** Sends a finished building's goods to its owner's nearest town; false with no town in reach or nothing made. */
async function sendProduce(client: pg.PoolClient, moment: Moment, site: Site & { space: SpaceId }): Promise<boolean> {
  const { gameId, config, map } = moment;
  const towns = await loadOwnedTowns(client, gameId);
  const roads = await loadRoadConditions(client, gameId, map, config);
  const town = nearestTown(config, map, roads, towns, site.seat, site.access);
  if (town === null) {
    return false;
  }
  const made = buildingOutput(config, site.kind, await damageLevel(client, gameId, site.space, "building"));
  if (made.amount === 0) {
    return false;
  }
  const cargo = [made];
  // A fishery's bank can be the town itself.
  if (town === site.access) {
    await receiveAtTown(client, moment, town, cargo);
  } else {
    await sendWagon(client, moment, {
      id: randomUUID(), seat: site.seat, from: site.access, to: town, cargo, fromSiteId: site.id,
    });
  }
  return true;
}

/** A building's own moment: the next one is queued whether or not anything can be sent now. */
async function onBuildingOutput(context: EventContext): Promise<{ sent: boolean }> {
  const { client, gameId, config, map, now, schedule } = context;
  const { siteId } = context.event.payload as { siteId: string };
  const found = await client.query<Site & { space: SpaceId }>(
    "SELECT id, seat, kind, access, space FROM buildings WHERE game_id = $1 AND id = $2 AND built",
    [gameId, siteId],
  );
  const site = found.rows[0];
  if (site === undefined) {
    return { sent: false };
  }
  await startOutput(config, now, schedule, siteId);
  return { sent: await sendProduce(client, { gameId, config, map, now, schedule }, site) };
}

/**
 * Gives a seat its starting farm (rule 9 of the resource outline): finished, on the first space in the map's order that
 * the seat may put a farm on. A generated map always has one; a hand-made map may not.
 */
export async function placeStartingFarm(
  client: pg.PoolClient,
  config: Ruleset,
  map: WorldMap,
  gameId: string,
  seat: number,
  schedule: Moment["schedule"],
): Promise<void> {
  const towns = await loadOwnedTowns(client, gameId);
  const space = map.spaces.find(
    (each) =>
      placeRefusal(config, map, towns, seat, each, "farm") === null && map.reachable(map.holdForSeat(seat), each),
  );
  if (space !== undefined) {
    const made = await client.query<{ id: string }>(
      `INSERT INTO buildings (game_id, seat, kind, space, access, built, revealed)
       VALUES ($1, $2, 'farm', $3, $3, true, true) RETURNING id`,
      [gameId, seat, space],
    );
    // The game's start is when it was finished.
    await startOutput(config, 0, schedule, (made.rows[0] as { id: string }).id);
  }
}

/** A site has been built as far as it was counted to: the sync finishes it or stops the count. */
async function onBuildDone({ client, gameId, config, map, now, schedule }: EventContext): Promise<null> {
  await syncRepairs(client, { gameId, config, map, now, schedule });
  return null;
}

/**
 * A site's own check: the hold sends what it can of what is missing. With no Builder on the job, one lost or one not
 * yet taken again, the checks end; the next Builder to set off starts them again.
 */
async function onSiteSupply(context: EventContext): Promise<null> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  const { siteId } = context.event.payload as { siteId: string };
  const found = await client.query<Site>(
    `SELECT s.id, s.seat, s.kind, s.access FROM buildings s
       JOIN build_jobs j ON j.game_id = s.game_id AND j.seat = s.seat AND j.space = s.space AND j.kind = 'build'
     WHERE s.game_id = $1 AND s.id = $2 AND EXISTS (SELECT 1 FROM builders b WHERE b.job_id = j.id)`,
    [gameId, siteId],
  );
  const site = found.rows[0];
  if (site !== undefined) {
    await schedule(SITE_SUPPLY, now + config.site_wagon_interval_hours * HOUR_MS, { siteId });
    await supplySite(client, moment, site);
    await syncRepairs(client, moment);
  }
  return null;
}

export const buildingHandlers: EventHandlers = {
  [BUILD_DONE]: onBuildDone,
  [SITE_SUPPLY]: onSiteSupply,
  [BUILDING_OUTPUT]: onBuildingOutput,
};
