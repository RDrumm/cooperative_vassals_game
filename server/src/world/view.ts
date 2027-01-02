/**
 * The per-seat view (architecture F1): everything one seat may know right now. `buildView` is pure, so the fog rules
 * are testable without HTTP or a database; `loadView` settles the game and reads one consistent snapshot for it.
 *
 * Remove when: the designer sets the vision ranges (design MH-03).
 *
 * Vision rule (the ranges are placeholders, design MH-03; bearers have no vision, decided 2026-11-07): a space is in a
 * seat's vision when it is within `vision_radius_hops` hops of the seat's own hold, or within
 * `unit_vision_radius_hops` hops of one of the seat's own units (of the space the unit is in), both ruleset numbers, or
 * when one of the seat's own towns or finished buildings stands on it (#587). Build sites give none.
 *
 * Nothing about the world outside a seat's vision is shown to it, apart from:
 * - every town's name (`map.places.towns`, #457), the unclaimed outer towns included;
 * - where each seat's building range lies (`map.buildAreas`, #521): it follows from the holds and who owns which town,
 *   both public;
 * - every space and road, with its terrain and current condition, which roads are damaged (`map.damaged`, #421) and
 *   which towns and buildings, and how far (`map.damagedPlaces`, #507; design: infrastructure damage is public): not
 *   when or by what. What a raid took is in the owner's `losses` alone;
 * - its own units, wherever they are;
 * - its own bearers waiting at its hold, and its own destroyed ones (#419, designer 2026-12-25): a `lost` entry with
 *   when it is due back, or no time while a raider is on the hold, and nothing about where it died or what it carried.
 *   That it died is also in its `losses`, with the space only if the seat could see it then (#444). No other seat is
 *   sent a destroyed bearer;
 * - which spaces are in its own vision (`vision`), so the client can draw fog; it follows from its hold, own units,
 *   towns and finished buildings alone;
 * - its own sites and buildings (`buildings.own`, #506), wherever they are: a site's cost and what has arrived, and what
 *   a finished building sends and when. A site's progress only while its space is in vision (designer, 2026-12-31);
 * - another seat's site or building (`buildings.others`): its seat, space, kind and whether it is built, a site only
 *   once its Builder has arrived. Nothing of what it stores or how far it is;
 * - its own build queue (`builds`, #530), and one entry in `units.builders` for each own Builder. No other seat is sent
 *   a job, a Builder's slot or what it does;
 * - an own Builder as it learns of its own bearers (#554): while the space it is in is in vision, where it is, its step
 *   and what it is repairing and when that is done, counting every Builder on the space, those the seat cannot see
 *   included (#420; accepted by the designer, 2026-12-25). Out of vision only `away` and its job: no space, step, fight
 *   or repair. A destroyed one is `lost`, with when it is due back;
 * - another seat's Builder (`units.otherBuilders`) only as a bearer is (designer, 2026-12-30): while the space it is in
 *   is in vision and it is away from its own hold, with its seat, the space, and while walking its step and where it is
 *   going. Intel never matters, and Builders give no vision;
 * - its own intel levels, among them the full level on each of its towns' spaces (#587);
 * - its own orders and messages waiting for a free bearer (`sendQueue`, #496), in the order they leave. Nothing of a
 *   waiting one is in any other seat's view, which learns of it only as it learns of any bearer once one has left;
 * - its own training queue (`training.queue`, #508), with when the unit in training is done; no other seat's is in a
 *   view. What training costs and takes is the game's numbers, the same for every seat;
 * - its own upkeep (`upkeep`, #509, MH-17): when the next one is, what its units cost then, what its supply alone does
 *   not cover, and what of those goods its own Wagons in sight should bring to its hold before then, by the arrival
 *   times in `wagons.own`. It is worked out from nothing but the seat's own units, supply and Wagons and the game's numbers, so
 *   it never lets on that a raider is on the way. A unit disbanded for it is in the seat's `losses` with what ran short
 *   (`disbanded`). Accepted (designer, 2026-12-31): a seat that sees another's wounded Soldier can tell from its
 *   health after an upkeep that its owner did not pay for it, and one that sees a disbanded unit sees it vanish;
 * - its own supply (`supply`, #502): every good with its amount and cap. No other seat's is in a view;
 * - its own Wagons (`wagons.own`, #503, MH-22): while the space one is in is in vision, its step, cargo and when it
 *   should arrive: the fastest way under the roads as they are now, which takes no raider or fight ahead into account.
 *   Out of vision only `away`, its destination and cargo (#586): no space, step, fight or arrival time. Another seat's
 *   Wagon (`wagons.others`) only while the space it is in is in vision, then with its destination, cargo and current
 *   step and no `arrivesAt` (on its last step, that step's end is when it arrives); intel never matters. Wagons give
 *   no vision;
 * - its own towns (`towns`, #504): each one's pool and refining lines, its request settings and when its next Wagon
 *   leaves, wherever the seat's vision is. What a town holds is in no other seat's view;
 * - whether it is the host (`isHost`, #302) and, if so, the invite code (`inviteCode`). The code is in no other seat's
 *   view. No view names the host, but who it is is not secret: it follows from the frozen seats and the public handover
 *   rule;
 * - which other seats are frozen and why (`frozenSeats`, #301), whatever the vision: the seat number and the reason,
 *   nothing else about the seat;
 * - the open kick votes (`kickVotes`, #300), the one against the seat included: the target seat, the yes count, the
 *   number needed and whether this seat's own yes is in. Never who started a vote or who else voted;
 * - its own messages: those it sent, and those delivered to it. On one it sent, `deliveredAt` stays null until the seat
 *   has learned of the delivery (design OQ-24, #123): it saw the bearer on the way home (`sightings.ts`), or the bearer
 *   is back. Until then it looks exactly like an undelivered one, and both say `bearerKilled` when the bearer that
 *   carried it was destroyed (#444);
 * The envelope (`serverTime`, `clockSpeed`, `clockPaused`, the game-wide `revision`, `refreshIntervalMs`, `seat`) is sent whatever the vision.
 *
 * Every bearer, the seat's own included, is shown only while the one space it is in is in vision: the space it left
 * until it arrives (`travel.from`), or its hold while it waits there. The far end of its road does not matter, so a
 * bearer is seen at the same distance going out and coming in. A hidden bearer is absent from the view entirely. A
 * bearer waiting at the seat's own hold is always shown to its owner (the hold is in its vision). Another seat's bearer
 * is also shown only while it is away from its hold, by edge, timing and destination, never by slot, message or state,
 * and bearers at their holds are not shown, so no seat learns another's bearer count. An order's bearer heads for the
 * space its unit is in, so while it is outbound other seats are given its next space as the destination (decided
 * 2026-11-29, #198); its owner gets the real one. Which unit and which order a bearer carries are in no view. Message
 * bodies come only from `queryVisibleMessages`, and `buildView` filters them again.
 *
 * Units (design MH-02, MH-03; decided 2026-11-29): a seat sees its own units live, everywhere. Another seat's unit is
 * shown while the space it is in is in vision, with its full destination; vision alone decides, intel never does. An
 * enemy is shown only while its space is in vision and either at the seat's full intel or with a fight running there
 * (#416; designer, 2026-12-25: a running fight is visible to everyone who can see the space). A seat gets its own intel
 * levels (`intel.ts`) and nobody else's. Every seat sees the terrain, the deposits and each road's current condition.
 *
 * A bearer, Builder or Wagon that a fight has stopped carries `waiting` in its travel, with the times of its step as if it
 * went on now with the progress it has by now (`walkedMs`; one waiting outside the fight gains some, #443).
 *
 * A Soldier's entry, own or another seat's, also carries its health, whether it is fighting and where a fight has held
 * it from going. A raider's entry carries its health and the fight only while it fights. Beside each health is
 * `maxHealth`, the game's rule for that kind, the same for everyone (#421). A seat's `losses` are its own
 * destroyed units, bearers, Builders and Wagons (a Wagon's with what it carried); they are in no other seat's view and
 * say nothing about what destroyed them. A bearer's, Builder's or Wagon's `space` is null when the seat could not see
 * it die (#444, #554, #586; decided once, then).
 */
import type pg from "pg";
import { GameClock } from "./clock.ts";
import { queryVisibleMessages } from "./bearers.ts";
import type { JobKind } from "./builders.ts";
import { BUILDING_OUTPUT, buildAreas, buildCapMs, buildCost, buildMs, buildingOutput } from "./buildings.ts";
import type { BuildArea, BuildingKind } from "./buildings.ts";
import type { DepositKind } from "./deposits.ts";
import type { MessageView } from "./bearers.ts";
import { walkedMs } from "./noncombatants.ts";
import { loadGame } from "./game.ts";
import { GOODS, inGoodsOrder, supplyCap } from "./goods.ts";
import { RAW_GOODS, REFINES } from "./town-store.ts";
import type { RawGood } from "./town-store.ts";
import { loadTownNames } from "./town-name-store.ts";
import type { TownName } from "./town-name-store.ts";
import { TOWN_CLOCK, requestChoices } from "./towns.ts";
import { trainingCost, trainingMs } from "./training.ts";
import type { TrainingConfig } from "./training.ts";
import type { RequestChoice } from "./towns.ts";
import type { Good, GoodAmount } from "./goods.ts";
import { gameTransaction } from "./game-gate.ts";
import { recordOpened } from "./inactivity.ts";
import { ensureCode, loadInvite } from "./invites.ts";
import type { Invite } from "./invites.ts";
import { loadKickVotes } from "./kick-votes.ts";
import type { KickVote } from "./kick-votes.ts";
import { NO_PLAYER, holdsSeat } from "./seat-access.ts";
import { loadQueuedSends } from "./send-queue-store.ts";
import type { QueuedContent, QueuedSend } from "./send-queue-store.ts";
import type { FreezeReason, SeatActor } from "./seat-access.ts";
import { FULL_INTEL, intelChangesAt, intelGround, intelLevelAt } from "./intel.ts";
import type { IntelState } from "./intel.ts";
import { loadMap } from "./game-map.ts";
import type { Edge, MapPlaces, SpaceId, Terrain, WorldMap } from "./game-map.ts";
import { currentEdges, routeTimeMs, wagonPace } from "./movement.ts";
import type { RoadCondition } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";
import { runCommand, settle } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";
import { UNIT_KINDS, loadDamagedSpaces, loadRoadConditions } from "./units.ts";
import type { UnitKind } from "./units.ts";
import { UPKEEP, upkeepTotal } from "./upkeep.ts";
import type { UpkeepConfig } from "./upkeep.ts";
import { visionOf } from "./vision.ts";
import { fightModifiers } from "./fight-rules.ts";
import type { FightModifiers, FightRules, FightSide } from "./fight-rules.ts";

export interface BearerState {
  seat: number;
  slot: number;
  state: "at_hold" | "outbound" | "returning" | "lost";
  messageId: string | null;
  /** Set while the bearer carries an order, out and back. */
  orderId: string | null;
  route: readonly SpaceId[] | null;
  fromIndex: number | null;
  toIndex: number | null;
  departedAt: number | null;
  arrivesAt: number | null;
  /** When a fight stopped it; null while it is not waiting. */
  pausedAt: number | null;
  /** Waiting with no fight where it is, so it has gained progress since `pausedAt`; unused while not waiting. */
  waitingOutside: boolean;
  /** While it is `lost`, the earliest time it is back. */
  lostUntil: number | null;
}

export interface UnitState {
  seat: number;
  id: string;
  kind: UnitKind;
  /** The space the unit is in: while travelling, the one it left. */
  space: SpaceId;
  destination: SpaceId | null;
  nextSpace: SpaceId | null;
  departedAt: number | null;
  arrivesAt: number | null;
  /** Health lost. */
  damage: number;
  /** Where a fight holds it from going. */
  heldDestination: SpaceId | null;
}

export interface Repair {
  space: SpaceId;
  doneAt: number;
}

export interface BuilderState {
  seat: number;
  slot: number;
  state: "at_hold" | "travelling" | "working" | "lost";
  jobId: string | null;
  /** Where it is: the space it left until it arrives; null at its hold and while lost. */
  space: SpaceId | null;
  destination: SpaceId | null;
  nextSpace: SpaceId | null;
  departedAt: number | null;
  arrivesAt: number | null;
  /** As for a bearer. */
  pausedAt: number | null;
  waitingOutside: boolean;
  lostUntil: number | null;
  /** What it is repairing and when that is done, with the Builders now on it; null when nothing. */
  repair: Repair | null;
}

/** A site or building as stored. */
export interface BuildingState {
  seat: number;
  space: SpaceId;
  kind: BuildingKind;
  access: SpaceId;
  built: boolean;
  /** When a finished building's next Wagon leaves (#587); null for a site. */
  nextOutputAt: number | null;
  /** A Builder has arrived, so every seat sees it. */
  revealed: boolean;
  workDoneMs: number;
  /** Set while a Builder is building. */
  countedAt: number | null;
  /** What has arrived at a site; empty for a building, which stores nothing. */
  arrived: readonly GoodAmount[];
}

export interface JobState {
  seat: number;
  id: string;
  kind: JobKind;
  /** What a `build` job builds, null for a repair. */
  building: BuildingKind | null;
  space: SpaceId;
  started: boolean;
  paused: boolean;
}

export interface EnemyState {
  id: string;
  space: SpaceId;
  /** Health lost. */
  damage: number;
}

export interface WagonState {
  seat: number;
  id: string;
  /** The space the Wagon is in: the one it left. */
  space: SpaceId;
  destination: SpaceId;
  nextSpace: SpaceId;
  departedAt: number;
  arrivesAt: number;
  /** As for a bearer. */
  pausedAt: number | null;
  waitingOutside: boolean;
  cargo: readonly GoodAmount[];
}

export interface LossState {
  seat: number;
  unitId: string;
  kind: UnitKind | "bearer" | "builder" | "wagon" | "raid";
  /** What a lost Wagon carried, or what a raid took. */
  cargo?: readonly GoodAmount[];
  /** What a raid took from (#507). */
  robbed?: "town" | "site";
  /** The goods that ran short, for a unit disbanded for its upkeep (#509). */
  missing?: readonly Good[];
  /** Null for a bearer, Builder or Wagon its seat could not see die. */
  space: SpaceId | null;
  lostAt: number;
}

export interface FrozenSeat {
  seat: number;
  reason: FreezeReason;
}

export interface SeatIntelState extends IntelState {
  seat: number;
  space: SpaceId;
}

/** What a seat's supply holds of one good. */
export interface SupplyState {
  seat: number;
  good: Good;
  amount: number;
}

/** One refining line of a town as stored. */
export interface TownLineState {
  seat: number;
  space: SpaceId;
  good: RawGood;
  stored: number;
  requestHours: number;
  disabled: boolean;
  /** When the piece being refined is done; null while the line is idle. */
  doneAt: number | null;
}

/** What waits at a town for the next Wagon. */
export interface TownGoodState extends GoodAmount {
  seat: number;
  space: SpaceId;
}

/** One refining line of the viewing seat's town. */
export interface TownLineView {
  good: RawGood;
  output: Good;
  stored: number;
  capacity: number;
  working: boolean;
  doneAt: number | null;
  /** Game hours between two deliveries of this good from the hold; 0 for never. */
  requestHours: number;
  /** A disabled line takes nothing from the pool and asks for nothing. */
  disabled: boolean;
}

/** A town of the viewing seat (#504). */
export interface TownView {
  space: SpaceId;
  /** When the towns' next Wagons leave; null in a game without the towns' clock. */
  nextWagonAt: number | null;
  /** What leaves with that Wagon if nothing changes: the pool, in `GOODS` order. */
  leaving: GoodAmount[];
  /** One line per raw good, in `RAW_GOODS` order. */
  lines: TownLineView[];
}

export type ViewConfig = Pick<
  Ruleset,
  | "vision_radius_hops"
  | "unit_vision_radius_hops"
  | "intel_rise_seconds"
  | "rough_intel_time_percent"
  | "intel_drain_seconds"
  | "soldier_health"
  | "raid_damage_steps"
  | "raider_health"
  | keyof FightRules
  | keyof UpkeepConfig
  | `supply_cap_${Good}`
  | "wagon_seconds_per_hop"
  | "rough_terrain_time_percent"
  | "road_time_percent"
  | "town_line_storage"
  | "town_request_amount"
  | "building_build_hours"
  | "build_range_hexes"
  | "building_output_amount"
  | `build_cost_${BuildingKind}_wood`
  | "send_queue_limit"
> &
  TrainingConfig;

/** One order or message of the viewing seat that waits for a free bearer (#496). */
export type QueuedSendView = { id: string } & QueuedContent;

/** One unit of a seat's training queue as stored. */
export interface TrainingState {
  seat: number;
  id: string;
  kind: UnitKind;
  /** When it is done, for the one in training; null while it waits. */
  finishesAt: number | null;
}

/** One unit of the viewing seat's training queue. */
export type TrainingJobView = Omit<TrainingState, "seat">;

export interface TrainingView {
  /** The most units the queue holds, the one in training included. */
  limit: number;
  /** What each kind of unit costs, paid when it is queued, and how long it trains. */
  units: { kind: UnitKind; durationMs: number; cost: GoodAmount[] }[];
  /** The viewing seat's queue: the one in training first, then the waiting ones in order. */
  queue: TrainingJobView[];
}

/** Everything `buildView` needs; it may hold other seats' secrets, which is why the function filters. */
export interface WorldSnapshot {
  serverTime: number;
  /** The game clock's speed multiplier at `serverTime`; the client advances game time at this rate between views. */
  clockSpeed: number;
  /** True while the game clock is paused at `serverTime`; the client then holds game time still. */
  clockPaused: boolean;
  revision: number;
  /** The QA refresh interval for this game in milliseconds, or null when unset. */
  refreshIntervalMs: number | null;
  config: ViewConfig;
  map: WorldMap;
  bearers: readonly BearerState[];
  units: readonly UnitState[];
  /** Every seat's Builders. */
  builders: readonly BuilderState[];
  /** The viewing seat's build queue, in order. */
  builds: readonly JobState[];
  /** Every seat's sites and buildings. */
  buildings: readonly BuildingState[];
  /** The viewing seat's training queue, in order. */
  training: readonly TrainingState[];
  /** Every seat's Wagons under way. */
  wagons: readonly WagonState[];
  enemies: readonly EnemyState[];
  intel: readonly SeatIntelState[];
  /** The fights that are running. */
  fights: readonly FightState[];
  /** The viewing seat's destroyed units. */
  losses: readonly LossState[];
  /** Who owns each town now, the claimed outer towns included (#505). */
  townOwners: readonly { space: SpaceId; seat: number }[];
  /** The name of every town on the map, unclaimed ones included (#457). */
  townNames: readonly TownName[];
  /** What the viewing seat's hold holds. */
  supply: readonly SupplyState[];
  /** The refining lines of the viewing seat's towns, and what waits there for a Wagon. */
  townLines: readonly TownLineState[];
  townGoods: readonly TownGoodState[];
  /** When the towns' next Wagons leave, or null. */
  nextTownWagonAt: number | null;
  /** When the next upkeep is, in game time; null when the game has none. */
  nextUpkeepAt: number | null;
  /** The spaces with a damaged road (`space_damage`). */
  damaged: ReadonlySet<SpaceId>;
  /** The damaged towns and buildings, with the raids each has taken (#507). */
  damagedPlaces: readonly { space: SpaceId; kind: "town" | "building"; level: number }[];
  /** The road conditions that differ from the map's, raid damage included. */
  roads: readonly RoadCondition[];
  messages: readonly MessageView[];
  /** What the viewing seat has waiting for a bearer, in the order it leaves. */
  sendQueue: readonly QueuedSend[];
  /** The game's frozen seats. */
  frozenSeats: readonly FrozenSeat[];
  /** The open kick votes, tallied for the viewing seat: no other seat's yes is in the snapshot. */
  kickVotes: readonly KickVote[];
  /** The host seat and code, read only when the viewing seat is the host (`loadInvite`). */
  invite: Invite;
}

/** The step's two times: as stored, or for a stopped one, as if it went on at `serverTime`. */
function stepTimes(
  departedAt: number,
  arrivesAt: number,
  { pausedAt, waitingOutside }: Pick<BearerState, "pausedAt" | "waitingOutside">,
  serverTime: number,
): Pick<Travel, "departedAt" | "arrivesAt" | "waiting"> {
  if (pausedAt === null) {
    return { departedAt, arrivesAt };
  }
  const departed = serverTime - walkedMs({ departedAt, arrivesAt, pausedAt, waitingOutside }, serverTime);
  return { departedAt: departed, arrivesAt: departed + (arrivesAt - departedAt), waiting: true };
}

/** A bearer's or unit's travel on its current edge. */
export interface Travel {
  from: SpaceId;
  to: SpaceId;
  departedAt: number;
  arrivesAt: number;
  destination: SpaceId;
  /** Sent while a fight has stopped it: the two times are then as if it went on at `serverTime`. */
  waiting?: true;
}

export interface OwnBearerView {
  slot: number;
  state: BearerState["state"];
  messageId: string | null;
  /** Null while the bearer waits at the hold, and while it is lost. */
  travel: Travel | null;
  /** Sent for a `lost` bearer only: when it is due back, null while a raider is on the hold. */
  returnsAt?: number | null;
}

export interface OtherBearerView {
  seat: number;
  travel: Travel;
}

export interface OwnUnitView {
  id: string;
  kind: UnitKind;
  /** The space the unit is in: while travelling, the one it left. */
  space: SpaceId;
  /** Null while the unit is not moving. */
  travel: Travel | null;
  /** The last four are sent for Soldiers only. */
  health?: number;
  /** A Soldier's full health in this game. */
  maxHealth?: number;
  fighting?: boolean;
  /** Where the Soldier goes on to after its fight; null when nowhere. */
  heldDestination?: SpaceId | null;
}

/** Another seat's unit, seen because the space it is in is in vision. */
export interface AllyUnitView extends OwnUnitView {
  seat: number;
}

export interface OwnBuilderView {
  slot: number;
  /** `away`: alive and out of the seat's vision (#554). */
  state: BuilderState["state"] | "away";
  /** The job it is on; null when free, going home or lost. */
  jobId: string | null;
  /** Where it is (its hold while at home); null while away or lost. */
  space: SpaceId | null;
  /** Null unless it is walking in vision. */
  travel: Travel | null;
  /** What it is repairing and when that is done; null when nothing, and while away or lost. */
  repair: Repair | null;
  /** Sent for a `lost` Builder only: when it is due back, null while a raider is on the hold. */
  returnsAt?: number | null;
}

export interface OtherBuilderView {
  seat: number;
  space: SpaceId;
  travel: Travel | null;
}

/** How far a site is: `doneMs` is `workDoneMs`, plus the time since `countingSince` up to `capMs`. */
export interface SiteProgress {
  workDoneMs: number;
  /** Null while nobody is building. */
  countingSince: number | null;
  /** How far the materials there allow, of `totalMs`. */
  capMs: number;
  totalMs: number;
  /** When it will be finished, null unless it is being built with all its materials there. */
  finishesAt: number | null;
}

/** A site or building of the viewing seat. */
export interface OwnBuildingView {
  space: SpaceId;
  kind: BuildingKind;
  built: boolean;
  /** Whether it is on the map for every seat: a site is from when a Builder has arrived. */
  onMap: boolean;
  /** Where its Builder and Wagons stop: `space`, except for a fishery. */
  access: SpaceId;
  /** Sent for a site only: what it takes and what of that has arrived. */
  cost?: GoodAmount[];
  arrived?: GoodAmount[];
  /** Sent for a site only; null while its space is out of the seat's vision. */
  progress?: SiteProgress | null;
  /** Sent for a finished building only: what it sends and when its next Wagon leaves. */
  makes?: GoodAmount;
  nextWagonAt?: number | null;
}

/** Another seat's site or building, as every seat sees it. */
export interface OtherBuildingView {
  seat: number;
  space: SpaceId;
  kind: BuildingKind;
  built: boolean;
}

/** One job of the viewing seat's queue. */
export interface BuildView {
  id: string;
  kind: JobKind;
  /** Sent for a `build` job only. */
  building?: BuildingKind;
  space: SpaceId;
  /** Locked in its place. */
  started: boolean;
  /** Its Builder was lost; nobody goes until it is resumed. */
  paused: boolean;
}

export interface EnemyView {
  id: string;
  space: SpaceId;
  /** These three are sent only while it is fighting. */
  health?: number;
  maxHealth?: number;
  fighting?: true;
}

/** An own Wagon while the space it is in is in vision. */
export interface SeenWagonView {
  id: string;
  away?: undefined;
  travel: Travel;
  cargo: GoodAmount[];
  /** When it reaches its destination if nothing changes. */
  arrivesAt: number;
}

/** An own Wagon out of the seat's vision (#586): nothing of where it is or when it arrives. */
export interface AwayWagonView {
  id: string;
  away: true;
  travel?: undefined;
  destination: SpaceId;
  cargo: GoodAmount[];
  arrivesAt?: undefined;
}

export type OwnWagonView = SeenWagonView | AwayWagonView;

export interface OtherWagonView {
  id: string;
  seat: number;
  travel: Travel;
  cargo: GoodAmount[];
}

/** A unit, bearer or Wagon the viewing seat lost. */
export interface LossView {
  unitId: string;
  kind: UnitKind | "bearer" | "builder" | "wagon" | "raid";
  /** Sent for a Wagon, what it carried, and for a raid, what was taken. */
  cargo?: GoodAmount[];
  /** Sent for a raid only: what it took from (#507). */
  from?: "town" | "site";
  /** Sent only for a unit disbanded for its upkeep, with the goods that ran short (#509). */
  disbanded?: { missing: Good[] };
  space: SpaceId | null;
  lostAt: number;
}

/** The viewing seat's own intel on one space. */
export interface IntelView {
  space: SpaceId;
  /** At `serverTime`, from 0 to 1000000 (full). */
  level: number;
  /** True while one of the seat's Scouts is scouting the space. */
  rising: boolean;
  /** When the level reaches full (rising) or 0 (draining) if nothing changes; null while a Scout holds it full. */
  changesAt: number | null;
}

/** The viewing seat's next upkeep (#509). Each list is in `GOODS` order and leaves out a good with nothing. */
export interface UpkeepView {
  /** When it is, in game time; null when the game has none. */
  nextAt: number | null;
  /** What all of the seat's units cost. */
  cost: GoodAmount[];
  /** How much of each good the supply alone lacks; empty when it covers the cost. */
  short: GoodAmount[];
  /** How much of the cost's goods the seat's Wagons in sight should bring to its hold before then. */
  arriving: GoodAmount[];
}

/** One good of the viewing seat's supply. */
export interface SupplyView {
  good: Good;
  amount: number;
  cap: number;
}

export interface FightState {
  space: SpaceId;
  attacker: FightSide;
}

/** A running fight and what applies to it (#572). */
export interface RunningFightView extends FightModifiers {
  space: SpaceId;
}

/** The public places, each town with its name, the same for every seat (#457). */
export type PlacesView = Omit<MapPlaces, "towns"> & { towns: (MapPlaces["towns"][number] & { name: string })[] };

export interface SeatView {
  serverTime: number;
  /** The game clock's speed multiplier (1 is real time); the same for every seat. */
  clockSpeed: number;
  /** True while the game clock is paused; the same for every seat. */
  clockPaused: boolean;
  revision: number;
  /** How often the client should refresh, in milliseconds; null when the client uses its own default. */
  refreshIntervalMs: number | null;
  seat: number;
  map: {
    /**
     * A tag for `spaces`, `terrain` and `deposits`, which never change after creation (#341). The view route leaves all
     * three out when the client names this tag in `?map=`, so a client is sent them once.
     */
    version: string;
    spaces: readonly SpaceId[];
    terrain: Readonly<Record<SpaceId, Terrain>>;
    /** The kind of deposit on each space that has one; like terrain, every seat sees all of them (#395). */
    deposits: Readonly<Record<SpaceId, DepositKind>>;
    edges: readonly Edge[];
    /** The spaces with a damaged road, in map order; the same for every seat. */
    damaged: SpaceId[];
    /**
     * The damaged towns and buildings, in map order, the same for every seat (#507): `level` of `maxLevel`, at which it
     * stops.
     */
    damagedPlaces: { space: SpaceId; kind: "town" | "building"; level: number; maxLevel: number }[];
    /** The market, the capital and every seat's holds and towns: public like terrain and roads (2026-12-16). */
    places: PlacesView;
    /** Where each seat's building range lies, the same for every seat (`buildAreas`). */
    buildAreas: BuildArea[];
  };
  units: {
    own: OwnUnitView[];
    allies: AllyUnitView[];
    enemies: EnemyView[];
    builders: OwnBuilderView[];
    /** Other seats' Builders. */
    otherBuilders: OtherBuilderView[];
    bearers: OwnBearerView[];
    /** Other seats' bearers. */
    others: OtherBearerView[];
  };
  /** The running fights in the seat's vision, in map order: those whose enemy it is sent with `fighting`. */
  fights: RunningFightView[];
  /** The viewing seat's build queue, in order (#530). */
  builds: BuildView[];
  /** The seat's sites and buildings (#506), and the others' that are on the map. */
  buildings: {
    own: OwnBuildingView[];
    others: OtherBuildingView[];
  };
  /** Training at the viewing seat's hold (#508). */
  training: TrainingView;
  wagons: {
    own: OwnWagonView[];
    /** Other seats' Wagons. */
    others: OtherWagonView[];
  };
  /** The spaces in the viewing seat's vision, in map order (decided 2026-11-29, #202). */
  vision: SpaceId[];
  intel: IntelView[];
  messages: MessageView[];
  /** The viewing seat's orders and messages waiting for a free bearer (#496), and the most it can hold. */
  sendQueue: { limit: number; items: QueuedSendView[] };
  /** The viewing seat's destroyed units, oldest first. */
  losses: LossView[];
  /** Every good of the viewing seat's own supply, in `GOODS` order (#502). */
  supply: SupplyView[];
  upkeep: UpkeepView;
  /** The viewing seat's own towns, in map order (#504). */
  towns: TownView[];
  /** The request settings a line can have besides never, the most a day first. */
  requestChoices: RequestChoice[];
  /** The other seats that are frozen, in seat order (#301). */
  frozenSeats: FrozenSeat[];
  /** The open kick votes, in target seat order (#300); the one with `target` equal to `seat` is against this seat. */
  kickVotes: KickVote[];
  /** Whether this seat is the game's host (#302). */
  isHost: boolean;
  /** The game's invite code as `XXXX-XXXX`; null for every seat but the host, and when the server has no key for it. */
  inviteCode: string | null;
}

/**
 * The seat's own sites and buildings and, of the others', only those on the map, with nothing of what they store or how
 * far they are. An own site's progress goes only while its space is in vision (designer, 2026-12-31).
 */
function buildingViews(snapshot: WorldSnapshot, seat: number, vision: ReadonlySet<SpaceId>): SeatView["buildings"] {
  const { config } = snapshot;
  const own: OwnBuildingView[] = [];
  const others: OtherBuildingView[] = [];
  for (const building of snapshot.buildings) {
    const { space, kind, access, built } = building;
    if (building.seat !== seat) {
      if (building.revealed) {
        others.push({ seat: building.seat, space, kind, built });
      }
      continue;
    }
    const entry = { space, kind, built, onMap: building.revealed, access };
    if (built) {
      const level = snapshot.damagedPlaces.find((place) => place.kind === "building" && place.space === space)?.level;
      own.push({ ...entry, makes: buildingOutput(config, kind, level ?? 0), nextWagonAt: building.nextOutputAt });
      continue;
    }
    let progress: SiteProgress | null = null;
    if (vision.has(space)) {
      const { workDoneMs, countedAt } = building;
      const capMs = buildCapMs(config, kind, building.arrived);
      const totalMs = buildMs(config);
      progress = {
        workDoneMs,
        countingSince: countedAt,
        capMs,
        totalMs,
        finishesAt: countedAt === null || capMs < totalMs ? null : countedAt + totalMs - workDoneMs,
      };
    }
    own.push({ ...entry, cost: buildCost(config, kind), arrived: inGoodsOrder(building.arrived), progress });
  }
  return { own, others };
}

/** Only the seat's own units, supply and Wagons in sight go in. */
function upkeepView(snapshot: WorldSnapshot, seat: number, ownWagons: readonly OwnWagonView[]): UpkeepView {
  const nextAt = snapshot.nextUpkeepAt;
  const cost = upkeepTotal(snapshot.config, snapshot.units.filter((unit) => unit.seat === seat).map((unit) => unit.kind));
  const mine = new Map(snapshot.supply.filter((entry) => entry.seat === seat).map((entry) => [entry.good, entry.amount]));
  const short = cost.flatMap(({ good, amount }) => {
    const held = mine.get(good) ?? 0;
    return held < amount ? [{ good, amount: amount - held }] : [];
  });
  const hold = snapshot.map.holdForSeat(seat);
  // A Wagon due at the very moment is too late: the upkeep was queued long before its last hop.
  const coming = ownWagons
    .flatMap((wagon) =>
      !wagon.away && wagon.travel.destination === hold && nextAt !== null && wagon.arrivesAt < nextAt ? wagon.cargo : [],
    );
  const arriving = cost.flatMap(({ good }) => {
    const amount = coming.reduce((sum, entry) => (entry.good === good ? sum + entry.amount : sum), 0);
    return amount > 0 ? [{ good, amount }] : [];
  });
  return { nextAt, cost, short, arriving };
}

/**
 * The public places, each town with the seat that owns it now: a claim is told to every seat at once, wherever its
 * vision is (designer, #505). The reservation is the map's. Every town has a name (#457).
 */
function placesOf({ map, townOwners, townNames }: WorldSnapshot): PlacesView {
  const owners = new Map(townOwners.map((town) => [town.space, town.seat]));
  const names = new Map(townNames.map((town) => [town.space, town.name]));
  return {
    ...map.places,
    towns: map.places.towns.map((town) => {
      const name = names.get(town.space);
      if (name === undefined) {
        throw new Error(`The town on ${town.space} has no name`);
      }
      return { ...town, seat: owners.get(town.space) ?? town.seat, name };
    }),
  };
}

/** The viewing seat's towns. Filtered again, though only the seat's own rows are read, and field by field. */
function townViews(snapshot: WorldSnapshot, seat: number): TownView[] {
  const lines = snapshot.townLines.filter((line) => line.seat === seat);
  return snapshot.map.spaces
    .filter((space) => lines.some((line) => line.space === space))
    .map((space) => ({
      space,
      nextWagonAt: snapshot.nextTownWagonAt,
      leaving: inGoodsOrder(
        snapshot.townGoods.filter((held) => held.seat === seat && held.space === space && held.amount > 0),
      ),
      lines: RAW_GOODS.flatMap((good) =>
        lines
          .filter((line) => line.space === space && line.good === good)
          .map((line) => ({
            good,
            output: REFINES[good],
            stored: line.stored,
            capacity: snapshot.config.town_line_storage,
            working: line.doneAt !== null,
            doneAt: line.doneAt,
            requestHours: line.requestHours,
            disabled: line.disabled,
          })),
      ),
    }));
}

export function travelOf(bearer: BearerState, serverTime: number): Travel | null {
  const { route, fromIndex, toIndex, departedAt, arrivesAt } = bearer;
  if (route === null || fromIndex === null || toIndex === null || departedAt === null || arrivesAt === null) {
    return null;
  }
  const from = route[fromIndex];
  const to = route[toIndex];
  const destination = bearer.state === "returning" ? route[0] : route[route.length - 1];
  if (from === undefined || to === undefined || destination === undefined) {
    return null;
  }
  return { from, to, ...stepTimes(departedAt, arrivesAt, bearer, serverTime), destination };
}

/** What a unit's entry needs besides the unit. */
export interface FightSources {
  serverTime: number;
  config: Pick<Ruleset, "soldier_health" | "raider_health">;
  /** The spaces where a fight is running. */
  fights: ReadonlySet<SpaceId>;
}

export function ownUnitView(unit: UnitState, { config, fights }: FightSources): OwnUnitView {
  const { id, kind, space, destination, nextSpace, departedAt, arrivesAt, damage, heldDestination } = unit;
  const travel =
    destination === null || nextSpace === null || departedAt === null || arrivesAt === null
      ? null
      : { from: space, to: nextSpace, departedAt, arrivesAt, destination };
  if (kind !== "soldier") {
    return { id, kind, space, travel };
  }
  const health = config.soldier_health - damage;
  const maxHealth = config.soldier_health;
  return { id, kind, space, travel, health, maxHealth, fighting: fights.has(space), heldDestination };
}

export function builderTravel(builder: BuilderState, serverTime: number): Travel | null {
  const { space, nextSpace, destination, departedAt, arrivesAt } = builder;
  if (space === null || nextSpace === null || destination === null || departedAt === null || arrivesAt === null) {
    return null;
  }
  return { from: space, to: nextSpace, ...stepTimes(departedAt, arrivesAt, builder, serverTime), destination };
}

/**
 * The seat's Builders and, of the others', those a bearer in their place would be seen as, field by field. An own one is
 * sent live only while the space it is in is in vision, as a bearer is; out of it, only that it is away and its job
 * (#554).
 */
function builderViews(
  snapshot: WorldSnapshot,
  seat: number,
  vision: ReadonlySet<SpaceId>,
): Pick<SeatView["units"], "builders" | "otherBuilders"> {
  const builders: OwnBuilderView[] = [];
  const otherBuilders: OtherBuilderView[] = [];
  const hold = snapshot.map.holdForSeat(seat);
  const raiderAtHold = snapshot.enemies.some((enemy) => enemy.space === hold);
  for (const builder of snapshot.builders) {
    const { slot, state, jobId, repair } = builder;
    const travel = builderTravel(builder, snapshot.serverTime);
    if (builder.seat === seat) {
      const space = state === "at_hold" ? hold : builder.space;
      const unknown = { slot, jobId, space: null, travel: null, repair: null };
      if (state === "lost") {
        builders.push({ ...unknown, state, returnsAt: raiderAtHold ? null : builder.lostUntil });
      } else if (space !== null && vision.has(space)) {
        builders.push({ slot, state, jobId, space, travel, repair });
      } else {
        builders.push({ ...unknown, state: "away" });
      }
    } else if (builder.space !== null && vision.has(builder.space)) {
      // Not at its own hold: a bearer is not shown waiting there.
      if (travel !== null || builder.space !== snapshot.map.holdForSeat(builder.seat)) {
        otherBuilders.push({ seat: builder.seat, space: builder.space, travel });
      }
    }
  }
  return { builders, otherBuilders };
}

/** What applies to each running fight the seat can see. */
function fightViews(snapshot: WorldSnapshot, vision: ReadonlySet<SpaceId>): RunningFightView[] {
  const { map, config, units, fights } = snapshot;
  return fights
    .filter(({ space }) => vision.has(space))
    .sort((a, b) => map.indexOf(a.space) - map.indexOf(b.space))
    .map(({ space, attacker }) => {
      const seats = units.filter((unit) => unit.kind === "soldier" && unit.space === space).map((unit) => unit.seat);
      return { space, ...fightModifiers(config, map, space, attacker, seats) };
    });
}

/** An enemy's entry, field by field, so nothing else a stored enemy gains later is sent by accident. */
export function enemyView({ id, space, damage }: EnemyState, { config, fights }: FightSources): EnemyView {
  if (!fights.has(space)) {
    return { id, space };
  }
  return { id, space, health: config.raider_health - damage, maxHealth: config.raider_health, fighting: true };
}

function wagonTravel(wagon: WagonState, serverTime: number): Travel {
  const { space, nextSpace, destination, departedAt, arrivesAt } = wagon;
  return { from: space, to: nextSpace, ...stepTimes(departedAt, arrivesAt, wagon, serverTime), destination };
}

/**
 * The seat's Wagons and, of the others', those in the spaces it sees, field by field. An own one out of vision keeps only
 * its destination and cargo (#586).
 */
function wagonViews(snapshot: WorldSnapshot, seat: number, vision: ReadonlySet<SpaceId>): SeatView["wagons"] {
  const own: OwnWagonView[] = [];
  const others: OtherWagonView[] = [];
  const pace = wagonPace(snapshot.config);
  for (const wagon of snapshot.wagons) {
    const { id } = wagon;
    if (wagon.seat === seat) {
      if (!vision.has(wagon.space)) {
        own.push({ id, away: true, destination: wagon.destination, cargo: inGoodsOrder(wagon.cargo) });
        continue;
      }
      const travel = wagonTravel(wagon, snapshot.serverTime);
      const rest = routeTimeMs(pace, snapshot.map, snapshot.roads, travel.to, travel.destination);
      own.push({ id, travel, cargo: inGoodsOrder(wagon.cargo), arrivesAt: travel.arrivesAt + rest });
    } else if (vision.has(wagon.space)) {
      const travel = wagonTravel(wagon, snapshot.serverTime);
      others.push({ id, seat: wagon.seat, travel, cargo: inGoodsOrder(wagon.cargo) });
    }
  }
  return { own, others };
}

/** The one space a bearer is in: its hold while waiting, the space it left until it arrives while travelling. */
function spaceOf(map: WorldMap, bearer: BearerState, travel: Travel | null): SpaceId {
  return travel === null ? map.holdForSeat(bearer.seat) : travel.from;
}

/** The seat's own intel levels at the snapshot's time. A level that has drained away is left out. */
export function intelOf(
  snapshot: Pick<WorldSnapshot, "config" | "intel" | "map" | "serverTime">,
  seat: number,
): IntelView[] {
  const entries: IntelView[] = [];
  for (const state of snapshot.intel) {
    if (state.seat !== seat) {
      continue;
    }
    const { space, rising } = state;
    const ground = intelGround(snapshot.map, space);
    const level = intelLevelAt(snapshot.config, ground, state, snapshot.serverTime);
    if (level > 0 || rising) {
      const held = rising && level === FULL_INTEL;
      const changesAt = held ? null : intelChangesAt(snapshot.config, ground, state);
      entries.push({ space, level, rising, changesAt });
    }
  }
  return entries;
}

/** Builds what `seat` may know. Pure: no I/O. */
export function buildView(snapshot: WorldSnapshot, seat: number): SeatView {
  const vision = visionOf(snapshot, seat);
  const wagons = wagonViews(snapshot, seat, vision);
  const bearers: OwnBearerView[] = [];
  const others: OtherBearerView[] = [];
  const hold = snapshot.map.holdForSeat(seat);
  const raiderAtHold = snapshot.enemies.some((enemy) => enemy.space === hold);
  for (const bearer of snapshot.bearers) {
    if (bearer.state === "lost") {
      // Its owner's only, and only that it is gone and when it is due back.
      if (bearer.seat === seat) {
        const returnsAt = raiderAtHold ? null : bearer.lostUntil;
        bearers.push({ slot: bearer.slot, state: "lost", messageId: null, travel: null, returnsAt });
      }
      continue;
    }
    const travel = travelOf(bearer, snapshot.serverTime);
    if (!vision.has(spaceOf(snapshot.map, bearer, travel))) {
      continue;
    }
    if (bearer.seat === seat) {
      bearers.push({ slot: bearer.slot, state: bearer.state, messageId: bearer.messageId, travel });
    } else if (travel !== null) {
      // An order's bearer heads for the space its unit is in, which this seat may not be able to see (#198).
      const masked = bearer.orderId !== null && bearer.state === "outbound";
      others.push({ seat: bearer.seat, travel: masked ? { ...travel, destination: travel.to } : travel });
    }
  }
  const intel = intelOf(snapshot, seat);
  // The enemy filter below tests vision as well as full intel. The vision test decides nothing extra while a Scout's
  // reach (`SCOUT_REACH_HOPS`) is at most `unit_vision_radius_hops` (at least 1), since intel stays full only while the
  // Scout is there. It is kept because it is the designer's rule (2026-11-29), and it starts to matter if the reach
  // outgrows unit vision or intel can be full outside vision (QA "set intel", `qa.ts`).
  const full = new Set(intel.filter((entry) => entry.level === FULL_INTEL).map((entry) => entry.space));
  const fights = new Set(snapshot.fights.map((fight) => fight.space));
  const sources: FightSources = { serverTime: snapshot.serverTime, config: snapshot.config, fights };
  return {
    serverTime: snapshot.serverTime,
    clockSpeed: snapshot.clockSpeed,
    clockPaused: snapshot.clockPaused,
    revision: snapshot.revision,
    refreshIntervalMs: snapshot.refreshIntervalMs,
    seat,
    // The whole map is public. Only edges with a road are listed: which spaces are neighbours follows from their hexes.
    map: {
      version: snapshot.map.version,
      spaces: snapshot.map.spaces,
      terrain: snapshot.map.terrain,
      deposits: snapshot.map.deposits,
      edges: currentEdges(snapshot.map, snapshot.roads),
      places: placesOf(snapshot),
      buildAreas: buildAreas(snapshot.config, snapshot.map, snapshot.townOwners),
      damaged: snapshot.map.spaces.filter((space) => snapshot.damaged.has(space)),
      // Field by field, as for enemies.
      damagedPlaces: snapshot.map.spaces.flatMap((at) =>
        snapshot.damagedPlaces
          .filter(({ space }) => space === at)
          .map(({ space, kind, level }) => ({ space, kind, level, maxLevel: snapshot.config.raid_damage_steps })),
      ),
    },
    units: {
      own: snapshot.units.filter((unit) => unit.seat === seat).map((unit) => ownUnitView(unit, sources)),
      allies: snapshot.units
        .filter((unit) => unit.seat !== seat && vision.has(unit.space))
        .map((unit) => ({ seat: unit.seat, ...ownUnitView(unit, sources) })),
      enemies: snapshot.enemies
        .filter((enemy) => vision.has(enemy.space) && (full.has(enemy.space) || fights.has(enemy.space)))
        .map((enemy) => enemyView(enemy, sources)),
      ...builderViews(snapshot, seat, vision),
      bearers,
      others,
    },
    fights: fightViews(snapshot, vision),
    // Filtered again, though only the seat's own rows are read, and field by field.
    builds: snapshot.builds
      .filter((job) => job.seat === seat)
      .map(({ id, kind, building, space, started, paused }) => ({
        id,
        kind,
        ...(building === null ? {} : { building }),
        space,
        started,
        paused,
      })),
    buildings: buildingViews(snapshot, seat, vision),
    training: {
      limit: snapshot.config.training_queue_limit,
      units: UNIT_KINDS.map((kind) => ({
        kind,
        durationMs: trainingMs(snapshot.config, kind),
        cost: trainingCost(snapshot.config, kind),
      })),
      // Filtered again, as for builds.
      queue: snapshot.training
        .filter((job) => job.seat === seat)
        .map(({ id, kind, finishesAt }) => ({ id, kind, finishesAt })),
    },
    wagons,
    vision: snapshot.map.spaces.filter((space) => vision.has(space)),
    intel,
    // Filtered again: only the sender is told of a destroyed bearer, and not of a delivery it has learned of.
    messages: snapshot.messages
      .filter((message) => message.fromSeat === seat || (message.toSeat === seat && message.deliveredAt !== null))
      .map(({ bearerKilled, ...message }) =>
        bearerKilled === true && message.fromSeat === seat && message.deliveredAt === null
          ? { ...message, bearerKilled }
          : message,
      ),
    // Filtered again, though only the seat's own rows are read, and field by field.
    sendQueue: {
      limit: snapshot.config.send_queue_limit,
      items: snapshot.sendQueue.filter((item) => item.seat === seat).map(queuedSendView),
    },
    // Filtered again, though only the seat's own rows are read, and field by field.
    losses: snapshot.losses
      .filter((loss) => loss.seat === seat)
      .map(({ unitId, kind, space, lostAt, cargo, missing, robbed }) => ({
        unitId,
        kind,
        space,
        lostAt,
        ...(kind === "wagon" || kind === "raid" ? { cargo: inGoodsOrder(cargo ?? []) } : {}),
        ...(robbed === undefined ? {} : { from: robbed }),
        ...(missing === undefined ? {} : { disbanded: { missing: [...missing] } }),
      })),
    // Filtered again, as for losses. A good with no row is at zero.
    supply: GOODS.map((good) => ({
      good,
      amount: snapshot.supply.find((entry) => entry.seat === seat && entry.good === good)?.amount ?? 0,
      cap: supplyCap(snapshot.config, good),
    })),
    upkeep: upkeepView(snapshot, seat, wagons.own),
    towns: townViews(snapshot, seat),
    requestChoices: requestChoices(snapshot.config),
    // Field by field, as for enemies.
    frozenSeats: snapshot.frozenSeats
      .filter((frozen) => frozen.seat !== seat)
      .map((frozen) => ({ seat: frozen.seat, reason: frozen.reason })),
    // Field by field again. The target never has a yes on its own vote.
    kickVotes: snapshot.kickVotes
      .map(({ voteId, target, yes, needed, youVoted }) => ({
        voteId,
        target,
        yes,
        needed,
        youVoted: target !== seat && youVoted,
      }))
      .sort((a, b) => a.target - b.target),
    // Filtered again, as for enemies.
    isHost: snapshot.invite.hostSeat === seat,
    inviteCode: snapshot.invite.hostSeat === seat ? snapshot.invite.code : null,
  };
}

/** A waiting item as its owner gets it: without its seat and its send command's key. */
function queuedSendView(item: QueuedSend): QueuedSendView {
  if (item.kind === "order") {
    return { id: item.id, kind: item.kind, unitId: item.unitId, destination: item.destination };
  }
  const { id, kind, toSeat, body, place } = item;
  return { id, kind, toSeat, body, ...(place === undefined ? {} : { place }) };
}

export interface BearerDbRow {
  seat: number;
  slot: number;
  state: BearerState["state"];
  message_id: string | null;
  order_id: string | null;
  route: SpaceId[] | null;
  from_index: number | null;
  to_index: number | null;
  departed_at: string | null;
  arrives_at: string | null;
  paused_at: string | null;
  waiting_outside: boolean;
  lost_until: string | null;
}

export interface UnitDbRow {
  seat: number;
  id: string;
  kind: UnitKind;
  space: SpaceId;
  destination: SpaceId | null;
  next_space: SpaceId | null;
  departed_at: string | null;
  arrives_at: string | null;
  damage: number;
  held_destination: SpaceId | null;
}

export interface IntelDbRow {
  seat: number;
  space: SpaceId;
  level: number;
  since: string;
  rising: boolean;
}

const toNumber = (value: string | null): number | null => (value === null ? null : Number(value));

export function bearerStateOf(row: BearerDbRow): BearerState {
  return {
    seat: row.seat,
    slot: row.slot,
    state: row.state,
    messageId: row.message_id,
    orderId: row.order_id,
    route: row.route,
    fromIndex: row.from_index,
    toIndex: row.to_index,
    departedAt: toNumber(row.departed_at),
    arrivesAt: toNumber(row.arrives_at),
    pausedAt: toNumber(row.paused_at),
    waitingOutside: row.waiting_outside,
    lostUntil: toNumber(row.lost_until),
  };
}

export function unitStateOf(row: UnitDbRow): UnitState {
  return {
    seat: row.seat,
    id: row.id,
    kind: row.kind,
    space: row.space,
    destination: row.destination,
    nextSpace: row.next_space,
    departedAt: toNumber(row.departed_at),
    arrivesAt: toNumber(row.arrives_at),
    damage: row.damage,
    heldDestination: row.held_destination,
  };
}

interface BuilderDbRow {
  seat: number;
  slot: number;
  state: BuilderState["state"];
  job_id: string | null;
  space: SpaceId | null;
  destination: SpaceId | null;
  next_space: SpaceId | null;
  departed_at: string | null;
  arrives_at: string | null;
  paused_at: string | null;
  waiting_outside: boolean;
  lost_until: string | null;
  repairing: SpaceId | null;
  /** When its repair is done, from the damaged space's row (`repairs.ts`). */
  repair_done_at: string | null;
}

/** Every Builder of the game. Unfiltered: `buildView` decides who is sent what. */
export async function loadBuilders(db: pg.Pool | pg.PoolClient, gameId: string): Promise<BuilderState[]> {
  // The done time is worked out as `repairs.ts` queues it.
  const result = await db.query<BuilderDbRow>(
    `SELECT b.seat, b.slot, b.state, b.job_id, b.space, b.destination, b.next_space, b.departed_at, b.arrives_at,
       b.paused_at, b.waiting_outside, b.lost_until, b.repairing,
       d.counted_at + (d.work_left_ms + d.workers - 1) / d.workers AS repair_done_at
     FROM builders b LEFT JOIN space_damage d
       ON d.game_id = b.game_id AND d.space = b.repairing AND d.kind = b.repairing_kind AND d.workers > 0
     WHERE b.game_id = $1 ORDER BY b.seat, b.slot`,
    [gameId],
  );
  return result.rows.map((row) => ({
    seat: row.seat,
    slot: row.slot,
    state: row.state,
    jobId: row.job_id,
    space: row.space,
    destination: row.destination,
    nextSpace: row.next_space,
    departedAt: toNumber(row.departed_at),
    arrivesAt: toNumber(row.arrives_at),
    pausedAt: toNumber(row.paused_at),
    waitingOutside: row.waiting_outside,
    lostUntil: toNumber(row.lost_until),
    repair:
      row.repairing === null || row.repair_done_at === null
        ? null
        : { space: row.repairing, doneAt: Number(row.repair_done_at) },
  }));
}

/** One seat's build queue, or with no seat every seat's, in seat and queue order. */
export async function loadBuilds(db: pg.Pool | pg.PoolClient, gameId: string, seat?: number): Promise<JobState[]> {
  const result = await db.query<JobState>(
    `SELECT seat, id, kind, building, space, started, paused FROM build_jobs
     WHERE game_id = $1 AND ($2::int IS NULL OR seat = $2) ORDER BY seat, position`,
    [gameId, seat ?? null],
  );
  return result.rows;
}

/** Every site and building of the game. Unfiltered: `buildView` decides who is sent what. */
async function loadBuildings(client: pg.PoolClient, gameId: string): Promise<BuildingState[]> {
  const rows = await client.query<{
    seat: number;
    id: string;
    space: SpaceId;
    kind: BuildingKind;
    access: SpaceId;
    built: boolean;
    revealed: boolean;
    work_done_ms: string;
    counted_at: string | null;
    next_output_at: string | null;
  }>(
    `SELECT b.seat, b.id, b.space, b.kind, b.access, b.built, b.revealed, b.work_done_ms, b.counted_at,
       e.due_at AS next_output_at
     FROM buildings b
     LEFT JOIN events e ON e.game_id = b.game_id AND e.kind = $2 AND e.payload->>'siteId' = b.id::text
     WHERE b.game_id = $1 ORDER BY b.seat, b.space`,
    [gameId, BUILDING_OUTPUT],
  );
  const arrived = await client.query<GoodAmount & { place_id: string }>(
    "SELECT place_id, good, amount FROM stores WHERE game_id = $1 AND place_kind = 'site'",
    [gameId],
  );
  return rows.rows.map((row) => ({
    seat: row.seat,
    space: row.space,
    kind: row.kind,
    access: row.access,
    built: row.built,
    nextOutputAt: toNumber(row.next_output_at),
    revealed: row.revealed,
    workDoneMs: Number(row.work_done_ms),
    countedAt: toNumber(row.counted_at),
    arrived: arrived.rows.filter((entry) => entry.place_id === row.id).map(({ good, amount }) => ({ good, amount })),
  }));
}

/** One seat's training queue, in order. */
async function loadTraining(db: pg.Pool | pg.PoolClient, gameId: string, seat: number): Promise<TrainingState[]> {
  const result = await db.query<{ seat: number; id: string; kind: UnitKind; finishes_at: string | null }>(
    "SELECT seat, id, kind, finishes_at FROM training_jobs WHERE game_id = $1 AND seat = $2 ORDER BY position",
    [gameId, seat],
  );
  return result.rows.map((row) => ({
    seat: row.seat,
    id: row.id,
    kind: row.kind,
    finishesAt: toNumber(row.finishes_at),
  }));
}

/** Every unit of the game, as `unitStateOf` reads it, with the order number for the QA reveal. */
export async function loadUnitRows(db: pg.Pool | pg.PoolClient, gameId: string): Promise<(UnitDbRow & { order_seq: string | null })[]> {
  const result = await db.query<UnitDbRow & { order_seq: string | null }>(
    `SELECT seat, id, kind, space, destination, next_space, departed_at, arrives_at, damage, held_destination,
       order_seq
     FROM units WHERE game_id = $1 ORDER BY seat, id`,
    [gameId],
  );
  return result.rows;
}

/** Every Wagon under way, with its cargo. Unfiltered: `buildView` decides who is sent which. */
async function loadWagons(client: pg.PoolClient, gameId: string): Promise<WagonState[]> {
  const rows = await client.query<{
    seat: number;
    id: string;
    space: SpaceId;
    destination: SpaceId;
    next_space: SpaceId;
    departed_at: string;
    arrives_at: string;
    paused_at: string | null;
    waiting_outside: boolean;
  }>(
    `SELECT seat, id, space, destination, next_space, departed_at, arrives_at, paused_at, waiting_outside
     FROM wagons WHERE game_id = $1 ORDER BY seat, id`,
    [gameId],
  );
  const cargo = await client.query<GoodAmount & { place_id: string }>(
    "SELECT place_id, good, amount FROM stores WHERE game_id = $1 AND place_kind = 'wagon'",
    [gameId],
  );
  return rows.rows.map((row) => ({
    seat: row.seat,
    id: row.id,
    space: row.space,
    destination: row.destination,
    nextSpace: row.next_space,
    departedAt: Number(row.departed_at),
    arrivesAt: Number(row.arrives_at),
    pausedAt: toNumber(row.paused_at),
    waitingOutside: row.waiting_outside,
    cargo: cargo.rows.filter((entry) => entry.place_id === row.id),
  }));
}

/** The running fights of a game. */
export async function loadFights(db: pg.Pool | pg.PoolClient, gameId: string): Promise<FightState[]> {
  const result = await db.query<FightState>("SELECT space, attacker FROM fights WHERE game_id = $1 ORDER BY space", [
    gameId,
  ]);
  return result.rows;
}

export function intelStateOf(row: IntelDbRow): SeatIntelState {
  return { seat: row.seat, space: row.space, level: row.level, since: Number(row.since), rising: row.rising };
}

/** Every frozen seat of the game, in seat order. Unfiltered: `buildView` drops the viewing seat's own. */
export async function loadFrozenSeats(db: pg.Pool | pg.PoolClient, gameId: string): Promise<FrozenSeat[]> {
  const result = await db.query<FrozenSeat>(
    `SELECT index AS seat, frozen_reason AS reason FROM seats
     WHERE game_id = $1 AND frozen_reason IS NOT NULL ORDER BY index`,
    [gameId],
  );
  return result.rows;
}

/**
 * Settles the game and, under the same lock, records that the account opened it (the inactivity kick, MH-13). The
 * settle runs first, so an account whose time was already up is kicked and not saved by this request: then nothing is
 * recorded and the answer is false. Recording it does not bump the revision.
 *
 * A host that has no invite code gets one here (#302). That does bump the revision: a client that polled between the
 * change of host and this would otherwise be told nothing changed and never show the code.
 */
async function openAsViewer(deps: WorldDeps, gameId: string, seat: number, accountId: string): Promise<boolean> {
  const opened = await runCommand<boolean>(deps, gameId, async ({ client, game, now }) => {
    // Answered, not thrown: throwing would roll back the settle, and with it the kick.
    const held = await holdsSeat(client, gameId, seat, accountId);
    let changed = false;
    if (held) {
      await recordOpened(client, gameId, seat, now);
      const key = deps.inviteKey ?? null;
      if (key !== null && game.status === "running") {
        changed = await ensureCode(client, key, gameId, seat);
      }
    }
    return { value: held, changed };
  });
  return opened === true;
}

/**
 * Settles the game, then reads one consistent snapshot (a single repeatable-read transaction, so the revision matches
 * the data) and builds the view for `seat`. A player's request passes `viewer`, their account id: it must still hold
 * the seat after the settle, and the request counts as opening the game. With `NO_PLAYER` (QA view-as) neither happens.
 * Returns null when the game does not exist or the viewer no longer holds the seat. Events that fall due between the
 * settle and the read show up in the next view; the revision is the one the data belongs to.
 */
export async function loadView(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  viewer: SeatActor,
): Promise<SeatView | null> {
  if (viewer === NO_PLAYER) {
    if (!(await settle(deps, gameId)).found) {
      return null;
    }
  } else if (!(await openAsViewer(deps, gameId, seat, viewer))) {
    return null;
  }
  return gameTransaction(deps.pool, gameId, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async (client) => {
    const game = await loadGame(client, gameId);
    // The seat is checked again in the snapshot the view is read from: a kick may have committed since.
    if (game === null || (viewer !== NO_PLAYER && !(await holdsSeat(client, gameId, seat, viewer)))) {
      return null;
    }
    const bearerRows = await client.query<BearerDbRow>(
      `SELECT seat, slot, state, message_id, order_id, route, from_index, to_index, departed_at, arrives_at,
         paused_at, waiting_outside, lost_until
       FROM bearers WHERE game_id = $1 ORDER BY seat, slot`,
      [gameId],
    );
    const unitRows = await loadUnitRows(client, gameId);
    const enemyRows = await client.query<EnemyState>(
      "SELECT id, space, damage FROM enemies WHERE game_id = $1 ORDER BY id",
      [gameId],
    );
    const fights = await loadFights(client, gameId);
    // Only the viewing seat's rows are read at all, as for intel.
    const lossRows = await client.query<{
      seat: number;
      unit_id: string;
      kind: LossState["kind"];
      space: SpaceId | null;
      lost_at: string;
      cargo: GoodAmount[] | null;
      missing: Good[] | null;
      robbed: "town" | "site" | null;
    }>(
      `SELECT seat, unit_id, kind, space, lost_at, cargo, missing, robbed FROM losses
       WHERE game_id = $1 AND seat = $2 ORDER BY lost_at, unit_id`,
      [gameId, seat],
    );
    // Only the viewing seat's hold is read at all; `buildView` filters by seat again.
    const supplyRows = await client.query<SupplyState>(
      `SELECT t.index AS seat, s.good, s.amount FROM stores s
         JOIN seats t ON t.game_id = s.game_id AND t.hold_space = s.place_id
       WHERE s.game_id = $1 AND t.index = $2 AND s.place_kind = 'hold'`,
      [gameId, seat],
    );
    // Only the viewing seat's towns are read at all; `buildView` filters by seat again.
    const townLineRows = await client.query<{
      seat: number;
      space: SpaceId;
      good: RawGood;
      stored: number;
      request_hours: number;
      disabled: boolean;
      done_at: string | null;
    }>(
      `SELECT t.seat, l.space, l.good, COALESCE(s.amount, 0) AS stored, l.request_hours, l.disabled, l.done_at FROM towns t
         JOIN town_lines l ON l.game_id = t.game_id AND l.space = t.space
         LEFT JOIN stores s ON s.game_id = l.game_id AND s.place_kind = 'refinery' AND s.place_id = l.space
           AND s.good = l.good
       WHERE t.game_id = $1 AND t.seat = $2`,
      [gameId, seat],
    );
    const townGoodRows = await client.query<TownGoodState>(
      `SELECT t.seat, t.space, s.good, sum(s.amount)::integer AS amount FROM towns t
         JOIN stores s ON s.game_id = t.game_id AND s.place_id = t.space AND s.place_kind = 'town'
       WHERE t.game_id = $1 AND t.seat = $2 GROUP BY t.seat, t.space, s.good`,
      [gameId, seat],
    );
    // Every seat's, and only who owns which: nothing of what a town holds.
    const townOwnerRows = await client.query<{ space: SpaceId; seat: number }>(
      "SELECT space, seat FROM towns WHERE game_id = $1",
      [gameId],
    );
    const townClock = await client.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = $2 ORDER BY due_at LIMIT 1",
      [gameId, TOWN_CLOCK],
    );
    // Only the viewing seat's rows are read at all; `buildView` filters by seat again.
    const intelRows = await client.query<IntelDbRow>(
      "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1 AND seat = $2 ORDER BY space",
      [gameId, seat],
    );
    const upkeepClock = await client.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = $2 ORDER BY due_at LIMIT 1",
      [gameId, UPKEEP],
    );
    const map = await loadMap(client, gameId);
    // Raid damage is in these and in the damaged spaces, and nothing else of it is sent: not when, nor what did it.
    const damaged = await loadDamagedSpaces(client, gameId);
    const damagedPlaces = await client.query<{ space: SpaceId; kind: "town" | "building"; level: number }>(
      "SELECT space, kind, level FROM space_damage WHERE game_id = $1 AND kind <> 'road' ORDER BY space, kind",
      [gameId],
    );
    const roads = await loadRoadConditions(client, gameId, map, game.config);
    const frozenSeats = await loadFrozenSeats(client, gameId);
    const kickVotes = await loadKickVotes(client, gameId, seat);
    const messages = await queryVisibleMessages(client, gameId, seat);
    const invite = await loadInvite(client, deps.inviteKey ?? null, gameId, seat);
    // Only the viewing seat's queue is read at all; `buildView` filters by seat again.
    const sendQueue = await loadQueuedSends(client, gameId, seat);
    return buildView(
      {
        serverTime: new GameClock(game.clock, deps.wall).now(),
        clockSpeed: game.clock.speed,
        clockPaused: game.clock.paused,
        revision: game.revision,
        refreshIntervalMs: game.refreshIntervalMs,
        config: game.config,
        map,
        bearers: bearerRows.rows.map(bearerStateOf),
        units: unitRows.map(unitStateOf),
        builders: await loadBuilders(client, gameId),
        // Only the viewing seat's queue is read at all; `buildView` filters by seat again.
        builds: await loadBuilds(client, gameId, seat),
        buildings: await loadBuildings(client, gameId),
        // Only the viewing seat's queue is read at all; `buildView` filters by seat again.
        training: await loadTraining(client, gameId, seat),
        wagons: await loadWagons(client, gameId),
        enemies: enemyRows.rows,
        intel: intelRows.rows.map(intelStateOf),
        fights,
        losses: lossRows.rows.map((row) => ({
          seat: row.seat,
          unitId: row.unit_id,
          kind: row.kind,
          space: row.space,
          lostAt: Number(row.lost_at),
          ...(row.cargo === null ? {} : { cargo: row.cargo }),
          ...(row.missing === null ? {} : { missing: row.missing }),
          ...(row.robbed === null ? {} : { robbed: row.robbed }),
        })),
        supply: supplyRows.rows,
        nextUpkeepAt: upkeepClock.rows[0] === undefined ? null : Number(upkeepClock.rows[0].due_at),
        townLines: townLineRows.rows.map((row) => ({
          seat: row.seat,
          space: row.space,
          good: row.good,
          stored: row.stored,
          requestHours: row.request_hours,
          disabled: row.disabled,
          doneAt: row.done_at === null ? null : Number(row.done_at),
        })),
        townGoods: townGoodRows.rows,
        townOwners: townOwnerRows.rows,
        townNames: await loadTownNames(client, gameId),
        nextTownWagonAt: townClock.rows[0] === undefined ? null : Number(townClock.rows[0].due_at),
        damaged,
        damagedPlaces: damagedPlaces.rows,
        roads,
        messages,
        sendQueue,
        frozenSeats,
        kickVotes,
        invite,
      },
      seat,
    );
  });
}
