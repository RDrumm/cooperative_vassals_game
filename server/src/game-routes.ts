/** `GET /games/:id/view`: the signed-in account's own filtered view of a game. */
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { AppError } from "./errors.ts";
import { sendMessage } from "./world/bearers.ts";
import type { SentMessage } from "./world/bearers.ts";
import { loadView } from "./world/view.ts";
import type { SeatView } from "./world/view.ts";
import type { WorldDeps } from "./world/settle.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One response for an unknown game and for a game the caller holds no seat in, so existence is not revealed. */
function gameNotFound(): AppError {
  return new AppError(404, "game_not_found", "That game does not exist.");
}

/**
 * The seat the account holds in the game, or null. This is the seat-to-account check the world calls rely on.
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

/** Registers the game routes; call inside the authenticated scope so `request.account` is set. */
export function registerGameRoutes(scope: FastifyInstance, world: WorldDeps): void {
  scope.get("/games", async (request, reply): Promise<{ games: GameListEntry[] }> => {
    const account = request.account;
    if (account === undefined) {
      throw new AppError(401, "unauthorized", "Authentication is required.");
    }
    void reply.header("cache-control", "no-store");
    return { games: await listGamesFor(world.pool, account.id) };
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
    if (typeof toSeat !== "number" || typeof body !== "string" || typeof idempotencyKey !== "string") {
      throw new AppError(400, "bad_request", "toSeat (number), body (text) and idempotencyKey (text) are required.");
    }
    void reply.header("cache-control", "no-store");
    return sendMessage(world, { gameId, fromSeat, toSeat, body, idempotencyKey });
  });

  scope.get<{ Params: { id: string } }>("/games/:id/view", async (request, reply): Promise<SeatView> => {
    const account = request.account;
    const gameId = request.params.id;
    if (account === undefined || !UUID.test(gameId)) {
      throw gameNotFound();
    }
    const seat = await seatHeldBy(world.pool, gameId, account.id);
    if (seat === null) {
      throw gameNotFound();
    }
    const view = await loadView(world, gameId, seat);
    if (view === null) {
      throw gameNotFound();
    }
    void reply.header("cache-control", "no-store");
    return view;
  });
}
