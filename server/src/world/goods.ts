/**
 * Goods and where they are (#502, design MH-12). Every amount is a row of `stores`: a place, a good and how much of it.
 * The places are holds, whose rows are the seat's supply, towns, whose pool and refining lines are in `town-store.ts`
 * (#504), build sites (#506), and Wagons, whose rows are their cargo. Caps, the starting stock and the gold of the hold's
 * population are ruleset numbers; what goes over a cap is lost.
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

/** A place that holds goods. A hold or a town is named by its space, a Wagon by its id. */
export interface Place {
  /** A town's pool is `town`; `refinery` is its lines' storage (`town-store.ts`); `site` a build site, by its id. */
  kind: "hold" | "town" | "refinery" | "wagon" | "site";
  id: string;
}

export interface GoodAmount {
  good: Good;
  amount: number;
}

/** In the order a view lists goods. */
export const inGoodsOrder = (goods: readonly GoodAmount[]): GoodAmount[] =>
  goods.map(({ good, amount }) => ({ good, amount })).sort((a, b) => GOODS.indexOf(a.good) - GOODS.indexOf(b.good));

/** A town has no cap (MH-25); this only keeps an amount inside the column. */
export const TOWN_LIMIT = 1_000_000_000;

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

/** Empties a Wagon and says what it carried. */
export async function takeCargo(client: pg.PoolClient, gameId: string, wagonId: string): Promise<GoodAmount[]> {
  const taken = await client.query<GoodAmount>(
    "DELETE FROM stores WHERE game_id = $1 AND place_kind = 'wagon' AND place_id = $2 RETURNING good, amount",
    [gameId, wagonId],
  );
  return inGoodsOrder(taken.rows);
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
