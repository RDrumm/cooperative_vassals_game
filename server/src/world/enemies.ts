/**
 * Enemy markers (decision Q5 in #196): a stationary stand-in for raiders and warriors, so fog of war can be built and
 * tested. A seat sees one only where the space is in its vision and at its full intel (`view.ts`). The command here is
 * server-side only: no route calls it.
 *
 * Remove when: Milestone 6 adds raiders and enemy warriors.
 */
import { AppError } from "../errors.ts";
import { SPACES } from "./map.ts";
import type { SpaceId } from "./map.ts";
import { runCommand } from "./settle.ts";
import type { WorldDeps } from "./settle.ts";

export interface SpawnEnemyInput {
  gameId: string;
  space: SpaceId;
}

/** Puts an enemy marker in a space of a running game and returns its id. */
export async function spawnEnemy(deps: WorldDeps, input: SpawnEnemyInput): Promise<string> {
  const done = await runCommand<string>(deps, input.gameId, async ({ client, game }) => {
    if (game.status !== "running") {
      throw new AppError(409, "game_finished", "The game is over.");
    }
    if (!(SPACES as readonly string[]).includes(input.space)) {
      throw new AppError(400, "unknown_space", "That space is not on the map.");
    }
    const created = await client.query<{ id: string }>(
      "INSERT INTO enemies (game_id, space) VALUES ($1, $2) RETURNING id",
      [game.id, input.space],
    );
    return { value: (created.rows[0] as { id: string }).id, changed: true };
  });
  if (done === null) {
    throw new AppError(404, "game_not_found", "That game does not exist.");
  }
  return done;
}
