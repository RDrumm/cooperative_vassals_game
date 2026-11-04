/** `GET /games/:id/view`: the signed-in account's own filtered view of a game. */
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { AppError } from "./errors.ts";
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
 * Assumption, not an enforced rule: an account holds at most one seat per game. Nothing in the database prevents
 * more, and if it happens this returns the lowest-index seat. Whether to enforce it is a design question.
 */
export async function seatHeldBy(pool: pg.Pool, gameId: string, accountId: string): Promise<number | null> {
  const result = await pool.query<{ index: number }>(
    "SELECT index FROM seats WHERE game_id = $1 AND account_id = $2 ORDER BY index LIMIT 1",
    [gameId, accountId],
  );
  return result.rows[0]?.index ?? null;
}

/** Registers the game routes; call inside the authenticated scope so `request.account` is set. */
export function registerGameRoutes(scope: FastifyInstance, world: WorldDeps): void {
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
