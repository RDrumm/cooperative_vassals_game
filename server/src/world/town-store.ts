/**
 * What a town holds and refines (#504, design MH-25). Each town has a storage of a set size for each raw good, one
 * refining line each, and a general pool without a limit. Raw goods that come in fill their line's storage first and the
 * rest goes into the pool; a line takes from the pool whenever it has room, and works on one piece at a time. The piece
 * being refined is taken out of the storage. A disabled line takes nothing from the pool. All amounts are rows of `stores` at the town's space. Sending and asking
 * for goods is in `towns.ts`.
 */
import type pg from "pg";
import { TOWN_LIMIT, addGoods } from "./goods.ts";
import type { Good, GoodAmount } from "./goods.ts";
import type { SpaceId } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";
import { damageLevel } from "./units.ts";
import type { Moment } from "./units.ts";

/** The raw goods, one refining line each, in the order a view lists them, and what each is refined into. */
export const REFINES = {
  grain: "food",
  fish: "food",
  logs: "wood",
  stone: "cut_stone",
  ore: "metal",
} as const satisfies Partial<Record<Good, Good>>;
export type RawGood = keyof typeof REFINES;
export const RAW_GOODS = Object.keys(REFINES) as RawGood[];

export function isRawGood(value: unknown): value is RawGood {
  return (RAW_GOODS as unknown[]).includes(value);
}

/** The request settings besides never (0): game hours between two deliveries of a line (designer, 2026-12-30). */
export const REQUEST_HOURS: readonly number[] = [3, 6, 12, 24];

export const TOWN_REFINED = "town_refined";

const HOUR_MS = 60 * 60 * 1000;

/** Makes a town of a seat with its lines, all idle and set to the starting request. */
export async function createTown(
  client: pg.PoolClient,
  config: Ruleset,
  gameId: string,
  seat: number,
  space: SpaceId,
): Promise<void> {
  await client.query("INSERT INTO towns (game_id, space, seat) VALUES ($1, $2, $3)", [gameId, space, seat]);
  await client.query(
    `INSERT INTO town_lines (game_id, space, good, request_hours)
     SELECT $1, $2, good, $3 FROM unnest($4::text[]) AS good`,
    [gameId, space, config.town_request_start_hours, RAW_GOODS],
  );
}

/** What one kind of place at a town's space holds of a good. */
export async function townAmount(
  client: pg.PoolClient,
  gameId: string,
  kind: "town" | "refinery",
  space: SpaceId,
  good: Good,
): Promise<number> {
  const found = await client.query<{ amount: number }>(
    "SELECT amount FROM stores WHERE game_id = $1 AND place_kind = $2 AND place_id = $3 AND good = $4",
    [gameId, kind, space, good],
  );
  return found.rows[0]?.amount ?? 0;
}

/** Changes what a town holds by `change`, which is never more than is there. */
async function move(
  client: pg.PoolClient,
  gameId: string,
  kind: "town" | "refinery",
  space: SpaceId,
  good: Good,
  change: number,
): Promise<void> {
  if (change < 0) {
    await client.query(
      `UPDATE stores SET amount = amount + $5::integer
       WHERE game_id = $1 AND place_kind = $2 AND place_id = $3 AND good = $4`,
      [gameId, kind, space, good, change],
    );
  } else if (change > 0) {
    await addGoods(client, gameId, { kind, id: space }, good, change, TOWN_LIMIT);
  }
}

/** Fills a line's storage from the pool as far as there is room. */
async function refill({ gameId, config }: Moment, client: pg.PoolClient, space: SpaceId, good: RawGood): Promise<void> {
  const room = config.town_line_storage - (await townAmount(client, gameId, "refinery", space, good));
  const taken = Math.min(room, await townAmount(client, gameId, "town", space, good));
  if (taken > 0) {
    await move(client, gameId, "town", space, good, -taken);
    await move(client, gameId, "refinery", space, good, taken);
  }
}

/** Gives everything a line stores back to the pool. */
export async function emptyLine(client: pg.PoolClient, gameId: string, space: SpaceId, good: RawGood): Promise<void> {
  const stored = await townAmount(client, gameId, "refinery", space, good);
  if (stored > 0) {
    await move(client, gameId, "refinery", space, good, -stored);
    await move(client, gameId, "town", space, good, stored);
  }
}

/** The speed of a town's refining at a damage level: 1 is whole, 0 fully damaged. */
const townSpeed = (config: Ruleset, level: number): number =>
  Math.max(0, config.raid_damage_steps - level) / config.raid_damage_steps;

/**
 * Keeps the pieces a town is refining through a change of its damage (#507): what each still needs stretches or shrinks
 * with the speed, and at no speed it stands still. A repair to full speed starts the lines that could not start.
 */
export async function paceTown(
  client: pg.PoolClient,
  moment: Moment,
  space: SpaceId,
  before: number,
  after: number,
): Promise<void> {
  const { gameId, config, now, schedule } = moment;
  const pieces = await client.query<{ good: RawGood; done_at: string | null; left_ms: string | null }>(
    `SELECT good, done_at, left_ms FROM town_lines
     WHERE game_id = $1 AND space = $2 AND (done_at IS NOT NULL OR left_ms IS NOT NULL) ORDER BY good`,
    [gameId, space],
  );
  const speed = townSpeed(config, after);
  for (const piece of pieces.rows) {
    // At full speed.
    const left =
      piece.done_at === null ? Number(piece.left_ms) : (Number(piece.done_at) - now) * townSpeed(config, before);
    const doneAt = speed === 0 ? null : now + Math.ceil(left / speed);
    await client.query(
      "UPDATE town_lines SET done_at = $4, left_ms = $5 WHERE game_id = $1 AND space = $2 AND good = $3",
      [gameId, space, piece.good, doneAt, doneAt === null ? Math.ceil(left) : null],
    );
    await client.query(
      `DELETE FROM events WHERE game_id = $1 AND kind = $2 AND payload->>'space' = $3 AND payload->>'good' = $4`,
      [gameId, TOWN_REFINED, space, piece.good],
    );
    if (doneAt !== null) {
      await schedule(TOWN_REFINED, doneAt, { space, good: piece.good });
    }
  }
  // A repair lets the lines start that could not; after a raid the caller feeds them, once it has taken its share.
  if (after < before) {
    for (const good of RAW_GOODS) {
      await feedLine(client, moment, space, good);
    }
  }
}

/** Refills a line and, when it is idle and has a piece in storage, starts it on that piece. A disabled line does neither, and a fully damaged town starts nothing. */
export async function feedLine(client: pg.PoolClient, moment: Moment, space: SpaceId, good: RawGood): Promise<void> {
  const { gameId, config, now, schedule } = moment;
  const off = await client.query(
    "SELECT 1 FROM town_lines WHERE game_id = $1 AND space = $2 AND good = $3 AND disabled",
    [gameId, space, good],
  );
  if (off.rows.length > 0) {
    return;
  }
  await refill(moment, client, space, good);
  const speed = townSpeed(config, await damageLevel(client, gameId, space, "town"));
  if (speed === 0 || (await townAmount(client, gameId, "refinery", space, good)) === 0) {
    return;
  }
  const doneAt = now + Math.ceil((config.town_refine_hours * HOUR_MS) / speed);
  const started = await client.query(
    `UPDATE town_lines SET done_at = $4
     WHERE game_id = $1 AND space = $2 AND good = $3 AND done_at IS NULL AND left_ms IS NULL`,
    [gameId, space, good, doneAt],
  );
  if (started.rowCount === 0) {
    return;
  }
  await move(client, gameId, "refinery", space, good, -1);
  await schedule(TOWN_REFINED, doneAt, { space, good });
  await refill(moment, client, space, good);
}

/**
 * Takes goods into a town, as a Wagon delivers them: raw goods fill their line's storage first and the rest joins the
 * pool, as every other good does. Then the lines start on what they got.
 */
export async function receiveAtTown(
  client: pg.PoolClient,
  moment: Moment,
  space: SpaceId,
  goods: readonly GoodAmount[],
): Promise<void> {
  for (const { good, amount } of goods) {
    await move(client, moment.gameId, "town", space, good, amount);
    if (isRawGood(good)) {
      await feedLine(client, moment, space, good);
    }
  }
}
