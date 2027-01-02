/** Every event handler the server's world uses, in one table. */
import { bearerHandlers, deliverToArrivedUnit } from "./bearers.ts";
import type { UnitDelivery } from "./bearers.ts";
import { buildingHandlers } from "./buildings.ts";
import { builderHandlers } from "./builders.ts";
import { combatHandlers } from "./combat.ts";
import { raiderHandlers } from "./enemies.ts";
import { goodsHandlers } from "./goods.ts";
import { inactivityHandlers } from "./inactivity.ts";
import { intelHandlers } from "./intel.ts";
import { kickVoteHandlers } from "./kick-votes.ts";
import { nonCombatantHandlers } from "./noncombatants.ts";
import { qaHandlers } from "./qa.ts";
import { raidHandlers } from "./raids.ts";
import { repairHandlers } from "./repairs.ts";
import { sendQueueHandlers } from "./send-queue.ts";
import { townHandlers } from "./towns.ts";
import { trainingHandlers } from "./training.ts";
import { upkeepHandlers } from "./upkeep.ts";
import type { EventContext, EventHandlers } from "./settle.ts";
import { UNIT_ARRIVE, onUnitArrive, unitHandlers } from "./units.ts";
import type { ArrivalOutcome } from "./units.ts";
import { wagonHandlers } from "./wagons.ts";

/**
 * A unit's arrival, after which every order bearer for it that is in the space it entered hands its order over (#198).
 * The two are joined here because units and bearers meet in it. What was handed over is recorded with the arrival.
 */
async function onUnitArriveWithOrders(context: EventContext): Promise<ArrivalOutcome & { orders?: UnitDelivery[] }> {
  const arrival = await onUnitArrive(context);
  const orders = await deliverToArrivedUnit(context, arrival.unitId, arrival.at);
  return orders.length === 0 ? arrival : { ...arrival, orders };
}

export const worldHandlers: EventHandlers = {
  ...bearerHandlers,
  ...builderHandlers,
  ...buildingHandlers,
  ...qaHandlers,
  ...unitHandlers,
  [UNIT_ARRIVE]: onUnitArriveWithOrders,
  ...intelHandlers,
  ...raiderHandlers,
  ...raidHandlers,
  ...goodsHandlers,
  ...wagonHandlers,
  ...townHandlers,
  ...trainingHandlers,
  ...upkeepHandlers,
  ...repairHandlers,
  ...sendQueueHandlers,
  ...combatHandlers,
  ...nonCombatantHandlers,
  ...inactivityHandlers,
  ...kickVoteHandlers,
};
