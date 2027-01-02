/**
 * Covers town names (#457): the written list, and that every town of a game, unclaimed outer towns included, gets one of
 * them, used once, stored with the game and sent the same to every seat, games made before names included.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createPool, DEFAULT_LIMITS } from "../src/db.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { drawTownNames, loadTownNames, nameUnnamedTowns } from "../src/world/town-name-store.ts";
import type { TownName } from "../src/world/town-name-store.ts";
import { TOWN_NAMES } from "../src/world/town-names.ts";
import { loadView } from "../src/world/view.ts";
import { createTestDatabase, testDatabaseUrl } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

describe("the written list of town names", () => {
  /** Guards the list itself: a few hundred names, none twice, each one capitalised word short enough for the map. */
  it("holds a few hundred different single words", () => {
    assert.ok(TOWN_NAMES.length >= 300, String(TOWN_NAMES.length));
    assert.equal(new Set(TOWN_NAMES.map((name) => name.toLowerCase())).size, TOWN_NAMES.length);
    for (const name of TOWN_NAMES) {
      assert.match(name, /^[A-Z][a-z]{4,14}$/);
    }
  });

  /** Guards the draw: names from the list, none twice even when every one is drawn, not the same each time. */
  it("draws different names from the list", () => {
    const all = drawTownNames(TOWN_NAMES.length);
    assert.deepEqual([...all].sort(), [...TOWN_NAMES].sort());
    assert.notDeepEqual(drawTownNames(32), drawTownNames(32));
    assert.throws(() => drawTownNames(TOWN_NAMES.length + 1), RangeError);
  });
});

describe("town names of a game", () => {
  let db: TestDatabase;
  let world: WorldDeps;
  const wall = new FakeWallClock();

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    world = { pool: db.pool, wall, handlers: worldHandlers };
  });
  afterEach(async () => {
    await db.close();
  });

  const sorted = async (gameId: string): Promise<TownName[]> =>
    (await loadTownNames(db.pool, gameId)).sort((a, b) => a.space.localeCompare(b.space));

  async function shown(gameId: string, seat: number): Promise<{ seat: number | null; space: string; name: string }[]> {
    const view = await loadView(world, gameId, seat, NO_PLAYER);
    assert.ok(view !== null);
    return view.map.places.towns;
  }

  /** Guards that every town of a new game, starting and unclaimed, has its own name, the same in every seat's view. */
  it("names every town once, the same for every seat", async () => {
    const id = await createGame(db.pool, wall, { seed: 5, seats: 8 });
    const towns = await shown(id, 0);
    assert.equal(towns.length, 32);
    assert.equal(towns.filter((town) => town.seat === null).length, 16);
    assert.equal(new Set(towns.map((town) => town.name)).size, towns.length);
    assert.ok(towns.every((town) => TOWN_NAMES.includes(town.name)));
    for (let seat = 1; seat < 8; seat += 1) {
      assert.deepEqual(await shown(id, seat), towns, `seat ${String(seat)}`);
    }
  });

  /** Guards that a game keeps its names: the view reads the stored ones, so changing the list renames nothing. */
  it("shows the stored name, whatever the list holds", async () => {
    const id = await createGame(db.pool, wall, { seed: 5 });
    const [first] = await shown(id, 0);
    assert.ok(first !== undefined);
    await db.pool.query("UPDATE town_names SET name = 'Gone' WHERE game_id = $1 AND space = $2", [id, first.space]);
    assert.equal((await shown(id, 1)).find((town) => town.space === first.space)?.name, "Gone");
  });

  /** Guards games made before names: each is named once, unclaimed towns included, and named games are left alone. */
  it("names the towns of older games, once", async () => {
    const older = await createGame(db.pool, wall, { seed: 5 });
    const other = await createGame(db.pool, wall, { seed: 6 });
    const named = await createGame(db.pool, wall, { seed: 7 });
    const spaces = (await sorted(older)).map((town) => town.space);
    const kept = await sorted(named);
    await db.pool.query("DELETE FROM town_names WHERE game_id <> $1", [named]);

    // Two servers starting together.
    await Promise.all([nameUnnamedTowns(db.pool), nameUnnamedTowns(db.pool)]);
    const given = await sorted(older);
    assert.deepEqual(given.map((town) => town.space), spaces);
    assert.equal(new Set(given.map((town) => town.name)).size, given.length);
    assert.equal((await sorted(other)).length, 16);
    assert.deepEqual(await sorted(named), kept);
    assert.equal((await shown(older, 0)).length, spaces.length);

    await nameUnnamedTowns(db.pool);
    assert.deepEqual(await sorted(older), given);
  });

  /**
   * Guards the server start against old stored maps: one without outer towns gets its starting towns named, and one
   * that cannot be named at all is reported and left, while the other games are still named.
   */
  it("names what it can of older maps and goes on past one it cannot", async (t) => {
    const broken = await createGame(db.pool, wall, { seed: 5 });
    const noOuter = await createGame(db.pool, wall, { seed: 6 });
    const good = await createGame(db.pool, wall, { seed: 7 });
    await db.pool.query("DELETE FROM town_names");
    // A stored map cannot be changed; these stand for maps written in an earlier shape.
    await db.pool.query("ALTER TABLE game_maps DISABLE TRIGGER USER");
    await db.pool.query("UPDATE game_maps SET map = map - 'domains' WHERE game_id = $1", [broken]);
    await db.pool.query(
      `UPDATE game_maps SET map = jsonb_set(map, '{domains}',
         (SELECT jsonb_agg(domain - 'outerTowns') FROM jsonb_array_elements(map -> 'domains') AS domain))
       WHERE game_id = $1`,
      [noOuter],
    );
    const warn = t.mock.method(console, "warn", () => undefined);

    await nameUnnamedTowns(db.pool);
    assert.equal((await sorted(broken)).length, 0);
    assert.equal((await sorted(noOuter)).length, 8);
    assert.equal((await sorted(good)).length, 16);
    assert.equal(warn.mock.callCount(), 1);
    assert.ok(String(warn.mock.calls[0]?.arguments[0]).includes(broken));
  });

  /** Guards the server start against a game row locked from outside: naming waits past the pool's lock limit. */
  it("waits for a locked game instead of failing the start", async () => {
    const id = await createGame(db.pool, wall, { seed: 5 });
    await db.pool.query("DELETE FROM town_names");
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("options", `-c search_path=${db.schema}`);
    const impatient = createPool(url.toString(), () => undefined, { ...DEFAULT_LIMITS, lockWaitMs: 200, statementMs: 200 });
    const holder = await db.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM games WHERE id = $1 FOR UPDATE", [id]);
      let done = false;
      const naming = nameUnnamedTowns(impatient).then(() => {
        done = true;
      });
      await sleep(1_000);
      assert.equal(done, false);
      await holder.query("COMMIT");
      await naming;
      assert.equal((await sorted(id)).length, 16);
    } finally {
      holder.release(true);
      await impatient.end();
    }
  });
});
