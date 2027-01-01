/**
 * Upkeep (design MH-17, #509): every `upkeep_interval_hours` from creation, the same moment for every seat, each seat's
 * Scouts and Soldiers are paid for from its supply, empty and frozen seats like any other. Builders, Wagons and bearers
 * cost nothing.
 *
 * A unit is paid all of its goods or none. Healthy units are paid first and the wounded last, at random within each. A
 * wounded Soldier that was paid and is not fighting gets 1 health back.
 *
 * The supply is short when it does not cover every unit. Then one unit whose upkeep takes a short good and that is in no
 * fight is disbanded, at random, before the others are paid, so its share goes to them. When all of those are fighting,
 * the seat owes a disbanding (`upkeep_debts`): the first of exactly those units to be out of its fight goes, whatever
 * the supply holds by then. It lapses when they have all died, and the next upkeep drops it and decides afresh.
 * `syncFights` runs `queueOwedUpkeep`, and the event it queues disbands, so no player's command draws at random.
 */
import type pg from "pg";
import { loadSeats, scheduleEvent } from "./game.ts";
import { GOODS } from "./goods.ts";
import type { Good, GoodAmount } from "./goods.ts";
import { forgetUnseenLossPlaces } from "./noncombatants.ts";
import type { Ruleset } from "./ruleset.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { removeUnit } from "./units.ts";
import type { Moment, UnitKind } from "./units.ts";

export const UPKEEP = "upkeep";
export const UPKEEP_OWED = "upkeep_owed";

const HOUR_MS = 60 * 60 * 1000;

/** The goods upkeep is paid in. */
const UPKEEP_GOODS = ["food", "gold"] as const;

export type UpkeepConfig = Pick<Ruleset, `upkeep_${UnitKind}_${(typeof UPKEEP_GOODS)[number]}`>;

/** What one unit of a kind costs at each upkeep, in the order of `GOODS`; a good it does not take is left out. */
export function upkeepCost(config: UpkeepConfig, kind: UnitKind): GoodAmount[] {
  return GOODS.flatMap((good) => {
    const taken = UPKEEP_GOODS.find((one) => one === good);
    const amount = taken === undefined ? 0 : config[`upkeep_${kind}_${taken}`];
    return amount > 0 ? [{ good, amount }] : [];
  });
}

/** What all of these units cost together, in the order of `GOODS`. */
export function upkeepTotal(config: UpkeepConfig, kinds: readonly UnitKind[]): GoodAmount[] {
  const costs = kinds.flatMap((kind) => upkeepCost(config, kind));
  return GOODS.flatMap((good) => {
    const amount = costs.reduce((sum, cost) => (cost.good === good ? sum + cost.amount : sum), 0);
    return amount > 0 ? [{ good, amount }] : [];
  });
}

const upkeepMs = (config: Ruleset): number => config.upkeep_interval_hours * HOUR_MS;

/** Queues a new game's first upkeep, one interval after it starts. */
export async function startUpkeep(client: pg.PoolClient, config: Ruleset, gameId: string): Promise<void> {
  await scheduleEvent(client, gameId, UPKEEP, upkeepMs(config));
}

interface Payer {
  id: string;
  kind: UnitKind;
  /** The space the unit is in. */
  space: string;
  damage: number;
  fighting: boolean;
}

/** One seat's units, in a fixed order, so the same draws always pick the same ones. */
async function loadPayers(client: pg.PoolClient, gameId: string, seat: number): Promise<Payer[]> {
  const found = await client.query<Payer>(
    `SELECT u.id, u.kind, u.space, u.damage, u.kind = 'soldier' AND EXISTS (
       SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space) AS fighting
     FROM units u WHERE u.game_id = $1 AND u.seat = $2 ORDER BY u.id`,
    [gameId, seat],
  );
  return found.rows;
}

function draw<T>(context: EventContext, from: readonly T[]): T {
  return from[context.rng.nextInt(from.length)] as T;
}

function shuffled<T>(context: EventContext, list: readonly T[]): T[] {
  const left = [...list];
  const result: T[] = [];
  while (left.length > 0) {
    result.push(...left.splice(context.rng.nextInt(left.length), 1));
  }
  return result;
}

/** Takes a unit off the map for good and tells its owner which, where, when and what ran short. */
async function disband(
  client: pg.PoolClient,
  moment: Moment,
  seat: number,
  unit: Payer,
  missing: readonly Good[],
): Promise<void> {
  await client.query(
    "INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at, missing) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [moment.gameId, seat, unit.id, unit.kind, unit.space, moment.now, JSON.stringify(missing)],
  );
  await removeUnit(client, moment, unit.id);
  // As for a death: it gives no sight of a bearer, Builder or Wagon lost in this same instant (#444, #554, #586).
  await forgetUnseenLossPlaces(client, moment, seat);
}

/** One seat's upkeep: the shortfall, if any, then the payments and the healing. */
async function paySeat(
  context: EventContext,
  seat: number,
  hold: string,
): Promise<{ disbanded: string[]; healed: string[] }> {
  const { client, gameId, config, map, now, schedule } = context;
  const moment: Moment = { gameId, config, map, now, schedule };
  await client.query("DELETE FROM upkeep_debts WHERE game_id = $1 AND seat = $2", [gameId, seat]);
  let units = await loadPayers(client, gameId, seat);
  const supply = await client.query<GoodAmount>(
    "SELECT good, amount FROM stores WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2",
    [gameId, hold],
  );
  const left = new Map(supply.rows.map(({ good, amount }) => [good, amount]));
  const has = ({ good, amount }: GoodAmount): boolean => (left.get(good) ?? 0) >= amount;

  const disbanded: string[] = [];
  const missing = upkeepTotal(config, units.map((unit) => unit.kind)).filter((total) => !has(total)).map((total) => total.good);
  if (missing.length > 0) {
    const takers = units.filter((unit) => upkeepCost(config, unit.kind).some((cost) => missing.includes(cost.good)));
    const free = takers.filter((unit) => !unit.fighting);
    if (free.length > 0) {
      const gone = draw(context, free);
      await disband(client, moment, seat, gone, missing);
      disbanded.push(gone.id);
      units = units.filter((unit) => unit !== gone);
    } else {
      await client.query("INSERT INTO upkeep_debts (game_id, seat, unit_ids, missing) VALUES ($1, $2, $3, $4)", [
        gameId,
        seat,
        takers.map((unit) => unit.id),
        JSON.stringify(missing),
      ]);
    }
  }

  const healed: string[] = [];
  const order = [
    ...shuffled(context, units.filter((unit) => unit.damage === 0)),
    ...shuffled(context, units.filter((unit) => unit.damage > 0)),
  ];
  for (const unit of order) {
    const cost = upkeepCost(config, unit.kind);
    if (!cost.every(has)) {
      continue;
    }
    for (const { good, amount } of cost) {
      left.set(good, (left.get(good) as number) - amount);
    }
    if (unit.damage > 0 && !unit.fighting) {
      await client.query("UPDATE units SET damage = damage - 1 WHERE game_id = $1 AND id = $2", [gameId, unit.id]);
      healed.push(unit.id);
    }
  }
  for (const [good, amount] of left) {
    await client.query(
      "UPDATE stores SET amount = $4 WHERE game_id = $1 AND place_kind = 'hold' AND place_id = $2 AND good = $3",
      [gameId, hold, good, amount],
    );
  }
  return { disbanded, healed: healed.sort() };
}

/** The moment, for every seat. It runs also when nobody has anything to pay, so the revision says nothing by moving. */
async function onUpkeep(context: EventContext): Promise<{ disbanded: string[]; healed: string[] }> {
  const { client, gameId, config, now, schedule } = context;
  const outcome: { disbanded: string[]; healed: string[] } = { disbanded: [], healed: [] };
  for (const seat of await loadSeats(client, gameId)) {
    const paid = await paySeat(context, seat.index, seat.holdSpace);
    outcome.disbanded.push(...paid.disbanded);
    outcome.healed.push(...paid.healed);
  }
  await schedule(UPKEEP, now + upkeepMs(config));
  return outcome;
}

/**
 * Drops the debts whose units have all died, and queues the disbanding of those with a unit out of its fight. Run by
 * `syncFights`; calling it again does nothing.
 */
export async function queueOwedUpkeep(client: pg.PoolClient, { gameId, now, schedule }: Moment): Promise<void> {
  await client.query(
    `DELETE FROM upkeep_debts d WHERE d.game_id = $1
       AND NOT EXISTS (SELECT 1 FROM units u WHERE u.game_id = d.game_id AND u.id = ANY(d.unit_ids))`,
    [gameId],
  );
  const due = await client.query<{ seat: number }>(
    `SELECT d.seat FROM upkeep_debts d WHERE d.game_id = $1
       AND EXISTS (SELECT 1 FROM units u WHERE u.game_id = d.game_id AND u.id = ANY(d.unit_ids)
         AND NOT EXISTS (SELECT 1 FROM fights f WHERE f.game_id = u.game_id AND f.space = u.space))
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.game_id = d.game_id AND e.kind = $2
         AND (e.payload->>'seat')::int = d.seat)
     ORDER BY d.seat`,
    [gameId, UPKEEP_OWED],
  );
  for (const { seat } of due.rows) {
    await schedule(UPKEEP_OWED, now, { seat });
  }
}

/** A unit a seat owes is out of its fight: it goes, one of them at random when several are. */
async function onUpkeepOwed(context: EventContext): Promise<{ disbanded: string[] }> {
  const { client, gameId, config, map, now, schedule } = context;
  const { seat } = context.event.payload as { seat: number };
  const debt = await client.query<{ unit_ids: string[]; missing: Good[] }>(
    "SELECT unit_ids, missing FROM upkeep_debts WHERE game_id = $1 AND seat = $2",
    [gameId, seat],
  );
  const owed = debt.rows[0];
  if (owed === undefined) {
    return { disbanded: [] };
  }
  // A new fight may have caught them again since this was queued; `syncFights` queues it anew after that one.
  const free = (await loadPayers(client, gameId, seat)).filter(
    (unit) => owed.unit_ids.includes(unit.id) && !unit.fighting,
  );
  if (free.length === 0) {
    return { disbanded: [] };
  }
  const gone = draw(context, free);
  await client.query("DELETE FROM upkeep_debts WHERE game_id = $1 AND seat = $2", [gameId, seat]);
  await disband(client, { gameId, config, map, now, schedule }, seat, gone, owed.missing);
  return { disbanded: [gone.id] };
}

export const upkeepHandlers: EventHandlers = {
  [UPKEEP]: onUpkeep,
  [UPKEEP_OWED]: onUpkeepOwed,
};
