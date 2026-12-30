/**
 * Regression tests written before Wagons (#503), for what that change touches: what the database already refused in
 * `losses` and `stores`, which it widens, and what each seat is sent of losses, supply and vision, which Wagons join.
 * They pass on the code from before and after. How raiders treat bearers and Builders, and the QA token and sandbox
 * refusals, are pinned by `noncombatants.test.ts`, `route-table.test.ts` and `qa-refusals.test.ts`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSetSupply, qaSpawnUnit } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

describe("what Wagons must not change", () => {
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

  const game = (map = FIXTURE_MAP): Promise<string> =>
    createGame(db.pool, wall, {
      map, seed: 1, sandbox: true, randomRaiders: false, ruleset: FLAT_GROUND,
    });

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  const loss = (id: string, kind: string, space: string | null): Promise<unknown> =>
    db.pool.query(
      "INSERT INTO losses (game_id, seat, unit_id, kind, space, lost_at) VALUES ($1, 0, $2, $3, $4, 0)",
      [id, randomUUID(), kind, space],
    );

  const store = (id: string, placeKind: string, amount: number): Promise<unknown> =>
    db.pool.query(
      "INSERT INTO stores (game_id, place_kind, place_id, good, amount) VALUES ($1, $2, 'x', 'gold', $3)",
      [id, placeKind, amount],
    );

  /** Guards the loss list's rules: an unknown kind is refused, and only a bearer's loss may lack a space. */
  it("refuses a loss of an unknown kind, or a soldier's or Builder's without a space", async () => {
    const id = await game();
    await assert.rejects(loss(id, "scout", "a1"), /losses_kind_check/);
    await assert.rejects(loss(id, "soldier", null), /losses_space_known/);
    await assert.rejects(loss(id, "builder", null), /losses_space_known/);
    await loss(id, "bearer", null);
  });

  /** Guards the goods list's rules: an unknown kind of place and an amount below zero are refused. */
  it("refuses goods at an unknown kind of place, or an amount below zero", async () => {
    const id = await game();
    await assert.rejects(store(id, "nowhere", 1), /stores_place_kind_check/);
    await assert.rejects(store(id, "hold", -1), /stores_amount_check/);
  });

  /** Guards who learns of a loss and what it says: its owner alone, and a Builder's entry holds no more than before. */
  it("sends a lost Builder to its owner alone, with the same four fields", async () => {
    const id = await game(withTowns(FIXTURE_MAP, [["a1"]]));
    // A raider cannot appear on a hold, so it is put on seat 0's afterwards; a new unit elsewhere then syncs.
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "c1" });
    await db.pool.query("UPDATE enemies SET space = 'A_hold' WHERE id = $1", [unitId]);
    await qaSpawnUnit(world, id, { kind: "scout", seat: 2, space: "C_hold" });
    const { losses } = await view(id, 0);
    const builderLosses = losses.filter((loss) => loss.kind === "builder");
    assert.equal(builderLosses.length, 1);
    assert.deepEqual(Object.keys(builderLosses[0] as object).sort(), ["kind", "lostAt", "space", "unitId"]);
    for (const seat of [1, 2]) {
      assert.deepEqual((await view(id, seat)).losses, []);
    }
  });

  /** Guards the supply and vision: a seat's amounts are in its own view only, and it sees only from its hold and units. */
  it("sends a seat its own supply only and no more vision", async () => {
    const id = await game();
    const before = await view(id, 1);
    await qaSetSupply(world, id, 0, "metal", 77);
    const after = await view(id, 1);
    assert.deepEqual(after.supply, before.supply);
    assert.equal((await view(id, 0)).supply.find((one) => one.good === "metal")?.amount, 77);
    assert.deepEqual((await view(id, 0)).vision, ["A_hold", "a1", "a2"]);
  });
});
