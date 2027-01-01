/**
 * QA actions on sandbox games (architecture 10.2). Each one goes through the normal simulation: a settle, a clock
 * change or a queued event, all recorded in `event_log` with actor `qa`. Nothing here edits tables directly, and
 * every action first refuses a game that is not a running sandbox game.
 */
import { randomInt, randomUUID } from "node:crypto";
import type pg from "pg";
import { AppError, gameNotFound } from "../errors.ts";
import { QA_DELIVER_NOW } from "./bearers.ts";
import { createCamp, loadCamps, ruinCamp } from "./camps.ts";
import type { Camp } from "./camps.ts";
import { hasFight, syncFights } from "./combat.ts";
import { createRaider, removeEnemy } from "./enemies.ts";
import { createGame, loadGame, loadSeats, scheduleEvent } from "./game.ts";
import type { GameStatus, Json } from "./game.ts";
import { kickSeat, recordAllOpened, setLastOpened } from "./inactivity.ts";
import { NO_PLAYER } from "./seat-access.ts";
import { setGoods, supplyCap } from "./goods.ts";
import { receiveAtTown } from "./town-store.ts";
import type { GoodAmount } from "./goods.ts";
import type { Good } from "./goods.ts";
import { FULL_INTEL, setIntel } from "./intel.ts";
import type { StoredMap } from "./game-map.ts";
import { DEFAULT_PLAYER_COUNT } from "./ruleset.ts";
import { orderAtOnce } from "./orders.ts";
import { raid } from "./raids.ts";
import { sendWagon } from "./wagons.ts";
import type { NewWagon } from "./wagons.ts";
import type { RaidOutcome } from "./raids.ts";
import { logAction, runCommand, runQaAction, settle } from "./settle.ts";
import type { EventContext, EventHandlers, SettleResult, WorldDeps } from "./settle.ts";
import { createUnit, removeUnit, requireSeat, requireSpace } from "./units.ts";
import type { Moment, UnitKind } from "./units.ts";
import { loadFrozenSeats, loadView } from "./view.ts";
import type { FrozenSeat, SeatView } from "./view.ts";

/** The seats a QA game gets when the request names none. */
export const QA_DEFAULT_SEATS = DEFAULT_PLAYER_COUNT;
/** The longest single `advance`, so one call cannot hold a game's lock for long. */
export const MAX_ADVANCE_MS = 30 * 24 * 60 * 60 * 1000;
/** Most games `list` returns. */
export const LIST_LIMIT = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The QA refresh interval range, in seconds. */
export const MIN_REFRESH_SEC = 0.5;
export const MAX_REFRESH_SEC = 60;

export const QA_EVENT_CREATE_GAME = "qa_create_game";

export const QA_EVENT_SPAWN_UNIT = "qa_spawn_unit";
export const QA_EVENT_REMOVE_UNIT = "qa_remove_unit";
export const QA_EVENT_ORDER = "qa_order";
export const QA_EVENT_SET_INTEL = "qa_set_intel";
export const QA_EVENT_KICK_SEAT = "qa_kick_seat";
export const QA_EVENT_SET_LAST_OPENED = "qa_set_last_opened";
export const QA_EVENT_RAID = "qa_raid";
export const QA_EVENT_MAKE_CAMP = "qa_make_camp";
export const QA_EVENT_RUIN_CAMP = "qa_ruin_camp";
export const QA_EVENT_SET_SUPPLY = "qa_set_supply";
export const QA_EVENT_SEND_WAGON = "qa_send_wagon";
export const QA_EVENT_STOCK_TOWN = "qa_stock_town";

/** The kind a QA spawn takes besides the unit kinds: a raider (#415). */
export const ENEMY_KIND = "enemy";
export type SpawnKind = UnitKind | typeof ENEMY_KIND;

/** What to spawn: a unit belongs to a seat, a raider to none (decided 2026-11-29, #200). */
export type QaSpawn =
  | { kind: UnitKind; seat: number; space: string }
  | { kind: typeof ENEMY_KIND; space: string };

type SpawnPayload = QaSpawn & { unitId: string };

function momentOf({ gameId, config, map, now, schedule }: EventContext): Moment {
  return { gameId, config, map, now, schedule };
}

const unitNotFound = (): AppError => new AppError(404, "unit_not_found", "That unit is not in this game.");

async function onSpawnUnit(context: EventContext): Promise<Json> {
  const payload = context.event.payload as unknown as SpawnPayload;
  const { unitId } = payload;
  if (payload.kind === ENEMY_KIND) {
    await createRaider(context, payload.space, unitId);
  } else {
    const { seat, kind, space } = payload;
    await createUnit(context.client, momentOf(context), { id: unitId, seat, kind, space: space });
  }
  return { unitId, kind: payload.kind, space: payload.space };
}

/** Removes a unit or a raider, whichever has the id. */
async function onRemoveUnit(context: EventContext): Promise<Json> {
  const { unitId } = context.event.payload as { unitId: string };
  if (await removeUnit(context.client, momentOf(context), unitId)) {
    return { unitId, removed: "unit" };
  }
  if (await removeEnemy(context.client, context.gameId, unitId)) {
    await syncFights(context.client, momentOf(context));
    return { unitId, removed: ENEMY_KIND };
  }
  throw unitNotFound();
}

const raiderNotFound = (): AppError => new AppError(404, "raider_not_found", "That raider is not in this game.");

/** What a QA raid did. `fighting` tells a raid skipped for a fight from one that found nothing to do. */
export type QaRaidOutcome = Pick<RaidOutcome, "target" | "damaged" | "movedTo" | "hit"> & { fighting: boolean };

/** A raid at once (#466), by the same rules as a raider's own; its queued raids stay as they were. */
async function onRaidNow(context: EventContext): Promise<Json> {
  const { enemyId } = context.event.payload as { enemyId: string };
  const found = await context.client.query<{ space: string }>(
    "SELECT space FROM enemies WHERE game_id = $1 AND id = $2 AND kind = 'raider'",
    [context.gameId, enemyId],
  );
  const from = found.rows[0]?.space;
  if (from === undefined) {
    throw raiderNotFound();
  }
  // Asked before the raid, which may start a fight itself.
  const fighting = await hasFight(context.client, context.gameId, from);
  return { ...(await raid(context, enemyId)), fighting };
}

type CampPayload = Pick<Camp, "space" | "trolls" | "warriors"> & { campId: string };

async function onMakeCamp(context: EventContext): Promise<Json> {
  const { campId, space, trolls, warriors } = context.event.payload as unknown as CampPayload;
  await createCamp(context, { space, trolls, warriors }, campId);
  return { campId, space, trolls, warriors };
}

async function onRuinCamp(context: EventContext): Promise<Json> {
  const { campId } = context.event.payload as { campId: string };
  await ruinCamp(context.client, context.gameId, campId);
  return { campId };
}

async function onOrder(context: EventContext): Promise<Json> {
  const order = context.event.payload as { orderId: string; unitId: string; destination: string };
  const { client, config, map, gameId, now, schedule } = context;
  const { seat, result } = await orderAtOnce(client, config, map, gameId, order, now, schedule);
  return { seat, orderId: order.orderId, result };
}

async function onSetIntel(context: EventContext): Promise<Json> {
  const { seat, space, percent } = context.event.payload as { seat: number; space: string; percent: number };
  await requireSeat(context.client, context.gameId, seat);
  requireSpace(context.map, space);
  const level = (percent * FULL_INTEL) / 100;
  const { rising } = await setIntel({ client: context.client, ...momentOf(context) }, seat, space, level);
  await syncFights(context.client, momentOf(context));
  return { seat, space, level, rising };
}

/** Sets what a seat's supply holds of a good, from 0 to the game's cap. */
async function onSetSupply(context: EventContext): Promise<Json> {
  const { seat, good, amount } = context.event.payload as { seat: number; good: Good; amount: number };
  const { client, gameId, config } = context;
  await requireSeat(client, gameId, seat);
  const cap = supplyCap(config, good);
  if (amount > cap) {
    throw new AppError(400, "bad_request", `amount must be at most the cap of ${good}, ${String(cap)}.`);
  }
  // `requireSeat` above found it.
  const held = (await loadSeats(client, gameId)).find((row) => row.index === seat) as { holdSpace: string };
  await setGoods(client, gameId, { kind: "hold", id: held.holdSpace }, good, amount);
  return { seat, good, amount };
}

/** Puts goods into one of a seat's towns as a delivery would (#504); they come from no store. */
async function onStockTown(context: EventContext): Promise<Json> {
  const { seat, space, goods } = context.event.payload as unknown as { seat: number; space: string; goods: GoodAmount[] };
  const { client, gameId, map } = context;
  await requireSeat(client, gameId, seat);
  const own = map.spaces.includes(space)
    ? await client.query("SELECT 1 FROM towns WHERE game_id = $1 AND space = $2 AND seat = $3", [gameId, space, seat])
    : null;
  if (own === null || own.rows.length === 0) {
    throw new AppError(400, "not_your_town", "That is not one of the seat's towns.");
  }
  await receiveAtTown(client, momentOf(context), space, goods);
  return { seat, space };
}

/** Sends a Wagon whose cargo comes from no store (#503). Its places are checked by `sendWagon`. */
async function onSendWagon(context: EventContext): Promise<Json> {
  const wagon = context.event.payload as unknown as NewWagon;
  await requireSeat(context.client, context.gameId, wagon.seat);
  await sendWagon(context.client, momentOf(context), wagon);
  return { seat: wagon.seat, wagonId: wagon.id };
}

/** Both kick tools need a seat of this game that an account holds. */
async function requireOccupiedSeat(client: pg.PoolClient, gameId: string, seat: number): Promise<void> {
  await requireSeat(client, gameId, seat);
  const held = await client.query("SELECT 1 FROM seats WHERE game_id = $1 AND index = $2 AND account_id IS NOT NULL", [
    gameId,
    seat,
  ]);
  if (held.rows.length === 0) {
    throw new AppError(409, "seat_empty", "No account holds that seat.");
  }
}

/** The forced kick (#303): the same kick as the inactivity timer's, announced with the reason "qa". */
async function onKickSeat(context: EventContext): Promise<Json> {
  const { seat } = context.event.payload as { seat: number };
  await requireOccupiedSeat(context.client, context.gameId, seat);
  return { seat, accountId: await kickSeat(context, seat, "qa") };
}

/** The seat last opened the game `idleMs` before now (designer, 2026-12-13, #303); game time cannot go below 0. */
async function onSetLastOpened(context: EventContext): Promise<Json> {
  const { seat, idleMs } = context.event.payload as { seat: number; idleMs: number };
  await requireOccupiedSeat(context.client, context.gameId, seat);
  if (idleMs > context.now) {
    throw new AppError(400, "idle_too_long", `The game is only ${String(context.now)} ms old.`);
  }
  const lastOpenedAt = context.now - idleMs;
  await setLastOpened(context, seat, lastOpenedAt);
  return { seat, lastOpenedAt };
}

/**
 * The handlers for the QA events, merged into the server's table. Only the QA API queues these events, after checking
 * that the game is a sandbox game. A handler that refuses rolls the whole call back, so nothing is changed or logged.
 */
export const qaHandlers: EventHandlers = {
  [QA_EVENT_SPAWN_UNIT]: onSpawnUnit,
  [QA_EVENT_REMOVE_UNIT]: onRemoveUnit,
  [QA_EVENT_SEND_WAGON]: onSendWagon,
  [QA_EVENT_STOCK_TOWN]: onStockTown,
  [QA_EVENT_ORDER]: onOrder,
  [QA_EVENT_SET_INTEL]: onSetIntel,
  [QA_EVENT_KICK_SEAT]: onKickSeat,
  [QA_EVENT_SET_LAST_OPENED]: onSetLastOpened,
  [QA_EVENT_RAID]: onRaidNow,
  [QA_EVENT_MAKE_CAMP]: onMakeCamp,
  [QA_EVENT_RUIN_CAMP]: onRuinCamp,
  [QA_EVENT_SET_SUPPLY]: onSetSupply,
  [QA_EVENT_CREATE_GAME]: (context) => {
    const accountIds = (context.event.payload as { accountIds: string[] }).accountIds;
    return { seats: (context.event.payload as { seats?: number }).seats ?? QA_DEFAULT_SEATS, accountIds };
  },
};

export interface QaGameSummary {
  id: string;
  status: GameStatus;
  sandbox: true;
  createdAt: string;
  revision: number;
  seats: { index: number; accountId: string | null }[];
}

export interface QaClockResult {
  gameId: string;
  gameNow: number;
  processedEvents: number;
  revision: number;
}

/** A malformed id gets the same answer as an unknown one. */
export function parseGameId(raw: string): string {
  if (!UUID.test(raw)) {
    throw gameNotFound();
  }
  return raw.toLowerCase();
}

/**
 * Refuses anything but a running sandbox game: 404 for an unknown game, 403 for a real one, 409 for a finished one.
 * This check runs outside the game lock, which is harmless: `sandbox` cannot change once set (migration 0005), and
 * if the game finishes in between, `runWithValue` only mutates and logs while `game.status === "running"`, so the
 * action then does nothing.
 */
export async function requireSandbox(pool: pg.Pool, gameId: string): Promise<void> {
  const game = await loadGame(pool, gameId);
  if (game === null) {
    throw gameNotFound();
  }
  if (!game.sandbox) {
    throw new AppError(403, "not_sandbox", "QA commands work only on sandbox games.");
  }
  if (game.status !== "running") {
    throw new AppError(409, "game_finished", "The game is over.");
  }
}

function clockResult(gameId: string, result: SettleResult): QaClockResult {
  return { gameId, gameNow: result.gameNow, processedEvents: result.processed, revision: result.revision };
}

async function loadSummary(pool: pg.Pool, gameId: string): Promise<QaGameSummary | null> {
  const game = await loadGame(pool, gameId);
  if (game === null) {
    return null;
  }
  const seats = await loadSeats(pool, gameId);
  return {
    id: game.id,
    status: game.status,
    sandbox: true,
    createdAt: game.createdAt.toISOString(),
    revision: game.revision,
    seats: seats.map((seat) => ({ index: seat.index, accountId: seat.accountId })),
  };
}

/**
 * Creates a sandbox game with `seats` seats, account i filling seat i and the rest left unfilled, and logs the creation
 * with actor `qa`. `map` is for tests only (see `createGame`): no route passes one.
 */
export async function createSandboxGame(
  deps: WorldDeps,
  accountIds: readonly string[],
  seats: number,
  seed: number | undefined,
  map?: StoredMap,
  randomRaiders?: boolean,
): Promise<QaGameSummary> {
  const known = await deps.pool.query<{ id: string }>("SELECT id FROM accounts WHERE id = ANY($1::uuid[])", [
    [...accountIds],
  ]);
  if (known.rows.length !== accountIds.length) {
    throw new AppError(400, "unknown_account", "Every account id must belong to an existing account.");
  }
  const gameId = await createGame(deps.pool, deps.wall, {
    seed: seed ?? randomInt(0, 2 ** 32),
    seats,
    sandbox: true,
    accountIds,
    ...(randomRaiders === undefined ? {} : { randomRaiders }),
    ...(map === undefined ? {} : { map }),
    afterCreate: async (client, id) => {
      await scheduleEvent(client, id, QA_EVENT_CREATE_GAME, 0, { accountIds: [...accountIds], seats }, "qa");
    },
  });
  await settle(deps, gameId);
  const summary = await loadSummary(deps.pool, gameId);
  if (summary === null) {
    throw new Error("A sandbox game vanished right after it was created");
  }
  return summary;
}

/** Sandbox games only, newest first. Real games are not listed. */
export async function listSandboxGames(pool: pg.Pool): Promise<QaGameSummary[]> {
  const ids = await pool.query<{ id: string }>(
    "SELECT id FROM games WHERE sandbox ORDER BY created_at DESC, id LIMIT $1",
    [LIST_LIMIT],
  );
  const games: QaGameSummary[] = [];
  for (const row of ids.rows) {
    const summary = await loadSummary(pool, row.id);
    if (summary !== null) {
      games.push(summary);
    }
  }
  return games;
}

export async function qaPause(deps: WorldDeps, gameId: string): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.pause();
    },
    record: { kind: "qa_pause", payload: {} },
  });
  return clockResult(gameId, result);
}

export async function qaResume(deps: WorldDeps, gameId: string): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.resume();
    },
    record: { kind: "qa_resume", payload: {} },
  });
  return clockResult(gameId, result);
}

export async function qaSetSpeed(deps: WorldDeps, gameId: string, speed: number): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.setSpeed(speed);
    },
    record: { kind: "qa_set_speed", payload: { speed } },
  });
  return clockResult(gameId, result);
}

/**
 * Jumps game time. It counts as every seated account opening the game at the new time (decided 2026-12-12), so an
 * advance never kicks anyone for inactivity.
 */
export async function qaAdvance(deps: WorldDeps, gameId: string, durationMs: number): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    mutate: (clock) => {
      clock.advanceBy(durationMs);
    },
    // Runs after the jump and before what became due is settled, so a due inactivity check sees the seat as open.
    enqueue: ({ client, now }) => recordAllOpened(client, gameId, now),
    record: { kind: "qa_advance", payload: { durationMs } },
  });
  return clockResult(gameId, result);
}

/** Queues a delivery event due now and settles it, so the arrival happens in this call. */
export async function qaDeliverNow(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  slot: number,
): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  const result = await runQaAction(deps, gameId, {
    enqueue: async ({ client, game, now }) => {
      await scheduleEvent(client, game.id, QA_DELIVER_NOW, now, { seat, slot }, "qa");
    },
  });
  return clockResult(gameId, result);
}

/**
 * Queues a QA event due now in a sandbox game and settles it, so it happens in this call. Refuses with 409 when the
 * game finished after the sandbox check, since nothing was queued then.
 */
async function runQaEvent(deps: WorldDeps, gameId: string, kind: string, payload: Json): Promise<QaClockResult> {
  await requireSandbox(deps.pool, gameId);
  let queued = false as boolean;
  const result = await runQaAction(deps, gameId, {
    enqueue: async ({ client, game, now }) => {
      await scheduleEvent(client, game.id, kind, now, payload, "qa");
      queued = true;
    },
  });
  if (!result.found) {
    throw gameNotFound();
  }
  if (!queued) {
    throw new AppError(409, "game_finished", "The game is over.");
  }
  return clockResult(gameId, result);
}

/** Creates a unit or a raider in a space. The id is chosen here, so the event log holds everything. */
export async function qaSpawnUnit(
  deps: WorldDeps,
  gameId: string,
  spawn: QaSpawn,
): Promise<QaClockResult & { unitId: string }> {
  const unitId = randomUUID();
  const result = await runQaEvent(deps, gameId, QA_EVENT_SPAWN_UNIT, { ...spawn, unitId });
  return { ...result, unitId };
}

export async function qaRemoveUnit(
  deps: WorldDeps,
  gameId: string,
  unitId: string,
): Promise<QaClockResult & { unitId: string }> {
  if (!UUID.test(unitId)) {
    await requireSandbox(deps.pool, gameId);
    throw unitNotFound();
  }
  const id = unitId.toLowerCase();
  const result = await runQaEvent(deps, gameId, QA_EVENT_REMOVE_UNIT, { unitId: id });
  return { ...result, unitId: id };
}

/** Makes a raider raid now; it happens in this call, and the answer says what it did, as the event log holds it. */
export async function qaRaid(
  deps: WorldDeps,
  gameId: string,
  raiderId: string,
): Promise<QaClockResult & { unitId: string; raid: QaRaidOutcome }> {
  if (!UUID.test(raiderId)) {
    await requireSandbox(deps.pool, gameId);
    throw raiderNotFound();
  }
  const id = raiderId.toLowerCase();
  const raidId = randomUUID();
  const result = await runQaEvent(deps, gameId, QA_EVENT_RAID, { enemyId: id, raidId });
  const logged = await deps.pool.query<{ outcome: QaRaidOutcome }>(
    "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = $2 AND payload->>'raidId' = $3",
    [gameId, QA_EVENT_RAID, raidId],
  );
  const { target, damaged, movedTo, hit, fighting } = (logged.rows[0] as { outcome: QaRaidOutcome }).outcome;
  return { ...result, unitId: id, raid: { target, damaged, movedTo, hit, fighting } };
}

/** Makes a camp with chosen units (#573). */
export async function qaMakeCamp(
  deps: WorldDeps,
  gameId: string,
  camp: Pick<Camp, "space" | "trolls" | "warriors">,
): Promise<QaClockResult & { campId: string }> {
  // A NUL cannot be stored in the event's payload.
  if (camp.space.includes("\0")) {
    throw new AppError(400, "unknown_space", "The map has no such space.");
  }
  const campId = randomUUID();
  const { space, trolls, warriors } = camp;
  const result = await runQaEvent(deps, gameId, QA_EVENT_MAKE_CAMP, { campId, space, trolls, warriors });
  return { ...result, campId };
}

/** Turns a standing camp into ruins (#573). */
export async function qaRuinCamp(
  deps: WorldDeps,
  gameId: string,
  campId: string,
): Promise<QaClockResult & { campId: string }> {
  if (!UUID.test(campId)) {
    await requireSandbox(deps.pool, gameId);
    throw new AppError(404, "camp_not_found", "That camp is not standing in this game.");
  }
  const id = campId.toLowerCase();
  const result = await runQaEvent(deps, gameId, QA_EVENT_RUIN_CAMP, { campId: id });
  return { ...result, campId: id };
}

/** The camps and ruins of a sandbox game, after settling (#573). */
export async function qaCamps(deps: WorldDeps, gameId: string): Promise<{ gameId: string; camps: Camp[] }> {
  await requireSandbox(deps.pool, gameId);
  await settle(deps, gameId);
  return { gameId, camps: await loadCamps(deps.pool, gameId) };
}

/** Puts goods into one of a seat's towns, as a Wagon would deliver them. */
export async function qaStockTown(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  space: string,
  goods: readonly GoodAmount[],
): Promise<QaClockResult & { seat: number; space: string }> {
  // A NUL cannot be stored in the event's payload.
  if (space.includes("\0")) {
    throw new AppError(400, "not_your_town", "That is not one of the seat's towns.");
  }
  const payload = { seat, space, goods: goods.map(({ good, amount }) => ({ good, amount })) };
  const result = await runQaEvent(deps, gameId, QA_EVENT_STOCK_TOWN, payload);
  return { ...result, seat, space };
}

/** Sends a Wagon at once from one of a seat's places to another; it happens in this call. */
export async function qaSendWagon(
  deps: WorldDeps,
  gameId: string,
  wagon: Omit<NewWagon, "id">,
): Promise<QaClockResult & { wagonId: string }> {
  const wagonId = randomUUID();
  const payload = { ...wagon, id: wagonId, cargo: wagon.cargo.map(({ good, amount }) => ({ good, amount })) };
  const result = await runQaEvent(deps, gameId, QA_EVENT_SEND_WAGON, payload);
  return { ...result, wagonId };
}

/** Gives a unit an order with no bearer; it applies in this call. */
export async function qaOrder(
  deps: WorldDeps,
  gameId: string,
  unitId: string,
  destination: string,
): Promise<QaClockResult & { unitId: string; orderId: string }> {
  if (!UUID.test(unitId)) {
    await requireSandbox(deps.pool, gameId);
    throw unitNotFound();
  }
  const id = unitId.toLowerCase();
  const orderId = randomUUID();
  const result = await runQaEvent(deps, gameId, QA_EVENT_ORDER, { orderId, unitId: id, destination });
  return { ...result, unitId: id, orderId };
}

/** Sets a seat's intel on a space to a whole percentage, 100 being full. */
export function qaSetIntel(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  space: string,
  percent: number,
): Promise<QaClockResult> {
  return runQaEvent(deps, gameId, QA_EVENT_SET_INTEL, { seat, space, percent });
}

/** Sets a seat's amount of a good. */
export async function qaSetSupply(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  good: Good,
  amount: number,
): Promise<QaClockResult & { seat: number; good: Good; amount: number }> {
  const result = await runQaEvent(deps, gameId, QA_EVENT_SET_SUPPLY, { seat, good, amount });
  return { ...result, seat, good, amount };
}

/** Kicks the seat's account now, freezing the seat. */
export async function qaKickSeat(
  deps: WorldDeps,
  gameId: string,
  seat: number,
): Promise<QaClockResult & { seat: number }> {
  const result = await runQaEvent(deps, gameId, QA_EVENT_KICK_SEAT, { seat });
  return { ...result, seat };
}

/** Makes the seat's account idle for `idleMs` of game time, which kicks it in this call when that is past the grace. */
export async function qaSetLastOpened(
  deps: WorldDeps,
  gameId: string,
  seat: number,
  idleMs: number,
): Promise<QaClockResult & { seat: number }> {
  const result = await runQaEvent(deps, gameId, QA_EVENT_SET_LAST_OPENED, { seat, idleMs });
  return { ...result, seat };
}

/** Every frozen seat of a sandbox game, after settling, so a kick that is due shows. */
export async function qaFrozenSeats(
  deps: WorldDeps,
  gameId: string,
): Promise<{ gameId: string; frozenSeats: FrozenSeat[] }> {
  await requireSandbox(deps.pool, gameId);
  await settle(deps, gameId);
  return { gameId, frozenSeats: await loadFrozenSeats(deps.pool, gameId) };
}

/**
 * Sets (or, with null, clears) the refresh interval clients should use for a sandbox game. It is a command, so it
 * runs under the game lock, bumps the revision (a client polling with `since` then sees the change) and is logged.
 */
export async function qaSetRefresh(
  deps: WorldDeps,
  gameId: string,
  seconds: number | null,
): Promise<{ gameId: string; refreshIntervalMs: number | null; revision: number }> {
  await requireSandbox(deps.pool, gameId);
  const refreshIntervalMs = seconds === null ? null : Math.round(seconds * 1000);
  const outcome = await runCommand(deps, gameId, async ({ client, game, now }) => {
    if (game.status !== "running") {
      // The game finished after the sandbox check; nothing was written, so do not report it as saved.
      throw new AppError(409, "game_finished", "The game is over.");
    }
    await client.query("UPDATE games SET refresh_interval_ms = $2 WHERE id = $1", [gameId, refreshIntervalMs]);
    const record = { kind: "qa_set_refresh", payload: { refreshIntervalMs } };
    await logAction(client, gameId, record, now, { gameNow: now }, "qa");
    return { value: { revision: game.revision + 1 }, changed: true };
  });
  if (outcome === null) {
    throw gameNotFound();
  }
  return { gameId, refreshIntervalMs, revision: outcome.revision };
}

/** The view one seat of a sandbox game would get (the same `loadView` a player's request uses). */
export async function qaViewAs(deps: WorldDeps, gameId: string, seat: number): Promise<SeatView> {
  await requireSandbox(deps.pool, gameId);
  const seats = await loadSeats(deps.pool, gameId);
  if (!seats.some((candidate) => candidate.index === seat)) {
    throw new AppError(404, "seat_not_found", "That seat is not in this game.");
  }
  const view = await loadView(deps, gameId, seat, NO_PLAYER);
  if (view === null) {
    throw gameNotFound();
  }
  return view;
}
