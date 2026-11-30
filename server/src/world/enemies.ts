/**
 * Enemy markers (decision Q5 in #196): a stationary stand-in for raiders and warriors, so fog of war can be built and
 * tested. A seat sees one only where the space is in its vision and at its full intel (`view.ts`). Markers belong to no
 * seat. Only the QA events of sandbox games (`qa.ts`) and server code create or remove them.
 *
 * Remove when: Milestone 6 adds raiders and enemy warriors.
 */
import type pg from "pg";
import { AppError } from "../errors.ts";
import { SPACES } from "./map.ts";
import type { SpaceId } from "./map.ts";
import { runCommand } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";

export interface SpawnEnemyInput {
  gameId: string;
  space: SpaceId;
}

/** Creates a marker inside a transaction that holds the game lock; the database picks the id when none is given. */
export async function createEnemy(
  client: pg.PoolClient,
  gameId: string,
  space: SpaceId,
  id?: string,
): Promise<string> {
  if (!(SPACES as readonly string[]).includes(space)) {
    throw new AppError(400, "unknown_space", "That space is not on the map.");
  }
  const created = await client.query<{ id: string }>(
    "INSERT INTO enemies (game_id, id, space) VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), $3) RETURNING id",
    [gameId, id ?? null, space],
  );
  return (created.rows[0] as { id: string }).id;
}

/** Deletes a marker; false when the game has no such marker. `id` must be a UUID. Call under the game lock. */
export async function removeEnemy(client: pg.PoolClient, gameId: string, id: string): Promise<boolean> {
  const deleted = await client.query("DELETE FROM enemies WHERE game_id = $1 AND id = $2", [gameId, id]);
  return deleted.rowCount !== 0;
}

/** Puts an enemy marker in a space of a running game and returns its id. */
export async function spawnEnemy(deps: WorldDeps, input: SpawnEnemyInput): Promise<string> {
  const done = await runCommand<string>(deps, input.gameId, async ({ client, game }) => {
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    return { value: await createEnemy(client, game.id, input.space), changed: true };
  });
  if (done === null) {
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  return done;
}
