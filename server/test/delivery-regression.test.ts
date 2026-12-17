/**
 * Regression tests for what message delivery already hid before the OQ-24 rule (#123), and what it must keep showing:
 * the recipient and third seats, the sender's own pending message, the sender's hidden bearer, and the QA truth view.
 * Written to pass both before and after that rule. The default vision is used: seat 0 sees A_hold, a1 and a2.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FLAT_GROUND, createTestDatabase, visibleMessages } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const HOP_MS = 600_000;
/** Seat 0 to seat 1 is six hops; the bearer is home after as many again. */
const DELIVERY_MS = 6 * HOP_MS;
const HOME_MS = 2 * DELIVERY_MS;
const SECRET = "the-regression-body";

describe("what delivery keeps hidden and shown", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let gameId: string;
  let messageId: string;
  let elapsed: number;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, ruleset: FLAT_GROUND });
    const sent = await sendMessage(world, { gameId, fromSeat: 0, toSeat: 1, body: SECRET, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    messageId = sent.messageId;
    elapsed = 0;
  });
  afterEach(async () => {
    await db.close();
  });

  function advanceTo(time: number): void {
    wall.advance(time - elapsed);
    elapsed = time;
  }

  async function view(seat: number): Promise<SeatView> {
    const seen = await loadView(world, gameId, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Guards the recipient: nothing about the message until the delivery instant, then the whole message with the exact delivery time, also while the bearer is still far from home. */
  it("shows the recipient the message exactly from delivery, with its time", async () => {
    advanceTo(DELIVERY_MS - 1);
    assert.deepEqual(await visibleMessages(world, gameId, 1), []);
    const expected = { id: messageId, fromSeat: 0, toSeat: 1, body: SECRET, sentAt: 0, deliveredAt: DELIVERY_MS };
    for (const time of [DELIVERY_MS, DELIVERY_MS + HOP_MS, HOME_MS, HOME_MS + HOP_MS]) {
      advanceTo(time);
      assert.deepEqual(await visibleMessages(world, gameId, 1), [expected], `at ${String(time)}`);
    }
  });

  /** Guards the third seat: it never gets the message, its id or its body, before delivery, after it or once the bearer is home. */
  it("never shows a third seat the message", async () => {
    for (let time = 0; time <= HOME_MS + HOP_MS; time += HOP_MS) {
      advanceTo(time);
      const text = JSON.stringify(await view(2));
      assert.equal(text.includes(messageId), false, `at ${String(time)}`);
      assert.equal(text.includes(SECRET), false, `at ${String(time)}`);
    }
  });

  /** Guards the sender's pending message: listed with its body and send time and no delivery time all the way out. */
  it("shows the sender the pending message with no delivery time while it is outbound", async () => {
    const expected = { id: messageId, fromSeat: 0, toSeat: 1, body: SECRET, sentAt: 0, deliveredAt: null };
    for (let time = 0; time < DELIVERY_MS; time += HOP_MS) {
      advanceTo(time);
      assert.deepEqual(await visibleMessages(world, gameId, 0), [expected], `at ${String(time)}`);
    }
  });

  /** Guards the bearer fog around delivery: while the sender's own bearer is outside vision, going out or coming back, their view has no bearer entry that carries the message. */
  it("leaves the sender's own bearer out of the view while it is outside vision", async () => {
    // It leaves vision on entering hub (3 hops) and is back in it on entering a2 (4 hops after delivery).
    for (const time of [3 * HOP_MS, DELIVERY_MS - 1, DELIVERY_MS, DELIVERY_MS + 3 * HOP_MS]) {
      advanceTo(time);
      const seen = await view(0);
      assert.equal(seen.units.bearers.some((bearer) => bearer.messageId === messageId), false, `at ${String(time)}`);
      assert.equal(seen.units.bearers.length, 1, "control: the idle bearer is shown");
    }
    advanceTo(DELIVERY_MS + 4 * HOP_MS);
    const back = (await view(0)).units.bearers.find((bearer) => bearer.messageId === messageId);
    assert.equal(back?.state, "returning", "control: it comes back into vision");
  });

  /** Guards the end of the trip: once the bearer is home the sender sees the message delivered, with the time it was delivered and not the time it got home. */
  it("shows the sender the delivery time once the bearer is home", async () => {
    advanceTo(HOME_MS);
    assert.equal((await visibleMessages(world, gameId, 0))[0]?.deliveredAt, DELIVERY_MS);
  });

  /** Guards the QA truth view, which is not filtered: it shows the delivery time from the delivery instant. */
  it("shows the QA reveal view the delivery at once", async () => {
    advanceTo(DELIVERY_MS);
    assert.equal((await loadRevealView(world, gameId)).messages[0]?.deliveredAt, DELIVERY_MS);
  });
});
