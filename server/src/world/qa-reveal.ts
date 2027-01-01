/**
 * The QA reveal-all view (architecture 10.2): everything in a sandbox game, with no fog. It deliberately skips the
 * per-seat filter, so it has its own loader and response type, and only the QA routes (`qa-routes.ts`) import it: no
 * player route and no per-seat view can reach it. Message bodies are left out (decided 2026-11-29, #200); view-as
 * shows them seat by seat.
 */
import type pg from "pg";
import { gameNotFound } from "../errors.ts";
import { GameClock } from "./clock.ts";
import { gameTransaction } from "./game-gate.ts";
import { loadGame, loadSeats } from "./game.ts";
import type { GameStatus } from "./game.ts";
import { loadMap } from "./game-map.ts";
import type { Edge, SpaceId, Terrain } from "./game-map.ts";
import { currentEdges } from "./movement.ts";
import { requireSandbox } from "./qa.ts";
import { settle } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";
import { loadRoadConditions } from "./units.ts";
import {
  bearerStateOf,
  builderTravel,
  intelOf,
  intelStateOf,
  enemyView,
  loadBuilders,
  loadBuilds,
  loadFights,
  loadUnitRows,
  ownUnitView,
  travelOf,
  unitStateOf,
} from "./view.ts";
import { visionOf } from "./vision.ts";
import type {
  BearerDbRow,
  BearerState,
  BuilderState,
  EnemyState,
  EnemyView,
  IntelDbRow,
  IntelView,
  JobState,
  OwnUnitView,
  Travel,
} from "./view.ts";

export interface RevealSeat {
  seat: number;
  holdSpace: string;
  /** The spaces in the seat's combined vision. */
  vision: SpaceId[];
  intel: IntelView[];
}

export interface RevealUnit extends OwnUnitView {
  seat: number;
  /** The highest order number the unit has received; null before its first. */
  orderSeq: number | null;
}

export interface RevealBuilder {
  seat: number;
  slot: number;
  state: BuilderState["state"];
  jobId: string | null;
  space: SpaceId | null;
  travel: Travel | null;
}

export interface RevealBearer {
  seat: number;
  slot: number;
  state: BearerState["state"];
  messageId: string | null;
  orderId: string | null;
  /** With the real destination. Null while the bearer waits at its hold. */
  travel: Travel | null;
}

export interface RevealOrder {
  id: string;
  senderSeat: number;
  unitId: string;
  destination: SpaceId;
  sentAt: number;
  seq: number;
}

/** A message without its body. */
export interface RevealMessage {
  id: string;
  fromSeat: number;
  toSeat: number;
  sentAt: number;
  deliveredAt: number | null;
}

export interface RevealView {
  gameId: string;
  status: GameStatus;
  serverTime: number;
  revision: number;
  refreshIntervalMs: number | null;
  map: { spaces: readonly SpaceId[]; terrain: Readonly<Record<SpaceId, Terrain>>; edges: readonly Edge[] };
  seats: RevealSeat[];
  units: RevealUnit[];
  builders: RevealBuilder[];
  /** Every seat's build queue, in seat and queue order. */
  builds: JobState[];
  enemies: EnemyView[];
  bearers: RevealBearer[];
  orders: RevealOrder[];
  messages: RevealMessage[];
}

async function read(client: pg.PoolClient, deps: WorldDeps, gameId: string): Promise<RevealView> {
  const game = await loadGame(client, gameId);
  if (game === null) {
    throw gameNotFound();
  }
  const seats = await loadSeats(client, gameId);
  const map = await loadMap(client, gameId);
  const bearerRows = await client.query<BearerDbRow>(
    `SELECT seat, slot, state, message_id, order_id, route, from_index, to_index, departed_at, arrives_at, paused_at,
       waiting_outside, lost_until
     FROM bearers WHERE game_id = $1 ORDER BY seat, slot`,
    [gameId],
  );
  const unitRows = await loadUnitRows(client, gameId);
  const builders = await loadBuilders(client, gameId);
  const builds = await loadBuilds(client, gameId);
  const enemies = await client.query<EnemyState>(
    "SELECT id, space, damage FROM enemies WHERE game_id = $1 ORDER BY id",
    [gameId],
  );
  const serverTime = new GameClock(game.clock, deps.wall).now();
  const fights = { serverTime, config: game.config, fights: new Set((await loadFights(client, gameId)).map((fight) => fight.space)) };
  const intelRows = await client.query<IntelDbRow>(
    "SELECT seat, space, level, since, rising FROM intel WHERE game_id = $1 ORDER BY seat, space",
    [gameId],
  );
  const orders = await client.query<{
    id: string;
    sender_seat: number;
    unit_id: string;
    destination: SpaceId;
    sent_at: string;
    seq: string;
  }>(
    `SELECT id, sender_seat, unit_id, destination, sent_at, seq FROM orders
     WHERE game_id = $1 ORDER BY sent_at, seq, id`,
    [gameId],
  );
  // The body column is not read at all.
  const messages = await client.query<{
    id: string;
    sender_seat: number;
    recipient_seat: number;
    sent_at: string;
    delivered_at: string | null;
  }>(
    `SELECT id, sender_seat, recipient_seat, sent_at, delivered_at FROM messages
     WHERE game_id = $1 ORDER BY sent_at, id`,
    [gameId],
  );
  const roads = await loadRoadConditions(client, gameId, map, game.config);
  const snapshot = {
    serverTime,
    config: game.config,
    map,
    units: unitRows.map(unitStateOf),
    townOwners: (await client.query<{ seat: number; space: SpaceId }>(
      "SELECT seat, space FROM towns WHERE game_id = $1",
      [gameId],
    )).rows,
    buildings: (await client.query<{ seat: number; space: SpaceId; built: boolean }>(
      "SELECT seat, space, built FROM buildings WHERE game_id = $1",
      [gameId],
    )).rows,
    intel: intelRows.rows.map(intelStateOf),
  };
  return {
    gameId: game.id,
    status: game.status,
    serverTime: snapshot.serverTime,
    revision: game.revision,
    refreshIntervalMs: game.refreshIntervalMs,
    map: { spaces: map.spaces, terrain: map.terrain, edges: currentEdges(map, roads) },
    seats: seats.map((seat) => ({
      seat: seat.index,
      holdSpace: seat.holdSpace,
      vision: [...visionOf(snapshot, seat.index)].sort(),
      intel: intelOf(snapshot, seat.index),
    })),
    units: unitRows.map((row) => ({
      seat: row.seat,
      ...ownUnitView(unitStateOf(row), fights),
      orderSeq: row.order_seq === null ? null : Number(row.order_seq),
    })),
    builders: builders.map((builder) => ({
      seat: builder.seat,
      slot: builder.slot,
      state: builder.state,
      jobId: builder.jobId,
      space: builder.space,
      travel: builderTravel(builder, serverTime),
    })),
    builds,
    enemies: enemies.rows.map((enemy) => enemyView(enemy, fights)),
    bearers: bearerRows.rows.map(bearerStateOf).map((bearer) => ({
      seat: bearer.seat,
      slot: bearer.slot,
      state: bearer.state,
      messageId: bearer.messageId,
      orderId: bearer.orderId,
      travel: travelOf(bearer, serverTime),
    })),
    orders: orders.rows.map((row) => ({
      id: row.id,
      senderSeat: row.sender_seat,
      unitId: row.unit_id,
      destination: row.destination,
      sentAt: Number(row.sent_at),
      seq: Number(row.seq),
    })),
    messages: messages.rows.map((row) => ({
      id: row.id,
      fromSeat: row.sender_seat,
      toSeat: row.recipient_seat,
      sentAt: Number(row.sent_at),
      deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    })),
  };
}

/** Settles a running sandbox game, then reads it whole in one repeatable-read transaction. */
export async function loadRevealView(deps: WorldDeps, gameId: string): Promise<RevealView> {
  await requireSandbox(deps.pool, gameId);
  await settle(deps, gameId);
  return gameTransaction(deps.pool, gameId, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", (client) =>
    read(client, deps, gameId),
  );
}
