/**
 * Covers bearers and Builders (the queued ones of #530) against raiders (#419, design MH-22): when they are destroyed, what protects them, how a
 * fight stops them (progress gained outside the fight up to 99%, none inside it; held Soldiers keep theirs), when
 * they come back, and what each seat is sent.
 * The map is a road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold`; a bearer's hop takes 10 minutes and a unit's or Builder's 5.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { destroyBearer, sendMessage } from "../src/world/bearers.ts";
import { removeJob } from "../src/world/builders.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaDeliverNow, qaKickSeat, qaOrder, qaRemoveUnit, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { OwnBearerView, OwnUnitView, SeatView } from "../src/world/view.ts";
import { BuilderWorld, HOP as HOP_B, TWO_FIRST } from "./builder-helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, visibleMessages } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const HOP = 10 * MIN;
const UNIT_HOP = 5 * MIN;
const DAY = 24 * HOUR;

/** Nobody ever hits, so a fight runs until a test ends it. */
const NO_HITS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 0 };
/** The raider always hits, the Soldiers never do, and one hit is enough. */
const RAIDER_WINS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 100, soldier_health: 1 };

describe("raiders against bearers", () => {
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

  const game = (ruleset: Partial<Ruleset> = NO_HITS, accountIds: string[] = []): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP, seed: 1, sandbox: true, randomRaiders: false, rulesKey: Buffer.alloc(32, 7), accountIds,
      // No raids, so a raider stays where a test puts it.
      ruleset: { ...FLAT_GROUND, raid_interval_hours: 96, ...ruleset },
    });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function view(id: string, seat = 0): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  const unit = (id: string, kind: UnitKind, space: string, seat = 0): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind, space });

  const raider = async (id: string, space: string): Promise<string> =>
    (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;

  /** No raider appears on a hold, but one can come to it, so it is put there after appearing elsewhere. */
  async function raiderOnHold(id: string, hold: string): Promise<string> {
    const raiderId = await raider(id, "c1");
    await db.pool.query("UPDATE enemies SET space = $3 WHERE game_id = $1 AND id = $2", [id, raiderId, hold]);
    return raiderId;
  }

  /** A raider and a Soldier of `seat` with full intel: the fight has started when this returns. */
  async function fight(id: string, space: string, seat = 2): Promise<{ soldierId: string; raiderId: string }> {
    const soldierId = await unit(id, "soldier", space, seat);
    const raiderId = await raider(id, space);
    await qaSetIntel(world, id, seat, space, 100);
    return { soldierId, raiderId };
  }

  const send = async (id: string, fromSeat = 0, toSeat = 1): Promise<string> =>
    (await sendMessage(world, {
      gameId: id, fromSeat, toSeat, body: "hello", accountId: NO_PLAYER, idempotencyKey: randomUUID(),
    })).messageId;

  const order = async (id: string, unitId: string, destination: string): Promise<void> => {
    await sendOrder(world, {
      gameId: id, fromSeat: 0, accountId: NO_PLAYER, unitId, destination, idempotencyKey: randomUUID(),
    });
  };

  const bearer = async (id: string, seat = 0, slot = 0): Promise<OwnBearerView | undefined> =>
    (await view(id, seat)).units.bearers.find((one) => one.slot === slot);

  const own = async (id: string, unitId: string, seat = 0): Promise<OwnUnitView | undefined> =>
    (await view(id, seat)).units.own.find((one) => one.id === unitId);

  const state = async (id: string, seat = 0, slot = 0): Promise<string | undefined> => {
    const rows = await db.pool.query<{ state: string }>(
      "SELECT state FROM bearers WHERE game_id = $1 AND seat = $2 AND slot = $3",
      [id, seat, slot],
    );
    return rows.rows[0]?.state;
  };

  async function delivered(messageId: string): Promise<boolean> {
    const rows = await db.pool.query<{ delivered_at: string | null }>(
      "SELECT delivered_at FROM messages WHERE id = $1",
      [messageId],
    );
    return rows.rows[0]?.delivered_at !== null;
  }

  /** Guards the designer's number: 1 day. */
  it("brings them back after 24 hours by default", () => {
    assert.equal(DEFAULT_RULESET.respawn_hours, 24);
  });

  /** Guards the way out: the bearer dies as it enters, the message is never delivered, the owner is sent a lost bearer with its return time and nothing else, others nothing, and it is back after 24 hours. */
  it("destroy an outbound bearer that walks in, and bring it back", async () => {
    const id = await game();
    await raider(id, "a2");
    const messageId = await send(id);
    await pass(id, 2 * HOP - 1);
    assert.equal(await state(id), "outbound");
    await pass(id, 1);
    assert.deepEqual(await bearer(id), {
      slot: 0, state: "lost", messageId: null, travel: null, returnsAt: 2 * HOP + DAY,
    });
    for (const seat of [1, 2]) {
      assert.deepEqual((await view(id, seat)).units.others, []);
    }
    assert.deepEqual(await bearerLosses(id), [{ space: "a2", lostAt: 2 * HOP }]);
    assert.equal(await delivered(messageId), false);
    // The second bearer takes one; the other waits, as a lost bearer is not free (#496).
    await send(id);
    const waiting = await send(id);
    await pass(id, DAY - 1);
    assert.equal(await state(id), "lost");
    assert.equal((await db.pool.query("SELECT 1 FROM messages WHERE id = $1", [waiting])).rowCount, 0);
    await pass(id, 1);
    assert.equal((await db.pool.query("SELECT 1 FROM messages WHERE id = $1", [waiting])).rowCount, 1);
    assert.equal(await state(id), "outbound");
  });

  /** Guards the way home: the message was delivered and stays so, but the sender never learns of it. */
  it("destroy a returning bearer that walks in", async () => {
    const id = await game();
    const messageId = await send(id);
    await pass(id, 6 * HOP);
    await raider(id, "a2");
    await pass(id, 20 * HOP);
    assert.equal(await state(id), "lost");
    assert.equal(await delivered(messageId), true);
    assert.deepEqual((await view(id)).messages.map((message) => message.deliveredAt), [null]);
  });

  /** Guards an order: it never reaches its unit, and the unit's other order goes on unchanged. */
  it("lose the order a destroyed bearer carries and change no other", async () => {
    const id = await game();
    const scout = await unit(id, "scout", "b1");
    await qaOrder(world, id, scout, "B_hold");
    await raider(id, "a1");
    await order(id, scout, "c1");
    await pass(id, 20 * HOP);
    assert.equal(await state(id), "lost");
    assert.equal((await own(id, scout))?.space, "B_hold");
  });

  /** Guards a raider appearing where a bearer is: it is in the space it left, and dies there at once. */
  it("destroy a bearer in the space a raider appears on", async () => {
    const id = await game();
    await send(id);
    await pass(id, HOP + MIN);
    await raider(id, "a1");
    assert.equal(await state(id), "lost");
    assert.equal((await bearer(id))?.returnsAt, HOP + MIN + DAY);
  });

  /** Guards who raiders ignore: a Scout walks in and stands there. */
  it("leave Scouts alone", async () => {
    const id = await game();
    await raider(id, "a2");
    const scout = await unit(id, "scout", "a1");
    await setUnitDestination(world, { gameId: id, unitId: scout, destination: "a2" });
    await pass(id, UNIT_HOP);
    assert.equal((await own(id, scout))?.space, "a2");
  });

  /** Guards progress gained while waiting outside a fight: 4 minutes into a 10-minute step and 2 minutes waiting leave 4 after it; the bearer is shown stopped to its owner and others, and it goes on and arrives. */
  it("gain progress while waiting to walk into a fight, and go on from there", async () => {
    const id = await game();
    const messageId = await send(id);
    await pass(id, HOP + 4 * MIN);
    const { raiderId } = await fight(id, "a2");
    await pass(id, 2 * MIN);
    const now = HOP + 6 * MIN;
    assert.deepEqual((await bearer(id))?.travel, {
      from: "a1", to: "a2", destination: "B_hold", departedAt: now - 6 * MIN, arrivesAt: now + 4 * MIN, waiting: true,
    });
    const other = (await view(id, 1)).units.others;
    assert.deepEqual(other, [], "out of seat 1's vision");
    assert.equal((await view(id, 2)).units.others[0]?.travel.waiting, true, "seat 2's Soldier sees it");
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, 4 * MIN - 1);
    assert.equal((await bearer(id))?.travel?.from, "a1");
    assert.equal((await bearer(id))?.travel?.waiting, undefined);
    await pass(id, 1);
    assert.equal((await bearer(id))?.travel?.from, "a2");
    await pass(id, DAY);
    assert.equal(await delivered(messageId), true);
  });

  /** Guards the cap on a step begun during the fight: progress builds from nothing to 99% and no further, the bearer never enters, and 1% of the step is left once the fight ends. */
  it("stop gaining at 99% and never enter while the fight runs", async () => {
    const id = await game();
    const { raiderId } = await fight(id, "a1");
    await send(id);
    await pass(id, 3 * MIN);
    assert.deepEqual((await bearer(id))?.travel, {
      from: "A_hold", to: "a1", destination: "B_hold", departedAt: 0, arrivesAt: HOP, waiting: true,
    });
    await pass(id, DAY);
    const now = DAY + 3 * MIN;
    const done = (HOP * 99) / 100;
    assert.deepEqual((await bearer(id))?.travel, {
      from: "A_hold", to: "a1", destination: "B_hold", departedAt: now - done, arrivesAt: now - done + HOP, waiting: true,
    });
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, HOP - done - 1);
    assert.equal((await bearer(id))?.travel?.from, "A_hold");
    await pass(id, 1);
    assert.equal((await bearer(id))?.travel?.from, "a1");
  });

  /** Guards a step already past 99% when a fight stops it: it keeps what it had and gains no more. */
  it("keep progress past 99% as it was", async () => {
    const id = await game();
    await send(id);
    const done = HOP - 1000;
    await pass(id, done);
    await fight(id, "a1");
    await pass(id, HOUR);
    assert.equal((await bearer(id))?.travel?.departedAt, HOUR);
  });

  /** Guards a bearer caught mid-step by a battle in its own space: it gains nothing, and the whole rest of the step is left afterwards. */
  it("make no progress for a bearer a battle catches where it is", async () => {
    const id = await game();
    await send(id);
    await pass(id, HOP + 4 * MIN);
    const { raiderId } = await fight(id, "a1");
    await pass(id, 2 * MIN);
    const now = HOP + 6 * MIN;
    assert.deepEqual((await bearer(id))?.travel, {
      from: "a1", to: "a2", destination: "B_hold", departedAt: now - 4 * MIN, arrivesAt: now + 6 * MIN, waiting: true,
    });
    await pass(id, HOUR);
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, 6 * MIN - 1);
    assert.equal((await bearer(id))?.travel?.from, "a1");
    await pass(id, 1);
    assert.equal((await bearer(id))?.travel?.from, "a2");
  });

  /** Guards a step begun inside a battle, which only a hold allows: no progress from the start, and the whole step is left afterwards. */
  it("make no progress on a step a bearer begins inside a battle", async () => {
    const id = await game();
    await unit(id, "soldier", "A_hold", 2);
    const raiderId = await raiderOnHold(id, "A_hold");
    await qaSetIntel(world, id, 2, "A_hold", 100);
    await send(id);
    await pass(id, 3 * MIN);
    assert.deepEqual((await bearer(id))?.travel, {
      from: "A_hold", to: "a1", destination: "B_hold", departedAt: 3 * MIN, arrivesAt: 3 * MIN + HOP, waiting: true,
    });
    await pass(id, HOUR);
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, HOP - 1);
    assert.equal((await bearer(id))?.travel?.from, "A_hold");
    await pass(id, 1);
    assert.equal((await bearer(id))?.travel?.from, "a1");
  });

  /** Guards a held Soldier's progress: 2 minutes into a 5-minute step, 3 are left after the fight. */
  it("keep a held Soldier's progress", async () => {
    const id = await game();
    const soldier = await unit(id, "soldier", "a2");
    await raider(id, "a2");
    await setUnitDestination(world, { gameId: id, unitId: soldier, destination: "hub" });
    await pass(id, 2 * MIN);
    await qaSetIntel(world, id, 0, "a2", 100);
    assert.equal((await own(id, soldier))?.fighting, true);
    await pass(id, HOUR);
    const raiders = await db.pool.query<{ id: string }>("SELECT id FROM enemies WHERE game_id = $1", [id]);
    await qaRemoveUnit(world, id, raiders.rows[0]?.id ?? "");
    const travel = (await own(id, soldier))?.travel;
    const now = 2 * MIN + HOUR;
    assert.deepEqual([travel?.departedAt, travel?.arrivesAt], [now - 2 * MIN, now + 3 * MIN]);
  });

  /** Guards a new order during the fight: the step starts over, even to the same destination. */
  it("start a held Soldier's step over when it is ordered during the fight", async () => {
    const id = await game();
    const soldier = await unit(id, "soldier", "a2");
    const raiderId = await raider(id, "a2");
    await setUnitDestination(world, { gameId: id, unitId: soldier, destination: "hub" });
    await pass(id, 2 * MIN);
    await qaSetIntel(world, id, 0, "a2", 100);
    await qaOrder(world, id, soldier, "hub");
    await qaRemoveUnit(world, id, raiderId);
    assert.equal((await own(id, soldier))?.travel?.arrivesAt, 2 * MIN + UNIT_HOP);
  });

  /** Guards a hold a raider has won: those there die, no return time is sent, and they are back only once the raider is gone, however long after their day. */
  it("keep them away while a raider is on their hold", async () => {
    const id = await game(RAIDER_WINS);
    await unit(id, "soldier", "A_hold", 1);
    const raiderId = await raiderOnHold(id, "A_hold");
    await qaSetIntel(world, id, 1, "A_hold", 100);
    await pass(id, HOUR);
    for (const slot of [0, 1]) {
      assert.deepEqual(await bearer(id, 0, slot), {
        slot, state: "lost", messageId: null, travel: null, returnsAt: null,
      });
    }
    await pass(id, DAY + HOUR);
    assert.equal(await state(id), "lost");
    await qaRemoveUnit(world, id, raiderId);
    assert.equal(await state(id), "at_hold");
  });

  /** Guards the raider's own leaving as the event that lets them back. */
  it("bring them back when the raider leaves their hold", async () => {
    const id = await game();
    await raiderOnHold(id, "A_hold");
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    await pass(id, 72 * HOUR - 1);
    assert.equal(await state(id), "lost");
    await pass(id, 1);
    assert.equal(await state(id), "at_hold");
  });

  /** Guards a frozen seat: its bearer in a fight turns for home but stays until the fight is over. */
  it("do not let freezing pull a bearer out of a fight", async () => {
    const account = await createAccount(db.pool, "Alice", 10);
    const id = await game(NO_HITS, [account?.accountId ?? ""]);
    await send(id);
    await pass(id, HOP + MIN);
    const { raiderId } = await fight(id, "a1");
    await qaKickSeat(world, id, 0);
    await pass(id, HOUR);
    assert.equal(await state(id), "returning");
    const waiting = (await view(id)).units.bearers.find((one) => one.slot === 0);
    assert.deepEqual([waiting?.travel?.from, waiting?.travel?.waiting], ["a1", true]);
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, HOP);
    assert.equal(await state(id), "at_hold");
  });

  /** A destroyed bearer's entry in its owner's losses, without the random id. */
  const bearerLosses = async (id: string, seat = 0): Promise<{ space: string | null; lostAt: number }[]> =>
    (await view(id, seat)).losses.filter((loss) => loss.kind === "bearer").map(({ space, lostAt }) => ({ space, lostAt }));

  const message = async (id: string, seat = 0): Promise<[boolean | undefined, number | null] | undefined> =>
    (await view(id, seat)).messages.map((one): [boolean | undefined, number | null] => [one.bearerKilled, one.deliveredAt])[0];

  /** Guards the sender being told at once: its message says the bearer was killed, and the loss names the space it could see (#444). */
  it("tell the sender at once, with the place when it is in vision", async () => {
    const id = await game();
    await send(id);
    assert.deepEqual(await message(id), [undefined, null]);
    await pass(id, 2 * HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    assert.deepEqual(await message(id), [true, null]);
    assert.deepEqual(await bearerLosses(id), [{ space: "a2", lostAt: 2 * HOP }]);
    assert.equal((await view(id, 1)).messages.length, 0);
  });

  /** Guards the place being decided at the death only: unseen then, it stays unknown when the sender sees the space later (#444). */
  it("never give the place of a death out of vision, also once the space is seen", async () => {
    const id = await game();
    await send(id);
    await pass(id, 3 * HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    assert.deepEqual(await message(id), [true, null]);
    await unit(id, "scout", "hub");
    assert.deepEqual(await bearerLosses(id), [{ space: null, lostAt: 3 * HOP }]);
    const stored = await db.pool.query<{ space: string | null }>("SELECT space FROM losses WHERE game_id = $1", [id]);
    assert.deepEqual(stored.rows, [{ space: null }]);
  });

  /** Guards a later death: a unit lost after the instant takes back nothing the sender was told (#444). */
  it("keep the place when the unit that saw it is lost later", async () => {
    const id = await game();
    const scout = await unit(id, "scout", "b1");
    await send(id);
    await pass(id, 4 * HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    await pass(id, 1);
    await qaRemoveUnit(world, id, scout);
    assert.deepEqual((await bearerLosses(id)).map((loss) => loss.space), ["b2"]);
  });

  /** Guards the owner's units as vision for the place: one next to the space is enough (#444). */
  it("give the place when one of the owner's units sees it", async () => {
    const id = await game();
    await unit(id, "scout", "b2");
    await send(id);
    await pass(id, 3 * HOP);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    assert.deepEqual(await bearerLosses(id), [{ space: "hub", lostAt: 3 * HOP }]);
  });

  /** Guards a Soldier falling in the round that leaves the bearer unprotected: it gives no vision (#444). */
  it("give no vision for the place to a Soldier that falls as the bearer dies", async () => {
    const id = await game(RAIDER_WINS);
    await send(id);
    await pass(id, 4 * HOP);
    await fight(id, "b2", 0);
    assert.equal(await state(id), "outbound");
    await pass(id, HOUR);
    assert.deepEqual(await bearerLosses(id), [{ space: null, lostAt: 4 * HOP + HOUR }]);
  });

  /** Guards a Soldier lost in another space in the same millisecond: it gives no vision, whichever fight's round runs first (#444). */
  it("give no vision to a Soldier that falls elsewhere in the same instant", async () => {
    for (const bearerFirst of [true, false]) {
      const id = await game(RAIDER_WINS);
      await send(id);
      await pass(id, 4 * HOP);
      // At "b2" another seat's Soldier protects the bearer; the sender sees it only through its own at "b1".
      const fights = [(): Promise<unknown> => fight(id, "b2", 2), (): Promise<unknown> => fight(id, "b1", 0)];
      for (const start of bearerFirst ? fights : fights.toReversed()) {
        await start();
      }
      await pass(id, HOUR);
      assert.deepEqual(await bearerLosses(id), [{ space: null, lostAt: 4 * HOP + HOUR }], `bearer first: ${String(bearerFirst)}`);
    }
  });

  /** Guards a message dropped by a freeze: its turned-back bearer no longer carries it, so killing that bearer marks nothing (#444). */
  it("leave a message dropped by a freeze as dispatched when its bearer is killed", async () => {
    const account = await createAccount(db.pool, "Alice", 10);
    const id = await game(NO_HITS, [account?.accountId ?? ""]);
    await send(id);
    await pass(id, HOP);
    await qaKickSeat(world, id, 0);
    assert.equal(await state(id), "returning");
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    assert.deepEqual(await message(id), [undefined, null]);
    assert.equal((await bearerLosses(id)).length, 1);
  });

  /** Guards every lost bearer being listed, one carrying an order or waiting at the hold too, each with its own entry and no message marked (#444). */
  it("list each lost bearer, also with no message", async () => {
    const id = await game();
    const soldier = await unit(id, "soldier", "b1");
    await send(id);
    await order(id, soldier, "a1");
    await destroyBearer(world, { gameId: id, seat: 0, slot: 1 });
    await destroyBearer(world, { gameId: id, seat: 1, slot: 0 });
    assert.deepEqual(await message(id), [undefined, null]);
    assert.deepEqual(await bearerLosses(id), [{ space: "A_hold", lostAt: 0 }]);
    assert.deepEqual(await bearerLosses(id, 1), [{ space: "B_hold", lostAt: 0 }]);
    await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
    const own = (await view(id)).losses;
    assert.equal(new Set(own.map((loss) => loss.unitId)).size, 2);
  });

  /** Guards the homeward death of a delivered message: unseen it reads "killed" for the sender only, seen it stays delivered (#444). */
  it("say killed only while the sender has not learned of the delivery", async () => {
    for (const [hops, expected] of [[7, [true, null]], [10, [undefined, 6 * HOP]]] as const) {
      const id = await game();
      await send(id);
      await pass(id, hops * HOP);
      await destroyBearer(world, { gameId: id, seat: 0, slot: 0 });
      assert.deepEqual(await message(id), expected, `after ${String(hops)} hops`);
      assert.deepEqual(await message(id, 1), [undefined, 6 * HOP], "the recipient's is as delivered");
      assert.equal((await bearerLosses(id)).length, 1);
      // The message query on its own says the same as the view, so each filter layer is tested.
      await visibleMessages(world, id, 0);
      await visibleMessages(world, id, 1);
    }
  });

  /** Guards the QA delivery: jumping to a hold a raider holds destroys the bearer and delivers nothing, and reveal-all shows it lost. */
  it("destroy a bearer QA jumps into a raider", async () => {
    const id = await game();
    const messageId = await send(id);
    await raiderOnHold(id, "B_hold");
    await qaDeliverNow(world, id, 0, 0);
    assert.equal(await state(id), "lost");
    assert.equal(await delivered(messageId), false);
    const reveal = await loadRevealView(world, id);
    assert.equal(reveal.bearers.find((one) => one.seat === 0 && one.slot === 0)?.state, "lost");
  });
});

describe("raiders against Builders", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** A Builder of seat 0 at work on `space`, which its job damaged and queued at time 0. */
  async function working(id: string, space: string, hops: number): Promise<string> {
    await t.damage(id, space);
    const jobId = await t.add(id, space);
    await t.pass(id, hops * HOP_B);
    // Asked of the database: out of vision its owner is told only that it is away (#554).
    const stored = await t.db.pool.query("SELECT state FROM builders WHERE game_id = $1 AND seat = 0 AND slot = 0", [id]);
    assert.deepEqual(stored.rows, [{ state: "working" }]);
    return jobId;
  }

  async function arrivals(id: string): Promise<string[]> {
    const rows = await t.db.pool.query<{ outcome: { result: string } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'builder_arrive' ORDER BY due_at",
      [id],
    );
    return rows.rows.map((row) => row.outcome.result);
  }

  const builderLosses = async (id: string, seat = 0): Promise<{ space: string | null; lostAt: number }[]> =>
    (await t.view(id, seat)).losses.filter((loss) => loss.kind === "builder").map(({ space, lostAt }) => ({ space, lostAt }));

  /** Guards a Builder's loss: its owner learns when and where; the raider stays hidden; it is back at the hold after 24 hours and its job waits, paused. */
  it("destroy a Builder, tell its owner, and replace it", async () => {
    const id = await t.game();
    const jobId = await working(id, "a2", 2);
    await t.pass(id, MIN);
    const raiderId = await t.raider(id, "a2");
    const lostAt = 2 * HOP_B + MIN;
    const seen = await t.view(id);
    assert.deepEqual(await builderLosses(id), [{ space: "a2", lostAt }]);
    assert.equal(JSON.stringify(seen).includes(raiderId), false);
    assert.deepEqual((await t.view(id, 1)).losses, []);
    await t.pass(id, DAY - 1);
    assert.equal((await t.builder(id)).state, "lost");
    await t.pass(id, 1);
    assert.equal((await t.builder(id)).state, "at_hold");
    assert.deepEqual((await t.jobs(id)).map((job) => [job.id, job.paused]), [[jobId, true]]);
  });

  /** Guards the event log: a Builder destroyed as it enters a space is logged destroyed, at its destination or on the way past. */
  it("log a Builder destroyed on arrival as destroyed", async () => {
    for (const destination of ["a2", "b2"]) {
      const id = await t.game();
      await t.raider(id, "a2");
      await t.damage(id, destination);
      await t.add(id, destination);
      await t.pass(id, 2 * HOP_B);
      assert.deepEqual(await arrivals(id), ["onward", "destroyed"], destination);
      assert.equal((await t.builder(id)).state, "lost", destination);
    }
  });

  /** Guards who protects (MH-22): only a Soldier does, so a Scout beside a raider saves neither a Builder nor a bearer. */
  it("are not protected by a Scout", async () => {
    const id = await t.game();
    await spawnUnit(t.world, { gameId: id, seat: 2, kind: "scout", space: "a2" });
    await t.raider(id, "a2");
    await t.damage(id, "a2");
    await t.add(id, "a2");
    await sendMessage(t.world, {
      gameId: id, fromSeat: 0, toSeat: 1, body: "hello", accountId: NO_PLAYER, idempotencyKey: randomUUID(),
    });
    await t.pass(id, 4 * HOP_B);
    assert.equal((await t.builder(id)).state, "lost");
    assert.equal((await t.view(id)).units.bearers.filter((one) => one.state === "lost").length, 1);
  });

  /** Guards protection: any seat's Soldier, wounded or not and with no fight, saves those walking in, until it leaves; then they die. */
  it("spare them while any Soldier is there, and no longer", async () => {
    const id = await t.game();
    const soldier = await t.soldier(id, "a2");
    await t.db.pool.query("UPDATE units SET damage = 1 WHERE game_id = $1 AND id = $2", [id, soldier]);
    await t.raider(id, "a2");
    await working(id, "a2", 2);
    await setUnitDestination(t.world, { gameId: id, unitId: soldier, destination: "a1" });
    await t.pass(id, UNIT_HOP);
    assert.equal((await t.builder(id)).state, "lost");
  });

  /** Guards the other way a protector goes: removed. */
  it("destroy them when the last Soldier is removed", async () => {
    const id = await t.game();
    const soldier = await t.soldier(id, "a2");
    await t.raider(id, "a2");
    await working(id, "a2", 2);
    await qaRemoveUnit(t.world, id, soldier);
    assert.equal((await t.builder(id)).state, "lost");
  });

  /** Guards a Builder, which gains as a bearer does: a waiting one enters 1% of its step after the fight. */
  it("let a waiting Builder gain progress up to 99%", async () => {
    const id = await t.game();
    await t.damage(id, "a2");
    await t.add(id, "a2");
    await t.pass(id, HOP_B + MIN);
    const { raiderId } = await t.fight(id, "a2");
    await t.pass(id, 2 * MIN);
    const stopped = (await t.builder(id)).travel;
    assert.deepEqual([stopped?.departedAt, stopped?.waiting], [HOP_B, true], "3 of the 5 minutes");
    await t.pass(id, HOUR);
    await qaRemoveUnit(t.world, id, raiderId);
    await t.pass(id, HOP_B / 100 - 1);
    assert.equal((await t.builder(id)).space, "a1");
    await t.pass(id, 1);
    assert.deepEqual([(await t.builder(id)).space, (await t.builder(id)).state], ["a2", "working"]);
  });

  /** Guards the changes between the two situations: progress is gained while the fight is ahead, none while one also runs where the Builder is, and again once only the one ahead is left. */
  it("gain only while the fight is ahead and not where they are", async () => {
    const id = await t.game();
    await t.damage(id, "a2");
    await t.add(id, "a2");
    await t.pass(id, HOP_B + MIN);
    const ahead = await t.fight(id, "a2");
    const walked = async (): Promise<number> => {
      const travel = (await t.builder(id)).travel;
      assert.equal(travel?.waiting, true);
      return (await t.view(id)).serverTime - travel.departedAt;
    };
    await t.pass(id, MIN);
    assert.equal(await walked(), 2 * MIN);
    const around = await t.fight(id, "a1");
    await t.pass(id, HOUR);
    assert.equal(await walked(), 2 * MIN);
    await qaRemoveUnit(t.world, id, around.raiderId);
    await t.pass(id, MIN);
    assert.equal(await walked(), 3 * MIN);
    await qaRemoveUnit(t.world, id, ahead.raiderId);
    await t.pass(id, 2 * MIN - 1);
    assert.equal((await t.builder(id)).space, "a1");
    await t.pass(id, 1);
    assert.equal((await t.builder(id)).space, "a2");
  });

  /** Guards the end of a fight the raider wins: the one inside dies then, and the one that waited outside walks in and dies. */
  it("destroy those inside a fight the raider wins, and those that then walk in", async () => {
    const id = await t.game({ raider_hit_percent: 100, soldier_health: 1 }, { map: TWO_FIRST });
    await working(id, "a2", 2);
    await t.damage(id, "b2");
    await t.add(id, "b2");
    await t.pass(id, HOP_B + MIN);
    await t.fight(id, "a2");
    await t.pass(id, HOUR - 1);
    assert.equal((await t.builder(id, 0, 0)).state, "working");
    assert.equal((await t.builder(id, 0, 1)).travel?.waiting, true);
    await t.pass(id, 1);
    assert.equal((await t.builder(id, 0, 0)).state, "lost");
    assert.equal((await t.builder(id, 0, 1)).space, "a1");
    await t.pass(id, HOP_B);
    assert.equal((await t.builder(id, 0, 1)).state, "lost");
  });

  /** Guards a Builder inside a fight: its job removed it stays, gains nothing, and takes the whole step home once the raider is gone. */
  it("keep a Builder in a fight until it ends", async () => {
    const id = await t.game();
    const jobId = await working(id, "a2", 2);
    const { raiderId } = await t.fight(id, "a2");
    await removeJob(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, jobId });
    await t.pass(id, HOUR);
    const stopped = await t.builder(id);
    assert.deepEqual([stopped.space, stopped.travel?.waiting], ["a2", true]);
    assert.equal(stopped.travel?.departedAt, 2 * HOP_B + HOUR);
    await qaRemoveUnit(t.world, id, raiderId);
    await t.pass(id, HOP_B - 1);
    assert.equal((await t.builder(id)).space, "a2");
    await t.pass(id, 1);
    assert.equal((await t.builder(id)).space, "a1");
  });

  /** Guards a hold a raider has won: a Builder waiting there dies, is told with no return time, and is back only once the raider is gone. */
  it("keep a Builder away while a raider is on its hold", async () => {
    const id = await t.game({ raider_hit_percent: 100, soldier_health: 1 });
    await t.soldier(id, "A_hold", 1);
    const raiderId = await t.raider(id, "c1");
    await t.db.pool.query("UPDATE enemies SET space = 'A_hold' WHERE game_id = $1 AND id = $2", [id, raiderId]);
    await qaSetIntel(t.world, id, 1, "A_hold", 100);
    await t.pass(id, HOUR);
    assert.deepEqual(await builderLosses(id), [{ space: "A_hold", lostAt: HOUR }]);
    assert.deepEqual([(await t.builder(id)).state, (await t.builder(id)).returnsAt], ["lost", null]);
    await t.pass(id, DAY + HOUR);
    assert.equal((await t.builder(id)).state, "lost");
    await qaRemoveUnit(t.world, id, raiderId);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards that a Builder is no one's eyes (#530): a bearer killed beside its owner's Builder at work has no place. */
  it("give no place for a bearer's death beside a Builder", async () => {
    const id = await t.game();
    await working(id, "b1", 5);
    await sendMessage(t.world, {
      gameId: id, fromSeat: 0, toSeat: 1, body: "hello", accountId: NO_PLAYER, idempotencyKey: randomUUID(),
    });
    await t.pass(id, 4 * HOP);
    await destroyBearer(t.world, { gameId: id, seat: 0, slot: 0 });
    const lost = (await t.view(id)).losses.filter((loss) => loss.kind === "bearer");
    assert.deepEqual(lost.map((loss) => loss.space), [null]);
  });
});
