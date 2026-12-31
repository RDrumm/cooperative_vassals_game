/**
 * The towns' clock and the two town commands (#504, design MH-25). Every `town_wagon_interval_hours`, the same moments
 * for every town, each town sends what is in its pool to its owner's hold in one Wagon, and
 * each line whose request is due brings `town_request_amount` of its good from the hold, never more than it has room
 * for, counting what is already on the way. A hold with too little shares it evenly among the towns asking. A town's
 * population makes gold into its pool. All of it goes on for empty and frozen seats too. The owner sets how often each
 * line asks and can disable it; neither needs a bearer. A disabled line gives its storage to the pool, takes nothing from
 * it and asks for nothing.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { sendProduce } from "./buildings.ts";
import { scheduleEvent } from "./game.ts";
import type { SpaceId, WorldMap } from "./game-map.ts";
import { TOWN_LIMIT, addGoods, inGoodsOrder } from "./goods.ts";
import type { GoodAmount } from "./goods.ts";
import type { Ruleset } from "./ruleset.ts";
import { holdsSeat, requireNotFrozen } from "./seat-access.ts";
import { runCommand } from "./settle.ts";
import type { CommandContext, EventContext, EventHandlers, WorldDeps } from "./settle.ts";
import { RAW_GOODS, REQUEST_HOURS, TOWN_REFINED, REFINES, emptyLine, feedLine, isRawGood, townAmount } from "./town-store.ts";
import type { RawGood } from "./town-store.ts";
import type { Moment } from "./units.ts";
import { sendWagon } from "./wagons.ts";

export const TOWN_CLOCK = "town_clock";
export const TOWN_GOLD = "town_gold";

const HOUR_MS = 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A request setting as the client offers it: hours between deliveries, and how many pieces that makes a day. */
export interface RequestChoice {
  hours: number;
  perDay: number;
}

export function requestChoices(config: Pick<Ruleset, "town_request_amount">): RequestChoice[] {
  return REQUEST_HOURS.map((hours) => ({ hours, perDay: (config.town_request_amount * 24) / hours }));
}

/**
 * Shares `available` pieces among claims that each want some: evenly, a claim that wants less than its share leaving
 * the rest to the others, and the pieces left over going one each in the order the claims are given.
 */
export function shareEvenly(available: number, wanted: readonly number[]): number[] {
  const given = wanted.map(() => 0);
  let left = available;
  for (;;) {
    const open = wanted.map((want, index) => want - (given[index] as number)).filter((short) => short > 0).length;
    if (left === 0 || open === 0) {
      return given;
    }
    const share = Math.max(1, Math.floor(left / open));
    for (const [index, want] of wanted.entries()) {
      const more = Math.min(share, want - (given[index] as number), left);
      given[index] = (given[index] as number) + more;
      left -= more;
    }
  }
}

interface Town {
  seat: number;
  space: SpaceId;
}

/** Every town of the game, in map order: the order in which a hold's leftovers go. */
async function loadTowns(client: pg.PoolClient, gameId: string, map: WorldMap): Promise<Town[]> {
  const found = await client.query<Town>("SELECT seat, space FROM towns WHERE game_id = $1", [gameId]);
  const order = new Map(map.spaces.map((space, index) => [space, index]));
  return found.rows.sort((a, b) => (order.get(a.space) ?? 0) - (order.get(b.space) ?? 0));
}

/** Sends everything in a town's pool to the hold. Nothing there sends no Wagon. */
async function sendSurplus(client: pg.PoolClient, moment: Moment, { seat, space }: Town): Promise<boolean> {
  const taken = await client.query<GoodAmount>(
    `WITH taken AS (
       DELETE FROM stores WHERE game_id = $1 AND place_kind = 'town' AND place_id = $2 RETURNING good, amount
     )
     SELECT good, amount FROM taken WHERE amount > 0`,
    [moment.gameId, space],
  );
  if (taken.rows.length === 0) {
    return false;
  }
  const cargo = inGoodsOrder(taken.rows);
  await sendWagon(client, moment, { id: randomUUID(), seat, from: space, to: moment.map.holdForSeat(seat), cargo });
  return true;
}

/** How many more of a raw good a line can take: its storage less what is in it and what is on the way to the town. */
async function roomFor(client: pg.PoolClient, moment: Moment, space: SpaceId, good: RawGood): Promise<number> {
  const { gameId, config } = moment;
  const coming = await client.query<{ amount: number }>(
    `SELECT COALESCE(sum(s.amount), 0)::integer AS amount FROM wagons w
       JOIN stores s ON s.game_id = w.game_id AND s.place_kind = 'wagon' AND s.place_id = w.id::text
     WHERE w.game_id = $1 AND w.destination = $2 AND w.site_id IS NULL AND s.good = $3`,
    [gameId, space, good],
  );
  const stored = await townAmount(client, gameId, "refinery", space, good);
  return Math.max(0, config.town_line_storage - stored - (coming.rows[0]?.amount ?? 0));
}

/** Brings what a seat's towns ask for now from its hold, one Wagon to a town. */
async function sendRequests(
  client: pg.PoolClient,
  moment: Moment,
  seat: number,
  towns: readonly Town[],
): Promise<number> {
  const { gameId, config, map, now } = moment;
  const hold = map.holdForSeat(seat);
  const cargoes = towns.map((): GoodAmount[] => []);
  // One read each for what the hold has and how the lines are set: most moments have little or nothing to bring.
  const held = await client.query<{ good: RawGood; amount: number }>(
    `SELECT good, amount FROM stores
     WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = ANY($3::text[]) AND amount > 0`,
    [gameId, hold, RAW_GOODS],
  );
  const set = await client.query<{ space: SpaceId; good: RawGood; request_hours: number }>(
    "SELECT space, good, request_hours FROM town_lines WHERE game_id = $1 AND space = ANY($2::text[]) AND NOT disabled",
    [gameId, towns.map((town) => town.space)],
  );
  for (const good of RAW_GOODS) {
    const available = held.rows.find((row) => row.good === good)?.amount ?? 0;
    if (available === 0) {
      continue;
    }
    const wanted: number[] = [];
    for (const { space } of towns) {
      const hours = set.rows.find((row) => row.space === space && row.good === good)?.request_hours ?? 0;
      const due = hours > 0 && now % (hours * HOUR_MS) === 0;
      wanted.push(due ? Math.min(config.town_request_amount, await roomFor(client, moment, space, good)) : 0);
    }
    const shares = shareEvenly(available, wanted);
    const total = shares.reduce((sum, share) => sum + share, 0);
    if (total === 0) {
      continue;
    }
    await client.query(
      `UPDATE stores SET amount = amount - $4::integer
       WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3`,
      [gameId, hold, good, total],
    );
    for (const [index, share] of shares.entries()) {
      if (share > 0) {
        cargoes[index]?.push({ good, amount: share });
      }
    }
  }
  let sent = 0;
  for (const [index, { space }] of towns.entries()) {
    const cargo = cargoes[index] as GoodAmount[];
    if (cargo.length > 0) {
      await sendWagon(client, moment, { id: randomUUID(), seat, from: hold, to: space, cargo });
      sent += 1;
    }
  }
  return sent;
}

/**
 * The moment every town's Wagons leave: first each town's surplus, then what the resource buildings send, so that a
 * town counts it as on the way, then what each asks of its hold.
 */
async function onTownClock(context: EventContext): Promise<{ surplus: number; requests: number }> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  const towns = await loadTowns(client, gameId, map);
  let surplus = 0;
  for (const town of towns) {
    surplus += (await sendSurplus(client, moment, town)) ? 1 : 0;
  }
  await sendProduce(client, moment);
  let requests = 0;
  for (const seat of new Set(towns.map((town) => town.seat))) {
    requests += await sendRequests(client, moment, seat, towns.filter((town) => town.seat === seat));
  }
  await schedule(TOWN_CLOCK, now + config.town_wagon_interval_hours * HOUR_MS);
  return { surplus, requests };
}

/** Every town's population makes gold into its pool. */
async function onTownGold(context: EventContext): Promise<{ gold: number }> {
  const { client, gameId, config, map, now, schedule } = context;
  const gold = config.town_gold_per_step;
  for (const { space } of await loadTowns(client, gameId, map)) {
    await addGoods(client, gameId, { kind: "town", id: space }, "gold", gold, TOWN_LIMIT);
  }
  await schedule(TOWN_GOLD, now + config.town_gold_interval_hours * HOUR_MS);
  return { gold };
}

/** A line's piece is done: the refined good joins the pool and the line goes on. */
async function onTownRefined(context: EventContext): Promise<{ space: SpaceId; made: string }> {
  const { client, gameId, config, map, now, schedule } = context;
  const { space, good } = context.event.payload as { space: SpaceId; good: RawGood };
  await client.query("UPDATE town_lines SET done_at = NULL WHERE game_id = $1 AND space = $2 AND good = $3", [
    gameId,
    space,
    good,
  ]);
  await addGoods(client, gameId, { kind: "town", id: space }, REFINES[good], 1, TOWN_LIMIT);
  await feedLine(client, { gameId, config, map, now, schedule }, space, good);
  return { space, made: REFINES[good] };
}

/** Queues the towns' first moment and first gold, one interval each after a new game starts. */
export async function startTowns(client: pg.PoolClient, config: Ruleset, gameId: string): Promise<void> {
  // Gold first, so that at a moment both fall on, the gold leaves with that moment's Wagon.
  await scheduleEvent(client, gameId, TOWN_GOLD, config.town_gold_interval_hours * HOUR_MS);
  await scheduleEvent(client, gameId, TOWN_CLOCK, config.town_wagon_interval_hours * HOUR_MS);
}

export const townHandlers: EventHandlers = {
  [TOWN_CLOCK]: onTownClock,
  [TOWN_GOLD]: onTownGold,
  [TOWN_REFINED]: onTownRefined,
};

export interface TownCommandInput {
  gameId: string;
  /** The caller must already have checked that the account holds this seat. */
  seat: number;
  accountId: string;
  space: string;
  good: unknown;
  /** A client-generated UUID; repeating it changes nothing. */
  idempotencyKey: string;
}

/** The whole reply to a town command: the view says what became of the town. */
export interface TownReply {
  space: string;
}

/**
 * The shared body: the seat check, the input, the frozen check, the replay, the town, then the command itself. A
 * refused command stores no key and changes nothing. `apply` says whether it changed anything: a command that did not
 * stores its key and leaves the revision every seat sees where it was.
 */
async function townCommand(
  deps: WorldDeps,
  input: TownCommandInput,
  apply: (context: CommandContext, good: RawGood) => Promise<boolean>,
): Promise<TownReply> {
  const { gameId, seat, accountId, space, good } = input;
  const reply = await runCommand<TownReply | null>(deps, gameId, async (context) => {
    const { client, game, map } = context;
    // First, and answered instead of thrown, so a kick the settle just made is kept.
    if (!(await holdsSeat(client, game.id, seat, accountId))) {
      return { value: null, changed: false };
    }
    if (!UUID.test(input.idempotencyKey)) {
      throw new AppError(400, "bad_request", "The idempotency key must be a UUID.");
    }
    if (!isRawGood(good)) {
      throw new AppError(400, "bad_request", `good must be one of ${RAW_GOODS.join(", ")}.`);
    }
    await requireNotFrozen(client, game.id, seat);
    const key = input.idempotencyKey.toLowerCase();
    const earlier = await client.query(
      "SELECT 1 FROM town_command_keys WHERE game_id = $1 AND seat = $2 AND idempotency_key = $3",
      [game.id, seat, key],
    );
    if (earlier.rows.length > 0) {
      return { value: { space }, changed: false };
    }
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    // One answer for another seat's town, an unclaimed one and a space without any.
    // The map first: the path may hold text the database refuses to compare, such as a NUL.
    const own = map.spaces.includes(space)
      ? await client.query("SELECT 1 FROM towns WHERE game_id = $1 AND space = $2 AND seat = $3", [
          game.id,
          space,
          seat,
        ])
      : null;
    if (own === null || own.rows.length === 0) {
      throw new AppError(400, "not_your_town", "That is not one of your towns.");
    }
    const changed = await apply(context, good);
    await client.query("INSERT INTO town_command_keys (game_id, seat, idempotency_key) VALUES ($1, $2, $3)", [
      game.id,
      seat,
      key,
    ]);
    return { value: { space }, changed };
  });
  if (reply === null) {
    throw gameNotFound();
  }
  return reply;
}

/** Sets how often a line asks the hold for its good, from the next of the towns' moments on. */
export async function setTownRequest(
  deps: WorldDeps,
  input: TownCommandInput & { hours: unknown },
): Promise<TownReply> {
  const { hours } = input;
  // Refused here, before the game is touched: the value says nothing about the game.
  if (typeof hours !== "number" || (hours !== 0 && !REQUEST_HOURS.includes(hours))) {
    throw new AppError(400, "bad_request", `hours must be 0 (never) or one of ${REQUEST_HOURS.join(", ")}.`);
  }
  return townCommand(deps, input, async ({ client }, good) => {
    const set = await client.query(
      `UPDATE town_lines SET request_hours = $4
       WHERE game_id = $1 AND space = $2 AND good = $3 AND request_hours <> $4`,
      [input.gameId, input.space, good, hours],
    );
    return set.rowCount === 1;
  });
}

/**
 * Disables a line or lets it work again. Disabled, it gives what it stores to the pool, from where it leaves with the
 * next Wagon, takes nothing from the pool and asks the hold for nothing. The piece being refined is finished and the
 * request setting stays.
 */
export async function setTownLineDisabled(
  deps: WorldDeps,
  input: TownCommandInput & { disabled: unknown },
): Promise<TownReply> {
  const { disabled } = input;
  if (typeof disabled !== "boolean") {
    throw new AppError(400, "bad_request", "disabled must be true or false.");
  }
  return townCommand(deps, input, async ({ client, game, map, now }, good) => {
    const set = await client.query(
      "UPDATE town_lines SET disabled = $4 WHERE game_id = $1 AND space = $2 AND good = $3 AND disabled <> $4",
      [input.gameId, input.space, good, disabled],
    );
    if (set.rowCount === 0) {
      return false;
    }
    if (disabled) {
      await emptyLine(client, input.gameId, input.space, good);
    } else {
      const schedule: Moment["schedule"] = (kind, dueAt, payload) =>
        scheduleEvent(client, game.id, kind, dueAt, payload);
      await feedLine(client, { gameId: game.id, config: game.config, map, now, schedule }, input.space, good);
    }
    return true;
  });
}
