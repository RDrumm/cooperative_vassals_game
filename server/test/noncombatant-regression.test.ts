/**
 * Regression tests written before raiders destroyed bearers (#419): what was hidden about a destroyed bearer and about a
 * raider a bearer meets stays hidden. They pass before and after that rule exists, so they check for what must never be
 * sent, not for the exact list of bearers.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { destroyBearer, sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSpawnUnit } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOP = 600_000;
const BODY = "the-lost-body";

describe("what destroying bearers must not show", () => {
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

  const game = (): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP, seed: 1, sandbox: true, randomRaiders: false, ruleset: FLAT_GROUND,
    });

  const send = async (id: string): Promise<string> =>
    (await sendMessage(world, {
      gameId: id, fromSeat: 0, toSeat: 1, body: BODY, accountId: NO_PLAYER, idempotencyKey: randomUUID(),
    })).messageId;

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Guards the loss of an outbound bearer: no other seat is sent any of it, its owner is not sent what it carried or where it was, and the message never shows as delivered. */
  it("tells nobody what a destroyed bearer carried or where it was", async () => {
    const id = await game();
    const messageId = await send(id);
    await pass(id, HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    await pass(id, 20 * HOP);
    for (const seat of [1, 2]) {
      const seen = await view(id, seat);
      assert.deepEqual([seen.units.others, seen.messages, seen.losses], [[], [], []], `seat ${String(seat)}`);
      assert.equal(JSON.stringify(seen).includes(messageId), false);
    }
    const own = await view(id, 0);
    assert.deepEqual(own.messages.map((message) => message.deliveredAt), [null]);
    assert.deepEqual(own.losses, []);
    assert.ok(own.units.bearers.every((bearer) => bearer.messageId === null && bearer.travel === null));
  });

  /** Guards a bearer destroyed on its way home after delivering out of sight: the sender never learns of the delivery. */
  it("leaves a delivery unseen when the bearer is lost on the way home", async () => {
    const id = await game();
    await send(id);
    await pass(id, 6 * HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    await pass(id, 20 * HOP);
    assert.deepEqual((await view(id, 0)).messages.map((message) => message.deliveredAt), [null]);
  });

  /** Guards a bearer walking into a raider nobody scouted: no seat is sent the raider at any step. */
  it("never shows a hidden raider a bearer walks into", async () => {
    const id = await game();
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await send(id);
    for (let step = 0; step < 14; step += 1) {
      await pass(id, HOP);
      for (const seat of [0, 1, 2]) {
        const seen = await view(id, seat);
        assert.deepEqual(seen.units.enemies, [], `step ${String(step)}, seat ${String(seat)}`);
        assert.equal(JSON.stringify(seen).includes(unitId), false);
      }
    }
  });
});
