/**
 * The per-seat view (architecture F1): everything one seat may know right now. `buildView` is pure, so the fog rules
 * are testable without HTTP or a database; `loadView` settles the game and reads one consistent snapshot for it.
 *
 * Remove when: the designer sets the vision rule (design MH-03).
 *
 * Vision rule (placeholder until the designer sets it, design MH-03; bearers have no vision, decided 2026-11-07): a
 * space is in a seat's vision when it is within `vision_radius_hops` hops (the ruleset number) of the seat's own hold,
 * and nowhere else. Every bearer, the seat's own included, is shown only while the one space it is in is in vision: the
 * space it left until it arrives (`travel.from`), or its hold while it waits there. The far end of its road does not
 * matter, so a bearer is seen at the same distance going out and coming in. A hidden bearer is absent from the view
 * entirely. A bearer waiting at the seat's own hold is always shown to its owner (the hold is in
 * its vision). Another seat's bearer is also shown only while it is away from its hold, by edge, timing and
 * destination, never by slot, message or state, and bearers at their holds are not shown, so no seat learns another's
 * bearer count. An order's bearer heads for the space its unit is in, so while it is outbound other seats are given
 * its next space as the destination (decided 2026-11-29, #198); its owner gets the real one. Which unit and which order
 * a bearer carries are in no view. Message bodies come only from `queryVisibleMessages`, and `buildView` filters them
 * again.
 *
 * Units (design MH-02): a seat sees its own units live, everywhere. Other seats' units are not in the view at all, and
 * units add no vision, until vision and intel are built (#199). Every seat sees the terrain and each road's current
 * condition.
 */
import { GameClock } from "./clock.ts";
import { queryVisibleMessages } from "./bearers.ts";
import type { MessageView } from "./bearers.ts";
import { loadGame } from "./game.ts";
import { SPACES, TERRAIN, holdForSeat, hopDistances } from "./map.ts";
import type { Edge, SpaceId, Terrain } from "./map.ts";
import { currentEdges } from "./movement.ts";
import type { RoadCondition } from "./movement.ts";
import type { Ruleset } from "./ruleset.ts";
import { settle } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";
import { loadRoadConditions } from "./units.ts";
import type { UnitKind } from "./units.ts";

export interface BearerState {
  seat: number;
  slot: number;
  state: "at_hold" | "outbound" | "returning";
  messageId: string | null;
  /** Set while the bearer carries an order, out and back. */
  orderId: string | null;
  route: readonly SpaceId[] | null;
  fromIndex: number | null;
  toIndex: number | null;
  departedAt: number | null;
  arrivesAt: number | null;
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
}

/** Everything `buildView` needs; it may hold other seats' secrets, which is why the function filters. */
export interface WorldSnapshot {
  serverTime: number;
  revision: number;
  /** The QA refresh interval for this game in milliseconds, or null when unset. */
  refreshIntervalMs: number | null;
  config: Pick<Ruleset, "vision_radius_hops">;
  bearers: readonly BearerState[];
  units: readonly UnitState[];
  /** The road conditions this game has changed from the map's. */
  roads: readonly RoadCondition[];
  messages: readonly MessageView[];
}

/** A bearer's or unit's travel on its current edge. */
export interface Travel {
  from: SpaceId;
  to: SpaceId;
  departedAt: number;
  arrivesAt: number;
  destination: SpaceId;
}

export interface OwnBearerView {
  slot: number;
  state: BearerState["state"];
  messageId: string | null;
  /** Null while the bearer waits at the hold. */
  travel: Travel | null;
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
}

export interface SeatView {
  serverTime: number;
  revision: number;
  /** How often the client should refresh, in milliseconds; null when the client uses its own default. */
  refreshIntervalMs: number | null;
  seat: number;
  map: { spaces: readonly SpaceId[]; terrain: Readonly<Record<SpaceId, Terrain>>; edges: readonly Edge[] };
  units: { own: OwnUnitView[]; bearers: OwnBearerView[]; others: OtherBearerView[] };
  messages: MessageView[];
}

function travelOf(bearer: BearerState): Travel | null {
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
  return { from, to, departedAt, arrivesAt, destination };
}

function ownUnitView(unit: UnitState): OwnUnitView {
  const { id, kind, space, destination, nextSpace, departedAt, arrivesAt } = unit;
  const travel =
    destination === null || nextSpace === null || departedAt === null || arrivesAt === null
      ? null
      : { from: space, to: nextSpace, departedAt, arrivesAt, destination };
  return { id, kind, space, travel };
}

/** The one space a bearer is in: its hold while waiting, the space it left until it arrives while travelling. */
function spaceOf(bearer: BearerState, travel: Travel | null): SpaceId {
  return travel === null ? holdForSeat(bearer.seat) : travel.from;
}

/** The spaces within the vision radius of the seat's hold. Bearers add no vision. */
export function visionOf(snapshot: WorldSnapshot, seat: number): Set<SpaceId> {
  const visible = new Set<SpaceId>();
  for (const [space, hops] of hopDistances(holdForSeat(seat))) {
    if (hops <= snapshot.config.vision_radius_hops) {
      visible.add(space);
    }
  }
  return visible;
}

/** Builds what `seat` may know. Pure: no I/O. */
export function buildView(snapshot: WorldSnapshot, seat: number): SeatView {
  const vision = visionOf(snapshot, seat);
  const bearers: OwnBearerView[] = [];
  const others: OtherBearerView[] = [];
  for (const bearer of snapshot.bearers) {
    const travel = travelOf(bearer);
    if (!vision.has(spaceOf(bearer, travel))) {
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
  return {
    serverTime: snapshot.serverTime,
    revision: snapshot.revision,
    refreshIntervalMs: snapshot.refreshIntervalMs,
    seat,
    map: { spaces: SPACES, terrain: TERRAIN, edges: currentEdges(snapshot.roads) },
    units: { own: snapshot.units.filter((unit) => unit.seat === seat).map(ownUnitView), bearers, others },
    messages: snapshot.messages.filter(
      (message) => message.fromSeat === seat || (message.toSeat === seat && message.deliveredAt !== null),
    ),
  };
}

interface BearerDbRow {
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
}

interface UnitDbRow {
  seat: number;
  id: string;
  kind: UnitKind;
  space: SpaceId;
  destination: SpaceId | null;
  next_space: SpaceId | null;
  departed_at: string | null;
  arrives_at: string | null;
}

const toNumber = (value: string | null): number | null => (value === null ? null : Number(value));

/**
 * Settles the game, then reads one consistent snapshot (a single repeatable-read transaction, so the revision matches
 * the data) and builds the view for `seat`. The caller must already have checked that the account holds the seat.
 * Returns null when the game does not exist. Events that fall due between the settle and the read show up in the
 * next view; the revision is the one the data belongs to.
 */
export async function loadView(deps: WorldDeps, gameId: string, seat: number): Promise<SeatView | null> {
  const settled = await settle(deps, gameId);
  if (!settled.found) {
    return null;
  }
  const client = await deps.pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const game = await loadGame(client, gameId);
    if (game === null) {
      await client.query("ROLLBACK");
      return null;
    }
    const bearerRows = await client.query<BearerDbRow>(
      `SELECT seat, slot, state, message_id, order_id, route, from_index, to_index, departed_at, arrives_at
       FROM bearers WHERE game_id = $1 ORDER BY seat, slot`,
      [gameId],
    );
    const unitRows = await client.query<UnitDbRow>(
      `SELECT seat, id, kind, space, destination, next_space, departed_at, arrives_at
       FROM units WHERE game_id = $1 ORDER BY seat, id`,
      [gameId],
    );
    const roads = await loadRoadConditions(client, gameId);
    const messages = await queryVisibleMessages(client, gameId, seat);
    await client.query("COMMIT");
    return buildView(
      {
        serverTime: new GameClock(game.clock, deps.wall).now(),
        revision: game.revision,
        refreshIntervalMs: game.refreshIntervalMs,
        config: game.config,
        bearers: bearerRows.rows.map((row) => ({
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
        })),
        units: unitRows.rows.map((row) => ({
          seat: row.seat,
          id: row.id,
          kind: row.kind,
          space: row.space,
          destination: row.destination,
          nextSpace: row.next_space,
          departedAt: toNumber(row.departed_at),
          arrivesAt: toNumber(row.arrives_at),
        })),
        roads,
        messages,
      },
      seat,
    );
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
