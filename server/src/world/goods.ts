/**
 * Goods and where they are (#502, design MH-12). Every amount is a row of `stores`: a place, a good and how much of it.
 * So far the only places are holds, whose rows are the seat's supply. Caps, the starting stock and the gold of the
 * hold's population are ruleset numbers; what goes over a cap is lost.
 */
import type pg from "pg";
import { loadSeats, scheduleEvent } from "./game.ts";
import type { Ruleset } from "./ruleset.ts";
import type { EventContext, EventHandlers } from "./settle.ts";

/** Every raw and refined good, in the order a view lists them. */
export const GOODS = ["grain", "fish", "logs", "stone", "ore", "gold", "food", "wood", "cut_stone", "metal"] as const;
export type Good = (typeof GOODS)[number];

export function isGood(value: unknown): value is Good {
  return (GOODS as readonly unknown[]).includes(value);
}

/** A place that holds goods. A hold is named by its space. */
export interface Place {
  kind: "hold";
  id: string;
}

export const HOLD_GOLD = "hold_gold";

const HOUR_MS = 60 * 60 * 1000;

/** The most a supply holds of a good. */
export function supplyCap(config: Pick<Ruleset, `supply_cap_${Good}`>, good: Good): number {
  return config[`supply_cap_${good}`];
}

/** Adds to what a place holds. The result is at most `cap`; the rest is lost. */
export async function addGoods(
  client: pg.PoolClient,
  gameId: string,
  place: Place,
  good: Good,
  amount: number,
  cap: number,
): Promise<void> {
  await client.query(
    `INSERT INTO stores AS s (game_id, place_kind, place_id, good, amount)
     VALUES ($1, $2, $3, $4, LEAST($5::integer, $6::integer))
     ON CONFLICT (game_id, place_kind, place_id, good)
     DO UPDATE SET amount = LEAST(s.amount + $5::integer, $6::integer)`,
    [gameId, place.kind, place.id, good, amount, cap],
  );
}

/** Sets what a place holds. The caller has checked the amount against the cap. */
export async function setGoods(
  client: pg.PoolClient,
  gameId: string,
  place: Place,
  good: Good,
  amount: number,
): Promise<void> {
  await client.query(
    `INSERT INTO stores (game_id, place_kind, place_id, good, amount) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (game_id, place_kind, place_id, good) DO UPDATE SET amount = EXCLUDED.amount`,
    [gameId, place.kind, place.id, good, amount],
  );
}

/** Gives a new game's hold its starting stock. */
export async function stockHold(client: pg.PoolClient, config: Ruleset, gameId: string, hold: string): Promise<void> {
  for (const good of GOODS) {
    const amount = config[`supply_start_${good}`];
    if (amount > 0) {
      await addGoods(client, gameId, { kind: "hold", id: hold }, good, amount, supplyCap(config, good));
    }
  }
}

const goldMs = (config: Ruleset): number => config.hold_gold_interval_hours * HOUR_MS;

/** Queues the first gold of the holds' population, one interval after a new game starts. */
export async function startHoldGold(client: pg.PoolClient, config: Ruleset, gameId: string): Promise<void> {
  await scheduleEvent(client, gameId, HOLD_GOLD, goldMs(config));
}

/** Every hold's population makes gold, straight into the supply: every seat's alike, empty and frozen ones too. */
async function onHoldGold(context: EventContext): Promise<{ gold: number }> {
  const { client, gameId, config, now, schedule } = context;
  const gold = config.hold_gold_per_step;
  for (const seat of await loadSeats(client, gameId)) {
    await addGoods(client, gameId, { kind: "hold", id: seat.holdSpace }, "gold", gold, supplyCap(config, "gold"));
  }
  await schedule(HOLD_GOLD, now + goldMs(config));
  return { gold };
}

export const goodsHandlers: EventHandlers = {
  [HOLD_GOLD]: onHoldGold,
};
