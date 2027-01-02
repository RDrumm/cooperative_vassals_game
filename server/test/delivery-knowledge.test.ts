/**
 * Covers when a sender learns that a message was delivered (design OQ-24, #123): by seeing the bearer on its way home,
 * the delivery instant included, or by the bearer getting home. Seat 0 sends to seat 1 along A_hold, a1, a2, hub, b2,
 * b1, B_hold on flat ground, one hop per `HOP_MS`; the bearer is delivered after six hops, comes back into seat 0's hold vision (a2)
 * after four more and is home after six. Until the sender has learned, their view must look as if undelivered.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, listMigrationFiles, runMigrations } from "../src/migrate.ts";
import { destroyBearer, sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { qaDeliverNow, qaViewAs } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FLAT_GROUND, createTestDatabase, visibleMessages } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const HOP_MS = 600_000;
const DELIVERY_MS = 6 * HOP_MS;
/** The returning bearer enters a2, the edge of seat 0's hold vision. */
const HOLD_SIGHT_MS = DELIVERY_MS + 4 * HOP_MS;
const HOME_MS = DELIVERY_MS + 6 * HOP_MS;

interface Knowledge {
  sender_saw_delivery: boolean;
  bearer_returned_at: string | null;
}

describe("what a sender learns of delivery", () => {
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
    await start();
  });
  afterEach(async () => {
    await db.close();
  });

  /** A new sandbox game with one message from seat 0 to seat 1 just sent. */
  async function start(ruleset: CreateGameOptions["ruleset"] = {}): Promise<void> {
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, ruleset: { ...FLAT_GROUND, ...ruleset } });
    messageId = await send(gameId, 1);
    elapsed = 0;
  }

  async function send(game: string, toSeat: number): Promise<string> {
    const sent = await sendMessage(world, { gameId: game, fromSeat: 0, toSeat, body: "word", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    return sent.messageId;
  }

  /** Moves the clock to `time` and settles, so a command that follows acts on the world as it is then. */
  async function advanceTo(time: number): Promise<void> {
    wall.advance(time - elapsed);
    elapsed = time;
    await settle(world, gameId);
  }

  function soldier(space: SpaceId, seat = 0): Promise<string> {
    return spawnUnit(world, { gameId, seat, kind: "soldier", space });
  }

  /** The delivery time seat 0's view gives for a message it sent. */
  async function senderSees(id = messageId): Promise<number | null> {
    const message = (await visibleMessages(world, gameId, 0)).find((candidate) => candidate.id === id);
    assert.ok(message !== undefined, "the sender lists their own message");
    return message.deliveredAt;
  }

  async function knowledge(): Promise<Knowledge | undefined> {
    const result = await db.pool.query<Knowledge>(
      "SELECT sender_saw_delivery, bearer_returned_at FROM messages WHERE id = $1",
      [messageId],
    );
    return result.rows[0];
  }

  /** A view without the two fields that move whenever anything at all happens. */
  async function stable(seat: number): Promise<Partial<SeatView>> {
    const view: Partial<SeatView> = { ...(await loadView(world, gameId, seat, NO_PLAYER)) };
    delete view.revision;
    delete view.serverTime;
    return view;
  }

  /** Guards the core secret: with the delivery out of sight, the sender's whole view just after it is the view from just before, so no field (message, bearer, vision or intel) tells it happened. */
  it("leaves the sender's whole view unchanged at an unseen delivery", async () => {
    await advanceTo(DELIVERY_MS - 1);
    const before = await stable(0);
    await advanceTo(DELIVERY_MS);
    assert.deepEqual(await stable(0), before);
    assert.equal((await visibleMessages(world, gameId, 1)).length, 1, "control: it was delivered");
  });

  /** Guards "seeing it come home counts": nothing until the returning bearer enters the hold's vision, then delivered with the delivery time, stored as seen. */
  it("shows the delivery once the returning bearer enters the hold's vision", async () => {
    for (const time of [DELIVERY_MS, DELIVERY_MS + 2 * HOP_MS, HOLD_SIGHT_MS - 1]) {
      await advanceTo(time);
      assert.equal(await senderSees(), null, `at ${String(time)}`);
    }
    assert.deepEqual(await knowledge(), { sender_saw_delivery: false, bearer_returned_at: null });
    await advanceTo(HOLD_SIGHT_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
    assert.deepEqual(await knowledge(), { sender_saw_delivery: true, bearer_returned_at: null });
  });

  /** Guards the homecoming record: the time the bearer got back is stored, apart from the delivery time, which is what the sender is shown. */
  it("records when the bearer got home", async () => {
    await advanceTo(HOME_MS);
    assert.deepEqual(await knowledge(), { sender_saw_delivery: true, bearer_returned_at: String(HOME_MS) });
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards homecoming as its own way to learn: a delivery not marked as seen (as a bearer already on its last hop when this rule was installed is) stays hidden until the bearer is home. */
  it("shows the delivery when the bearer gets home even if it was never marked seen", async () => {
    await advanceTo(HOME_MS - HOP_MS);
    await db.pool.query("UPDATE messages SET sender_saw_delivery = false WHERE id = $1", [messageId]);
    assert.equal(await senderSees(), null);
    await advanceTo(HOME_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards "saw it happen": a unit of the sender's whose vision covers the recipient's hold makes the delivery known at once, and it stays known after that unit is gone, while an unwatched delivery to seat 2 stays unknown. */
  it("shows a delivery seen as it happens, for good", async () => {
    const unwatched = await send(gameId, 2);
    const unitId = await soldier("b1");
    await advanceTo(DELIVERY_MS - 1);
    assert.equal(await senderSees(), null);
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
    assert.equal(await senderSees(unwatched), null, "control: nothing saw seat 2's delivery");
    await db.pool.query("DELETE FROM units WHERE game_id = $1 AND id = $2", [gameId, unitId]);
    await advanceTo(DELIVERY_MS + HOP_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards the bearer moving into a unit's vision: a unit two spaces short of the recipient's hold misses the delivery and learns it when the returning bearer enters a space it sees, and keeps it after the bearer has moved on. */
  it("shows the delivery when the returning bearer walks into a unit's vision", async () => {
    const unitId = await soldier("b2");
    await advanceTo(DELIVERY_MS + HOP_MS - 1);
    assert.equal(await senderSees(), null);
    await advanceTo(DELIVERY_MS + HOP_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
    await db.pool.query("DELETE FROM units WHERE game_id = $1 AND id = $2", [gameId, unitId]);
    await advanceTo(DELIVERY_MS + 3 * HOP_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards a unit moving to where it sees the returning bearer: the delivery is learned when the unit arrives, between two of the bearer's own arrivals. */
  it("shows the delivery when a unit walks into sight of the returning bearer", async () => {
    // C_hold to c1 takes half a bearer hop on flat ground. The bearer is in hub from 3 to 4 hops after delivery.
    const unitId = await soldier("C_hold");
    const departs = DELIVERY_MS + 3 * HOP_MS;
    await advanceTo(departs);
    await setUnitDestination(world, { gameId, unitId, destination: "c1" });
    const arrives = departs + HOP_MS / 2;
    await advanceTo(arrives - 1);
    assert.equal(await senderSees(), null);
    await advanceTo(arrives);
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards a unit that appears in sight of the returning bearer without any move: the delivery is learned at once. */
  it("shows the delivery when a unit appears in sight of the returning bearer", async () => {
    await advanceTo(DELIVERY_MS + HOP_MS / 2);
    assert.equal(await senderSees(), null);
    await soldier("b1");
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards that sight is judged where and when things are: a unit that saw the recipient's hold but left before the delivery learns nothing until the returning bearer reaches a space it sees from its new post. */
  it("gives a unit that left before the delivery no sight of it", async () => {
    const unitId = await soldier("b1");
    await advanceTo(3 * HOP_MS);
    await setUnitDestination(world, { gameId, unitId, destination: "hub" });
    await advanceTo(DELIVERY_MS + 2 * HOP_MS - 1);
    assert.equal(await senderSees(), null);
    await advanceTo(DELIVERY_MS + 2 * HOP_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
  });

  /** Guards event order at one instant: a unit whose move out of sight was queued before the delivery has already left when the delivery is judged. */
  it("does not count a unit that left in an earlier event of the same instant", async () => {
    // A road hop takes 1.5 hops' time here, queued at 4.5 hops: before the bearer's last arrival is queued at 5.
    await start({ unit_seconds_per_hop: 900 });
    const unitId = await soldier("b1");
    await advanceTo(DELIVERY_MS - 1.5 * HOP_MS);
    await setUnitDestination(world, { gameId, unitId, destination: "b2" });
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), null);
  });

  /** Guards the other order at one instant: a unit whose move out of sight was queued after the delivery is still there when the delivery is judged, so it counts; an unwatched delivery to seat 2 does not. */
  it("counts a unit that leaves in a later event of the same instant", async () => {
    const unwatched = await send(gameId, 2);
    const unitId = await soldier("b1");
    await advanceTo(DELIVERY_MS - HOP_MS / 2);
    await setUnitDestination(world, { gameId, unitId, destination: "b2" });
    // The same state, one millisecond earlier, shows nothing: the sight is the delivery's.
    await advanceTo(DELIVERY_MS - 1);
    assert.equal(await senderSees(), null);
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
    assert.equal(await senderSees(unwatched), null, "control: nothing saw seat 2's delivery");
  });

  /** Guards that only the sender's own vision counts: the recipient's and a third seat's units around the delivery teach the sender nothing. */
  it("learns nothing from other seats' units", async () => {
    await soldier("b1", 1);
    await soldier("b1", 2);
    await soldier("B_hold", 2);
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), null);
  });

  /** Guards that sight is per message: seeing one delivery says nothing about another of the same sender's. */
  it("reveals only the delivery that was seen", async () => {
    const toC = await send(gameId, 2);
    await soldier("b1");
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), DELIVERY_MS);
    assert.equal(await senderSees(toC), null, "delivered to seat 2 a hop ago, out of sight");
  });

  /** Guards that sight stays in its game: a unit in one game teaches the same seat nothing about a delivery in another. */
  it("does not carry sight across games", async () => {
    const other = gameId;
    const otherMessage = messageId;
    await start();
    await soldier("b1");
    await advanceTo(DELIVERY_MS);
    assert.equal(await senderSees(), DELIVERY_MS, "control: seen in this game");
    gameId = other;
    messageId = otherMessage;
    await settle(world, other);
    assert.equal(await senderSees(), null);
  });

  /** Guards the QA delivery and view-as: delivering at once out of sight hides it from view-as of the sender exactly as a normal arrival would, while the reveal view shows the truth. */
  it("hides a QA delivery from the sender's view-as until learned", async () => {
    await qaDeliverNow(world, gameId, 0, 0);
    assert.equal((await qaViewAs(world, gameId, 0)).messages[0]?.deliveredAt, null);
    assert.equal((await qaViewAs(world, gameId, 1)).messages[0]?.deliveredAt, 0, "the recipient has it");
    assert.equal((await loadRevealView(world, gameId)).messages[0]?.deliveredAt, 0);
    await advanceTo(4 * HOP_MS);
    assert.equal((await qaViewAs(world, gameId, 0)).messages[0]?.deliveredAt, 0, "control: seen on the way home");
  });

  /** Guards a bearer lost on the way home before the sender saw it: the news is lost with it, and the message never shows as delivered to the sender. */
  it("never shows an unseen delivery whose bearer is destroyed", async () => {
    await advanceTo(DELIVERY_MS + HOP_MS);
    await destroyBearer(world, { gameId, seat: 0, slot: 0 });
    await advanceTo(10 * HOME_MS);
    assert.equal(await senderSees(), null);
    assert.equal((await visibleMessages(world, gameId, 1))[0]?.deliveredAt, DELIVERY_MS);
  });

  /** Guards the upgrade: every delivery made before the rule stays shown to its sender, also one whose bearer is still walking home, and an undelivered message is marked neither way. */
  it("marks every earlier delivery as known, a returning bearer or not", async () => {
    const old = await createTestDatabase();
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    try {
      const files = await listMigrationFiles(MIGRATIONS_DIR);
      const upgrade = files.indexOf("0012_delivery_knowledge.sql");
      for (const name of files.slice(0, upgrade)) {
        await copyFile(join(MIGRATIONS_DIR, name), join(dir, name));
      }
      // `createGame` stores the game's map, rules key and starting stock and reads the towns, so those tables are there too.
      await copyFile(join(MIGRATIONS_DIR, "0020_game_maps.sql"), join(dir, "0020_game_maps.sql"));
      await copyFile(join(MIGRATIONS_DIR, "0021_rules_rng_key.sql"), join(dir, "0021_rules_rng_key.sql"));
      await copyFile(join(MIGRATIONS_DIR, "0030_stores.sql"), join(dir, "0030_stores.sql"));
      await copyFile(join(MIGRATIONS_DIR, "0033_towns.sql"), join(dir, "0033_towns.sql"));
      await copyFile(join(MIGRATIONS_DIR, "0044_town_names.sql"), join(dir, "0044_town_names.sql"));
      await runMigrations(old.pool, dir);
      const game = await createGame(old.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      const ids: string[] = [];
      for (const deliveredAt of [100, 100, null]) {
        const row = await old.pool.query<{ id: string }>(
          `INSERT INTO messages (game_id, sender_seat, recipient_seat, body, sent_at, delivered_at, idempotency_key)
           VALUES ($1, 0, 1, 'old', 0, $2, $3) RETURNING id`,
          [game, deliveredAt, randomUUID()],
        );
        ids.push((row.rows[0] as { id: string }).id);
      }
      await old.pool.query(
        `UPDATE bearers SET state = 'returning', message_id = $2, route = '{A_hold,a1}', from_index = 1, to_index = 0,
           departed_at = 100, arrives_at = 200 WHERE game_id = $1 AND seat = 0 AND slot = 0`,
        [game, ids[1]],
      );
      await runMigrations(old.pool, MIGRATIONS_DIR);
      const rows = await old.pool.query<{ id: string; sender_saw_delivery: boolean }>(
        "SELECT id, sender_saw_delivery FROM messages",
      );
      const saw = new Map(rows.rows.map((row) => [row.id, row.sender_saw_delivery]));
      assert.deepEqual(ids.map((id) => saw.get(id)), [true, true, false]);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await old.close();
    }
  });
});
