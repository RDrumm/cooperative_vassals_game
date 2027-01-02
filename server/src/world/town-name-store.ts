/** Gives a game's towns their names (#457): drawn at random from the written list, each used once in the game. */
import { randomInt } from "node:crypto";
import type pg from "pg";
import { NO_TIME_LIMITS_SQL } from "../db.ts";
import type { SpaceId, StoredMap } from "./game-map.ts";
import { TOWN_NAMES } from "./town-names.ts";

export interface TownName {
  space: SpaceId;
  name: string;
}

/**
 * `count` different names from the list, in random order. The draw is its own: not the rules' generator, so naming
 * changes nothing else a game draws, and not the map seed, which fixes only the map.
 */
export function drawTownNames(count: number): string[] {
  if (count > TOWN_NAMES.length) {
    throw new RangeError(`There are only ${String(TOWN_NAMES.length)} town names for ${String(count)} towns`);
  }
  const left = [...TOWN_NAMES];
  return Array.from({ length: count }, () => left.splice(randomInt(left.length), 1)[0] as string);
}

/** Names every town on the map, starting and outer; call once per game, inside a transaction. */
export async function saveTownNames(client: pg.PoolClient, gameId: string, map: StoredMap): Promise<void> {
  // A map stored before outer towns existed (#345) has no list of them.
  // Remove when: no game made before #345 is left.
  const spaces = map.domains.flatMap((domain: { towns: SpaceId[]; outerTowns?: SpaceId[] }) => [
    ...domain.towns,
    ...(domain.outerTowns ?? []),
  ]);
  await client.query(
    "INSERT INTO town_names (game_id, space, name) SELECT $1, * FROM unnest($2::text[], $3::text[])",
    [gameId, spaces, drawTownNames(spaces.length)],
  );
}

export async function loadTownNames(db: pg.Pool | pg.PoolClient, gameId: string): Promise<TownName[]> {
  const result = await db.query<TownName>("SELECT space, name FROM town_names WHERE game_id = $1", [gameId]);
  return result.rows;
}

/**
 * Names the towns of every game that has a map and no names: the games made before names existed. The server runs it
 * after the migrations, before it serves anything; a second run, or a second server starting, changes nothing. It runs
 * without the time limits, as `recoverDowntime` does: a game locked from outside makes the start wait. A game whose
 * towns cannot be named is reported and left without names, for the next start to try again; it must not stop the
 * server from starting.
 *
 * Remove when: no game made before #457 is left.
 */
export async function nameUnnamedTowns(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(NO_TIME_LIMITS_SQL);
    const unnamed = await client.query<{ game_id: string }>(
      "SELECT m.game_id FROM game_maps m WHERE NOT EXISTS (SELECT 1 FROM town_names n WHERE n.game_id = m.game_id)",
    );
    for (const { game_id: gameId } of unnamed.rows) {
      try {
        await nameTownsOf(client, gameId);
      } catch (error) {
        // A connection that cannot roll back is gone: that is not this game's fault, so the start fails.
        await client.query("ROLLBACK").catch(() => {
          throw error;
        });
        console.warn(`could not name the towns of game ${gameId}:`, error);
      }
    }
  } finally {
    // Closed, not pooled: it has no time limits.
    client.release(true);
  }
}

async function nameTownsOf(client: pg.PoolClient, gameId: string): Promise<void> {
  await client.query("BEGIN");
  // The game's row lock makes a second server wait, and then find the names there.
  await client.query("SELECT 1 FROM games WHERE id = $1 FOR UPDATE", [gameId]);
  if ((await loadTownNames(client, gameId)).length === 0) {
    const stored = await client.query<{ map: StoredMap }>("SELECT map FROM game_maps WHERE game_id = $1", [gameId]);
    // No row: the game was deleted meanwhile.
    if (stored.rows[0] !== undefined) {
      await saveTownNames(client, gameId, stored.rows[0].map);
    }
  }
  await client.query("COMMIT");
}
