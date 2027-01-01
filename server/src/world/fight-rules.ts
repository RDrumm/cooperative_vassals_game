/**
 * What applies to a fight (design MH-16, #572): the attacker's penalties for where it is, and the bonus Soldiers of
 * several players have together. Pure. The rounds (`combat.ts`), the view and the combat log all use it, so a player is
 * told what the dice were given. Another kind of enemy or penalty is another value here.
 */
import type { SpaceId, WorldMap } from "./game-map.ts";
import type { Ruleset } from "./ruleset.ts";

/** A die has ten sides, so a hit chance is a number of them, and a penalty or bonus is a number of points on it. */
export const DIE_SIDES = 10;

/** The two sides of a fight: every Soldier in the space, and every enemy there. */
export type FightSide = "soldiers" | "enemies";

export type PenaltyKind = "rough" | "town" | "hold";

export interface FightModifiers {
  /** The side that came into the space, or came last (designer, 2026-12-31). Fixed for the whole fight. */
  attacker: FightSide;
  /** The attacker's, each in die points; they add up. */
  penalties: { kind: PenaltyKind; points: number }[];
  /** Every Soldier's, in die points; 0 while only one player's Soldiers take part. */
  bonus: number;
}

export type FightRules = Pick<
  Ruleset,
  | "attack_rough_penalty_percent"
  | "attack_town_penalty_percent"
  | "attack_hold_penalty_percent"
  | "shared_fight_bonus_percent"
>;

const points = (percent: number): number => (percent * DIE_SIDES) / 100;

/** `soldierSeats` has the owner of every Soldier in the fight. */
export function fightModifiers(
  config: FightRules,
  map: WorldMap,
  space: SpaceId,
  attacker: FightSide,
  soldierSeats: readonly number[],
): FightModifiers {
  // Every town space counts, claimed or not; a building or build site is no town (designer, 2026-12-31).
  const applies: [PenaltyKind, boolean, number][] = [
    ["rough", map.groundOf(space) === "rough", config.attack_rough_penalty_percent],
    ["town", map.places.towns.some((town) => town.space === space), config.attack_town_penalty_percent],
    ["hold", map.places.holds.some((hold) => hold.space === space), config.attack_hold_penalty_percent],
  ];
  return {
    attacker,
    penalties: applies
      .filter(([, here, percent]) => here && percent > 0)
      .map(([kind, , percent]) => ({ kind, points: points(percent) })),
    bonus: new Set(soldierSeats).size > 1 ? points(config.shared_fight_bonus_percent) : 0,
  };
}

/**
 * The die points one unit of `side` hits on, from its own chance in percent. Penalties have no lower limit but 0
 * (designer, 2026-12-31): a unit can be unable to hit.
 */
export function hitPoints(percent: number, side: FightSide, { attacker, penalties, bonus }: FightModifiers): number {
  const penalty = side === attacker ? penalties.reduce((sum, entry) => sum + entry.points, 0) : 0;
  const together = side === "soldiers" ? bonus : 0;
  return Math.min(DIE_SIDES, Math.max(0, points(percent) - penalty + together));
}
