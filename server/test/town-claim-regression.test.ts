/**
 * Regression tests written before outer towns could be claimed (#505), passing on the code from before and after: an
 * unclaimed town is nobody's. No town command works on it, no Wagon goes to or from it outside the claim itself, nothing
 * is built on it, and every seat is told only where it is and whom it is reserved for. Seat 0 has the town `a2` and the
 * outer town `c1`, seat 1 the town `b1` and the outer town `b2`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { previewBuild } from "../src/world/builders.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSendWagon } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setTownLineDisabled, setTownRequest } from "../src/world/towns.ts";
import { loadView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const townsOf = [
  { towns: ["a2"], outerTowns: ["c1"] },
  { towns: ["b1"], outerTowns: ["b2"] },
  { towns: [], outerTowns: [] },
];
const MAP: StoredMap = {
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, ...townsOf[domain.seat] })),
};

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

describe("an unclaimed town is nobody's", () => {
  let db: TestDatabase;
  let world: WorldDeps;
  let id: string;
  let accountId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    const wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    accountId = (await createAccount(db.pool, "Alice", 10))?.accountId ?? "";
    id = await createGame(db.pool, wall, {
      map: MAP, seed: 1, sandbox: true, randomRaiders: false, ruleset: FLAT_GROUND, accountIds: [accountId],
    });
  });
  afterEach(async () => {
    await db.close();
  });

  /** Guards the town commands: the reserved seat's own unclaimed town and another's are refused like any other space. */
  it("takes no town command", async () => {
    for (const space of ["c1", "b2"]) {
      const input = { gameId: id, seat: 0, accountId, space, good: "grain", idempotencyKey: randomUUID() };
      await assert.rejects(setTownRequest(world, { ...input, hours: 3 }), refusal(400, "not_your_town"), space);
      await assert.rejects(setTownLineDisabled(world, { ...input, disabled: true }), refusal(400, "not_your_town"), space);
    }
  });

  /** Guards Wagons: none goes to or from an unclaimed town, the seat's own reserved one included. */
  it("takes no Wagon", async () => {
    for (const space of ["c1", "b2", "b1"]) {
      for (const [from, to] of [["A_hold", space], [space, "A_hold"]] as const) {
        await assert.rejects(
          qaSendWagon(world, id, { seat: 0, from, to, cargo: [{ good: "wood", amount: 1 }] }),
          refusal(400, "not_your_place"),
          `${from} to ${to}`,
        );
      }
    }
  });

  /** Guards building: nothing goes on the space of an unclaimed town. */
  it("has nothing built on it", async () => {
    for (const space of ["c1", "b2"]) {
      await assert.rejects(
        previewBuild(world, { gameId: id, seat: 0, accountId: NO_PLAYER, space, building: "farm" }),
        refusal(409, "cannot_build_here"),
        space,
      );
    }
  });

  /** Guards what every seat is told: where an unclaimed town is and whom it is reserved for, and no goods of it. */
  it("is only a place with its reservation", async () => {
    for (const seat of [0, 1]) {
      const view = await loadView(world, id, seat, NO_PLAYER);
      assert.ok(view !== null);
      assert.deepEqual(
        view.map.places.towns
          .filter((town) => town.space === "c1" || town.space === "b2")
          // The names are drawn at random (#457).
          .map((town) => ({ ...town, name: typeof town.name })),
        [
          { seat: null, space: "c1", reservedFor: 0, name: "string" },
          { seat: null, space: "b2", reservedFor: 1, name: "string" },
        ],
      );
      assert.deepEqual(view.towns.map((town) => town.space), [seat === 0 ? "a2" : "b1"]);
    }
  });
});
