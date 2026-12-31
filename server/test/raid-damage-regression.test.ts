/**
 * What raids refused and hid before they could damage and rob towns, buildings and build sites (#507), and must go on
 * refusing and hiding: written to pass against the rules of #466 as well as the new ones. A protected space means a
 * fight and no loss, a fighting raider does nothing, the King's land and the hold's supply are never touched, no view
 * names a raider it may not see or the time of a raid, and another seat learns nothing of a seat's goods.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaRaid, qaSpawnUnit } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;

describe("what raids still refuse and hide", () => {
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

  /** Seat 0 has a town on `a1`, seat 1 one on `b1`; nobody ever hits. */
  const game = (): Promise<string> =>
    createGame(db.pool, wall, {
      map: withTowns(FIXTURE_MAP, [["a1"], ["b1"]]),
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      rulesKey: Buffer.alloc(32, 7),
      ruleset: { ...FLAT_GROUND, soldier_hit_percent: 0, raider_hit_percent: 0 },
    });

  const raider = async (id: string, space: string): Promise<string> =>
    (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;

  const stock = async (id: string, kind: string, place: string, amount: number): Promise<void> => {
    await db.pool.query(
      `INSERT INTO stores (game_id, place_kind, place_id, good, amount) VALUES ($1, $2, $3, 'stone', $4)
       ON CONFLICT (game_id, place_kind, place_id, good) DO UPDATE SET amount = $4`,
      [id, kind, place, amount],
    );
  };

  /** A build site with 40 stone arrived, put in directly. */
  async function site(id: string, seat: number, space: string): Promise<string> {
    const made = await db.pool.query<{ id: string }>(
      "INSERT INTO buildings (game_id, seat, kind, space, access) VALUES ($1, $2, 'quarry', $3, $3) RETURNING id",
      [id, seat, space],
    );
    const siteId = (made.rows[0] as { id: string }).id;
    await stock(id, "site", siteId, 40);
    return siteId;
  }

  async function amounts(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ place_kind: string; place_id: string; good: string; amount: number }>(
      "SELECT place_kind, place_id, good, amount FROM stores WHERE game_id = $1 ORDER BY 1, 2, 3",
      [id],
    );
    return rows.rows.map((row) => `${row.place_kind} ${row.place_id} ${row.good} ${String(row.amount)}`);
  }

  async function damaged(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ space: string }>("SELECT space FROM space_damage WHERE game_id = $1", [id]);
    return rows.rows.map((row) => row.space);
  }

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /**
   * Guards protection: with the raider's own space patrolled and scouted, a raid starts a fight and damages and takes
   * nothing, on a town, a site or a road.
   */
  it("fights instead of damaging or taking when the raider's space is protected", async () => {
    const id = await game();
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a2" });
    wall.advance(3 * HOUR);
    await settle(world, id);
    const enemy = await raider(id, "a2");
    await stock(id, "town", "a1", 40);
    await site(id, 0, "a2");
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "A_hold" });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a1" });
    const before = await amounts(id);
    const { raid } = await qaRaid(world, id, enemy);
    assert.notEqual(raid.movedTo, null);
    assert.deepEqual(await damaged(id), []);
    assert.deepEqual(await amounts(id), before);
    // And a second raid, now fighting, does nothing at all.
    const second = await qaRaid(world, id, enemy);
    assert.equal(second.raid.fighting, true);
    assert.deepEqual(await damaged(id), []);
    assert.deepEqual(await amounts(id), before);
  });

  /**
   * Guards the King's land and the hold's supply: a raider in reach of both, the King's land holding goods, never
   * damages it and never takes from it or from any hold.
   */
  it("never touches the King's land or a hold's supply", async () => {
    const id = await game();
    const held = await site(id, 0, "hub");
    const enemy = await raider(id, "a2");
    for (let round = 0; round < 8; round += 1) {
      const { raid } = await qaRaid(world, id, enemy);
      assert.notEqual(raid.target, "hub");
    }
    assert.ok(!(await damaged(id)).includes("hub"));
    const after = await amounts(id);
    assert.ok(after.includes(`site ${held} stone 40`));
    const fresh = await game();
    const holds = (rows: string[]): string[] => rows.filter((row) => row.startsWith("hold "));
    assert.deepEqual(holds(after), holds(await amounts(fresh)));
  });

  /**
   * Guards what another seat is sent: after raids beside seat 0's town and site, seat 1 gets no loss, no goods of
   * seat 0, no raider and nothing saying when a raid happened.
   */
  it("tells another seat nothing of goods, the raider or the raid", async () => {
    const id = await game();
    await stock(id, "town", "a1", 40);
    await site(id, 0, "a2");
    const before = await view(id, 1);
    const enemy = await raider(id, "a2");
    wall.advance(7_000);
    for (let round = 0; round < 8; round += 1) {
      await qaRaid(world, id, enemy);
    }
    const after = await view(id, 1);
    assert.deepEqual(after.units.enemies, []);
    assert.deepEqual(after.losses, []);
    assert.deepEqual(after.towns, before.towns);
    assert.deepEqual(after.supply, before.supply);
    assert.deepEqual(after.buildings, before.buildings);
    assert.deepEqual(after.builds, []);
    assert.deepEqual(after.wagons, before.wagons);
    const sent = JSON.stringify(after);
    assert.ok(!sent.includes(enemy));
    assert.ok(!/"(damagedAt|raidedAt|raid|raids)"/.test(sent));
    // The owner is not told where the raider is either.
    assert.deepEqual((await view(id, 0)).units.enemies, []);
  });
});
