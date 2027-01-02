/** The routes of a signed-in account's own games: `GET /games/:id/view`, its filtered view, and the commands. */
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { AppError, gameNotFound } from "./errors.ts";
import { sendMessage } from "./world/bearers.ts";
import { addBuild, addRepair, moveJob, previewBuild, removeBuilding, removeJob, resumeJob } from "./world/builders.ts";
import type { BuildPreview } from "./world/buildings.ts";
import type { SentMessage } from "./world/bearers.ts";
import { sendOrder } from "./world/orders.ts";
import { moveQueuedSend, removeQueuedSend } from "./world/send-queue.ts";
import type { SentOrder } from "./world/orders.ts";
import { claimOuterTown, previewTownClaim } from "./world/town-claim.ts";
import type { ClaimPreview } from "./world/town-claim.ts";
import { setTownLineDisabled, setTownRequest } from "./world/towns.ts";
import type { TownReply } from "./world/towns.ts";
import { loadFightLog } from "./world/fight-log.ts";
import type { FightLog } from "./world/fight-log.ts";
import { addTraining, cancelTraining } from "./world/training.ts";
import { loadView } from "./world/view.ts";
import { startKickVote, voteYes, withdrawYes } from "./world/vote-commands.ts";
import type { VoteReply } from "./world/vote-commands.ts";
import type { SeatView } from "./world/view.ts";
import type { WorldDeps } from "./world/settle.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A view without the map's `spaces`, `terrain` and `deposits`: the client named the map version it holds (#341). */
export type TrimmedSeatView = Omit<SeatView, "map"> & { map: Omit<SeatView["map"], "spaces" | "terrain" | "deposits"> };

/** The reply to `?since=<n>` when `<n>` is the game's current revision: it carries nothing the revision does not. */
export interface UnchangedReply {
  unchanged: true;
  revision: number;
  serverTime: number;
}

/** The `map` query value: a map version the client holds. Any short hex text; an unknown one just gets the full view. */
function parseMapVersion(raw: unknown): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string" || !/^[0-9a-f]{1,64}$/.test(raw)) {
    throw new AppError(400, "bad_request", "map must be a map version from an earlier view.");
  }
  return raw;
}

/** A `since` query value is a non-negative whole number written in digits only; anything else is a 400. */
function parseSince(raw: unknown): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string" || !/^[0-9]{1,15}$/.test(raw)) {
    throw new AppError(400, "bad_request", "since must be a non-negative whole number.");
  }
  return Number(raw);
}

/**
 * The seat the account holds in the game, or null. This runs before the game is settled, so the world calls check the
 * account again inside their own transaction: the settle may kick it (#299).
 * The database enforces one seat per account per game (a unique index, migration 0004), so there is at most one.
 */
export async function seatHeldBy(pool: pg.Pool, gameId: string, accountId: string): Promise<number | null> {
  const result = await pool.query<{ index: number }>(
    "SELECT index FROM seats WHERE game_id = $1 AND account_id = $2 ORDER BY index LIMIT 1",
    [gameId, accountId],
  );
  return result.rows[0]?.index ?? null;
}

/** One game the caller holds a seat in; nothing about other seats beyond how many there are. */
export interface GameListEntry {
  gameId: string;
  seat: number;
  seatCount: number;
}

/** The games the account holds a seat in, newest first, with its seat and the game's seat count. */
export async function listGamesFor(pool: pg.Pool, accountId: string): Promise<GameListEntry[]> {
  const result = await pool.query<{ game_id: string; index: number; seat_count: string }>(
    `SELECT s.game_id, s.index,
       (SELECT count(*) FROM seats all_seats WHERE all_seats.game_id = s.game_id) AS seat_count
     FROM seats s JOIN games g ON g.id = s.game_id
     WHERE s.account_id = $1
     ORDER BY g.created_at DESC, s.game_id
     LIMIT 100`,
    [accountId],
  );
  return result.rows.map((row) => ({ gameId: row.game_id, seat: row.index, seatCount: Number(row.seat_count) }));
}

/** A game the caller was kicked from and cannot rejoin (#304); only the game's id. */
export interface RemovedGame {
  gameId: string;
}

/** The games the account was removed from, newest first. Reads only the account's own `kicked_accounts` rows. */
export async function listRemovedGamesFor(pool: pg.Pool, accountId: string): Promise<RemovedGame[]> {
  const result = await pool.query<{ game_id: string }>(
    `SELECT k.game_id FROM kicked_accounts k JOIN games g ON g.id = k.game_id
     WHERE k.account_id = $1
     ORDER BY g.created_at DESC, k.game_id
     LIMIT 100`,
    [accountId],
  );
  return result.rows.map((row) => ({ gameId: row.game_id }));
}

/** Registers the game routes; call inside the authenticated scope so `request.account` is set. */
export function registerGameRoutes(scope: FastifyInstance, world: WorldDeps): void {
  scope.get("/games", async (request, reply): Promise<{ games: GameListEntry[]; removed: RemovedGame[] }> => {
    const account = request.account;
    if (account === undefined) {
      throw new AppError(401, "unauthorized", "Authentication is required.");
    }
    void reply.header("cache-control", "no-store");
    // Removed last: a kick between the two reads then shows the game in both lists for one reload, not in neither.
    const games = await listGamesFor(world.pool, account.id);
    return { games, removed: await listRemovedGamesFor(world.pool, account.id) };
  });

  scope.post<{ Params: { id: string } }>("/games/:id/messages", async (request, reply): Promise<SentMessage> => {
    const account = request.account;
    const gameId = request.params.id;
    if (account === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    // The sender seat comes from the account's seat, never from the request.
    const fromSeat = await seatHeldBy(world.pool, gameId, account.id);
    if (fromSeat === null) {
      throw gameNotFound();
    }
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { toSeat, body, idempotencyKey } = fields;
    // Optional (#577): left out or null is a letter without a place.
    const place = fields["place"] ?? undefined;
    if (typeof toSeat !== "number" || typeof body !== "string" || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "toSeat (number), body (text) and idempotencyKey (text) are required.");
    }
    if (place !== undefined && typeof place !== "string") {
      throw new AppError(400, "bad_request", "place, if given, must be text.");
    }
    if (body.includes("\u0000")) {
      throw new AppError(400, "bad_request", "The message may not contain NUL characters.");
    }
    void reply.header("cache-control", "no-store");
    const letter = { toSeat, body, idempotencyKey, ...(place === undefined ? {} : { place }) };
    return sendMessage(world, { gameId, fromSeat, accountId: account.id, ...letter });
  });

  scope.post<{ Params: { id: string } }>("/games/:id/orders", async (request, reply): Promise<SentOrder> => {
    const account = request.account;
    const gameId = request.params.id;
    if (account === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    // The sender seat comes from the account's seat, never from the request.
    const fromSeat = await seatHeldBy(world.pool, gameId, account.id);
    if (fromSeat === null) {
      throw gameNotFound();
    }
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { unitId, destination, idempotencyKey } = fields;
    if (typeof unitId !== "string" || typeof destination !== "string" || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "unitId, destination and idempotencyKey (all text) are required.");
    }
    void reply.header("cache-control", "no-store");
    return sendOrder(world, { gameId, fromSeat, accountId: account.id, unitId, destination, idempotencyKey });
  });

  /** The signed-in caller and its seat in the game, both from its account, never from the request. */
  async function member(accountId: string | undefined, gameId: string): Promise<{ accountId: string; fromSeat: number }> {
    if (accountId === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    const fromSeat = await seatHeldBy(world.pool, gameId, accountId);
    if (fromSeat === null) {
      throw gameNotFound();
    }
    return { accountId, fromSeat };
  }

  scope.post<{ Params: { id: string } }>("/games/:id/kick-votes", async (request, reply): Promise<VoteReply> => {
    const gameId = request.params.id;
    const from = await member(request.account?.id, gameId);
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { targetSeat, idempotencyKey } = fields;
    if (typeof targetSeat !== "number" || !Number.isSafeInteger(targetSeat) || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "targetSeat (whole number) and idempotencyKey (text) are required.");
    }
    void reply.header("cache-control", "no-store");
    return startKickVote(world, { gameId, ...from, targetSeat, idempotencyKey });
  });

  for (const [action, command] of [["yes", voteYes], ["withdraw", withdrawYes]] as const) {
    scope.post<{ Params: { id: string; voteId: string } }>(
      `/games/:id/kick-votes/:voteId/${action}`,
      async (request, reply): Promise<VoteReply> => {
        const gameId = request.params.id;
        const from = await member(request.account?.id, gameId);
        const input: unknown = request.body;
        const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
        const { idempotencyKey } = fields;
        if (typeof idempotencyKey !== "string") {
          throw new AppError(400, "bad_request", "idempotencyKey (text) is required.");
        }
        void reply.header("cache-control", "no-store");
        return command(world, { gameId, ...from, voteId: request.params.voteId, idempotencyKey });
      },
    );
  }

  // The two town commands (#504). The town is a part of the path; the seat comes from the account, as for votes.
  for (const action of ["request", "disable"] as const) {
    scope.post<{ Params: { id: string; space: string } }>(
      `/games/:id/towns/:space/${action}`,
      async (request, reply): Promise<TownReply> => {
        const gameId = request.params.id;
        const { accountId, fromSeat } = await member(request.account?.id, gameId);
        const input: unknown = request.body;
        const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
        const { good, hours, disabled, idempotencyKey } = fields;
        if (typeof idempotencyKey !== "string") {
          throw new AppError(400, "bad_request", "idempotencyKey (text) is required.");
        }
        void reply.header("cache-control", "no-store");
        const command = { gameId, seat: fromSeat, accountId, space: request.params.space, good, idempotencyKey };
        return action === "request" ? setTownRequest(world, { ...command, hours }) : setTownLineDisabled(world, { ...command, disabled });
      },
    );
  }

  // Claiming an outer town (#505): what it takes and the way there, then the supply Wagon. The seat comes from the account.
  scope.get<{ Params: { id: string; space: string } }>(
    "/games/:id/towns/:space/claim",
    async (request, reply): Promise<ClaimPreview> => {
      const { id: gameId, space } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      void reply.header("cache-control", "no-store");
      return previewTownClaim(world, { gameId, seat: fromSeat, accountId, space });
    },
  );

  scope.post<{ Params: { id: string; space: string } }>(
    "/games/:id/towns/:space/claim",
    async (request, reply): Promise<{ space: string }> => {
      const { id: gameId, space } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      const input: unknown = request.body;
      const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      const { idempotencyKey } = fields;
      if (typeof idempotencyKey !== "string") {
        throw new AppError(400, "bad_request", "idempotencyKey (text) is required.");
      }
      void reply.header("cache-control", "no-store");
      return claimOuterTown(world, { gameId, seat: fromSeat, accountId, space, idempotencyKey });
    },
  );

  scope.post<{ Params: { id: string } }>("/games/:id/builds", async (request, reply): Promise<{ jobId: string }> => {
    const gameId = request.params.id;
    const { accountId, fromSeat } = await member(request.account?.id, gameId);
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { space, idempotencyKey, building } = fields;
    if (typeof space !== "string" || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "space and idempotencyKey (both text) are required.");
    }
    void reply.header("cache-control", "no-store");
    const job = { gameId, seat: fromSeat, accountId, space, idempotencyKey };
    // Without `building`, a repair.
    return building === undefined ? addRepair(world, job) : addBuild(world, { ...job, building });
  });

  // The route a building's Wagons would take, before it is built (#506). The seat comes from the account.
  scope.get<{ Params: { id: string }; Querystring: { space?: unknown; building?: unknown } }>(
    "/games/:id/builds/preview",
    async (request, reply): Promise<BuildPreview> => {
      const gameId = request.params.id;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      const { space, building } = request.query;
      if (typeof space !== "string" || typeof building !== "string") {
        throw new AppError(400, "bad_request", "space and building (both text) are required.");
      }
      void reply.header("cache-control", "no-store");
      return previewBuild(world, { gameId, seat: fromSeat, accountId, space, building });
    },
  );

  // Removing an own build site (#506); a finished building is refused (#587). The space is a part of the path, as a town's is.
  scope.post<{ Params: { id: string; space: string } }>(
    "/games/:id/buildings/:space/remove",
    async (request, reply): Promise<Record<string, never>> => {
      const { id: gameId, space } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      void reply.header("cache-control", "no-store");
      await removeBuilding(world, { gameId, seat: fromSeat, accountId, space });
      return {};
    },
  );

  scope.post<{ Params: { id: string; jobId: string } }>(
    "/games/:id/builds/:jobId/move",
    async (request, reply): Promise<Record<string, never>> => {
      const { id: gameId, jobId } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      const input: unknown = request.body;
      const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      const { before } = fields;
      if (typeof before !== "string" && before !== null) {
        throw new AppError(400, "bad_request", "before (a job id, or null for the end) is required.");
      }
      void reply.header("cache-control", "no-store");
      await moveJob(world, { gameId, seat: fromSeat, accountId, jobId, before });
      return {};
    },
  );

  for (const [action, command] of [["remove", removeJob], ["resume", resumeJob]] as const) {
    scope.post<{ Params: { id: string; jobId: string } }>(
      `/games/:id/builds/:jobId/${action}`,
      async (request, reply): Promise<Record<string, never>> => {
        const { id: gameId, jobId } = request.params;
        const { accountId, fromSeat } = await member(request.account?.id, gameId);
        void reply.header("cache-control", "no-store");
        await command(world, { gameId, seat: fromSeat, accountId, jobId });
        return {};
      },
    );
  }

  // What waits for a free bearer (#496). The seat comes from the account, as for the build queue.
  scope.post<{ Params: { id: string; itemId: string } }>(
    "/games/:id/queued/:itemId/move",
    async (request, reply): Promise<Record<string, never>> => {
      const { id: gameId, itemId } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      const input: unknown = request.body;
      const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      const { before } = fields;
      if (typeof before !== "string" && before !== null) {
        throw new AppError(400, "bad_request", "before (a waiting item's id, or null for the end) is required.");
      }
      void reply.header("cache-control", "no-store");
      await moveQueuedSend(world, { gameId, seat: fromSeat, accountId, itemId, before });
      return {};
    },
  );

  scope.post<{ Params: { id: string; itemId: string } }>(
    "/games/:id/queued/:itemId/remove",
    async (request, reply): Promise<Record<string, never>> => {
      const { id: gameId, itemId } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      void reply.header("cache-control", "no-store");
      await removeQueuedSend(world, { gameId, seat: fromSeat, accountId, itemId });
      return {};
    },
  );

  // Training at the hold (#508). The seat comes from the account, as for the build queue.
  scope.post<{ Params: { id: string } }>("/games/:id/training", async (request, reply): Promise<{ jobId: string }> => {
    const gameId = request.params.id;
    const { accountId, fromSeat } = await member(request.account?.id, gameId);
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { kind, idempotencyKey } = fields;
    if (typeof kind !== "string" || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "kind and idempotencyKey (both text) are required.");
    }
    void reply.header("cache-control", "no-store");
    return addTraining(world, { gameId, seat: fromSeat, accountId, kind, idempotencyKey });
  });

  scope.post<{ Params: { id: string; jobId: string } }>(
    "/games/:id/training/:jobId/cancel",
    async (request, reply): Promise<Record<string, never>> => {
      const { id: gameId, jobId } = request.params;
      const { accountId, fromSeat } = await member(request.account?.id, gameId);
      void reply.header("cache-control", "no-store");
      await cancelTraining(world, { gameId, seat: fromSeat, accountId, jobId });
      return {};
    },
  );

  scope.get<{ Params: { id: string } }>("/games/:id/fights", async (request, reply): Promise<FightLog> => {
    const account = request.account;
    const gameId = request.params.id;
    if (account === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    const seat = await seatHeldBy(world.pool, gameId, account.id);
    if (seat === null) {
      throw gameNotFound();
    }
    void reply.header("cache-control", "no-store");
    return loadFightLog(world, gameId, seat, account.id);
  });

  scope.get<{ Params: { id: string }; Querystring: { since?: unknown; map?: unknown } }>("/games/:id/view", async (request, reply): Promise<SeatView | TrimmedSeatView | UnchangedReply> => {
    const account = request.account;
    const gameId = request.params.id;
    if (account === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    const seat = await seatHeldBy(world.pool, gameId, account.id);
    if (seat === null) {
      throw gameNotFound();
    }
    // Checked after the seat, so a non-member learns nothing, not even whether `since` is well formed.
    const since = parseSince(request.query.since);
    const knownMap = parseMapVersion(request.query.map);
    const view = await loadView(world, gameId, seat, account.id);
    if (view === null) {
      throw gameNotFound();
    }
    void reply.header("cache-control", "no-store");
    if (since === view.revision) {
      // The revision is already in every full view, so this reveals nothing more.
      return { unchanged: true, revision: view.revision, serverTime: view.serverTime };
    }
    if (knownMap === view.map.version) {
      // Spaces, terrain and deposits are fixed once a game is made, so a client holding this version has them already.
      return { ...view, map: { version: view.map.version, edges: view.map.edges, damaged: view.map.damaged, damagedPlaces: view.map.damagedPlaces, places: view.map.places, buildAreas: view.map.buildAreas } };
    }
    return view;
  });
}
