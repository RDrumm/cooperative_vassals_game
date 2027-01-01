/**
 * What raider camps (#573) must not change, on a map with room for them and over runs long enough for camps to form:
 * the raiders drawn before the first camp, where raiders may appear, cover, and that a seat's view and the revision
 * show nothing of it. It uses nothing that came with camps, so it also runs against the code before them.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import { discMap } from "./fixtures/disc-map.ts";
import { createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const BATCH = 6 * 3_600_000;
const HOLDS = ["-9,0", "9,-9", "0,9"];
const MAP = discMap(9, HOLDS);

describe("what raider camps leave unchanged", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
  });
  afterEach(async () => {
    await db.close();
  });

  // No raid within a stay, so no raider is taken to a patrol.
  const game = (options: Partial<CreateGameOptions> = {}): Promise<string> =>
    createGame(db.pool, wall, {
      map: MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: true,
      rulesKey: Buffer.alloc(32, 7),
      ruleset: { raid_interval_hours: 96 },
      ...options,
    });

  /** Passes one batch interval and returns the spaces of the raiders that appeared at its end. */
  async function batch(id: string, number: number): Promise<string[]> {
    wall.advance(BATCH);
    await settle(world, id);
    const rows = await db.pool.query<{ space: string }>(
      "SELECT space FROM enemies WHERE game_id = $1 AND appeared_at = $2",
      [id, number * BATCH],
    );
    // Sorted here, as databases differ in how they sort these names.
    return rows.rows.map((row) => row.space).sort();
  }

  /** Guards the draws of a game with no camp yet: the same key puts the raiders on the same spaces as before camps. */
  it("draws the same raiders as before until the first camp", async () => {
    const id = await game();
    const drawn: string[] = [];
    for (let number = 1; number <= 8; number += 1) {
      drawn.push((await batch(id, number)).join(" "));
    }
    assert.deepEqual(drawn, PINNED.map((spaces) => spaces.split(" ").sort().join(" ")));
  });

  /** Guards where a raider may be, and cover, through the redirecting of picks: never a hold, the capital, a covered space or two to a space. */
  it("never puts a raider on a hold, the capital, a covered space or another raider", async () => {
    const id = await game();
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "4,0" });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "4,0" });
    const banned = new Set([...HOLDS, "hub", "4,0", "5,0", "3,0", "4,1", "4,-1", "5,-1", "3,1"]);
    for (let number = 1; number <= 48; number += 1) {
      const appeared = await batch(id, number);
      // Full intel takes a while, so cover is judged from the second batch.
      assert.ok(number === 1 || appeared.every((space) => !banned.has(space)), appeared.join(" "));
      assert.ok(appeared.length >= 2 && appeared.length <= 3, String(appeared.length));
      const all = await db.pool.query<{ space: string }>("SELECT space FROM enemies WHERE game_id = $1", [id]);
      assert.equal(new Set(all.rows.map((row) => row.space)).size, all.rows.length);
    }
  });

  /**
   * Guards Must 7: no seat's view changes, and the revision moves only at batch times, by the same each time, while
   * camps may form and take raiders. Settled hourly, so an event between batches would show.
   */
  it("shows every seat nothing new over twelve days", async () => {
    const id = await game();
    const seen = async (seat: number): Promise<{ revision: number; content: unknown }> => {
      const view = await loadView(world, id, seat, NO_PLAYER);
      assert.ok(view !== null);
      return { revision: view.revision, content: { ...view, revision: 0, serverTime: 0 } };
    };
    const before = await Promise.all([0, 1, 2].map(seen));
    const moved: number[] = [];
    let revision = before[0]?.revision as number;
    for (let hour = 1; hour <= 48 * 6; hour += 1) {
      wall.advance(BATCH / 6);
      const settled = await settle(world, id);
      if (hour % 6 !== 0) {
        assert.equal(settled.revision, revision, `hour ${String(hour)}`);
        continue;
      }
      moved.push(settled.revision - revision);
      revision = settled.revision;
      for (const seat of [0, 1, 2]) {
        assert.deepEqual((await seen(seat)).content, before[seat]?.content, `seat ${String(seat)}, hour ${String(hour)}`);
      }
    }
    assert.ok(moved.every((step) => step > 0 && step === moved[0]), moved.join());
  });
});

/** Drawn by the code before camps. */
const PINNED: string[] = [
  "-1,1 3,4 5,-7",
  "-1,3 3,-6 -6,-1",
  "1,0 1,-8 3,-2",
  "-4,-3 4,5 7,-9",
  "3,2 -6,5 -7,0",
  "1,3 -2,0 -8,5",
  "3,-7 5,-2 7,-6",
  "-2,-6 -4,-2 -7,3",
];
