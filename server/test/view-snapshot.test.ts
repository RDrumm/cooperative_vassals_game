/** Covers the snapshot behind the per-seat view: `loadView` reads the game, bearers, units, road conditions and messages in one repeatable-read transaction, so a settle that commits in the middle of the read is seen entirely or not at all, never as a mix. The settle is run at a chosen point between the view's own queries, through a wrapper around the pool. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type pg from "pg";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, loadGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setRoadCondition, setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** A bearer hop on flat ground (`FLAT_GROUND`): 10 minutes. */
const HOP_MS = 600_000;

/** The view's own queries, by a fragment of their SQL that no settle query contains. */
const VIEW_READS = {
  game: /FROM games WHERE id = \$1$/,
  bearers: /^SELECT seat, slot, state, message_id/,
  units: /^SELECT seat, id, kind, space, destination/,
  // A settle reads this table too; only queries inside the view's transaction are counted.
  roads: /FROM road_conditions/,
  messages: /^SELECT id, sender_seat, recipient_seat, body/,
};
type ViewRead = keyof typeof VIEW_READS;

describe("loadView snapshot", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset: FLAT_GROUND });
    // Seat 0's bearer is one hop from seat 1's hold: the next settle delivers the message and turns it round.
    await sendMessage(world, { gameId, fromSeat: 0, toSeat: 1, body: "news", accountId: NO_PLAYER, idempotencyKey: randomUUID() });
    wall.advance(5 * HOP_MS);
    await settle(world, gameId);
  });
  afterEach(async () => {
    await db.close();
  });

  /**
   * A world whose pool runs `interrupt` once, just before the view's transaction sends the given query. Only queries
   * made after `BEGIN ISOLATION ...` count, so the settle `loadView` does first is left alone.
   */
  function interrupted(before: ViewRead, interrupt: () => Promise<void>): { deps: WorldDeps; fired: () => boolean } {
    let fired = false;
    const pool = {
      query: db.pool.query.bind(db.pool),
      connect: async (): Promise<pg.PoolClient> => {
        const client = await db.pool.connect();
        let inView = false;
        return {
          query: async (text: string, values?: unknown[]): Promise<pg.QueryResult> => {
            const sql = text.trim();
            inView ||= sql.startsWith("BEGIN ISOLATION");
            if (inView && !fired && VIEW_READS[before].test(sql)) {
              fired = true;
              await interrupt();
            }
            return client.query(text, values);
          },
          release: (discard?: boolean): void => {
            client.release(discard);
          },
        } as unknown as pg.PoolClient;
      },
    } as unknown as pg.Pool;
    return { deps: { ...world, pool }, fired: () => fired };
  }

  /** Everything but the clock reading, which legitimately differs between two reads. */
  function data(view: SeatView | null): Omit<SeatView, "serverTime"> {
    assert.ok(view !== null);
    const rest: Partial<SeatView> = { ...view };
    delete rest.serverTime;
    return rest as Omit<SeatView, "serverTime">;
  }

  /** Reads the view while a settle delivers the message and commits just before the `before` query. */
  async function readDuringDelivery(
    before: ViewRead,
    seat: number,
  ): Promise<{ old: SeatView; seen: SeatView; fresh: SeatView }> {
    const old = await loadView(world, gameId, seat, NO_PLAYER);
    assert.ok(old !== null);
    const { deps, fired } = interrupted(before, async () => {
      wall.advance(HOP_MS);
      const settled = await settle(world, gameId);
      assert.equal(settled.processed, 1, "control: the settle committed during the read");
      assert.equal((await loadGame(db.pool, gameId))?.revision, old.revision + 1);
    });
    const seen = await loadView(deps, gameId, seat, NO_PLAYER);
    assert.ok(fired(), "the settle ran in the middle of the view's read");
    const fresh = await loadView(world, gameId, seat, NO_PLAYER);
    assert.ok(seen !== null && fresh !== null);
    return { old, seen, fresh };
  }

  /** Guards the snapshot for the sender: a settle committing after the revision was read does not move the bearer (or the delivery time) into that same view; the whole view is the one from before, and the next view is the one from after. A soldier near the recipient's hold lets the sender see the delivery. */
  it("shows the sender the state before a settle that commits between the game and bearer reads", async () => {
    await spawnUnit(world, { gameId, seat: 0, kind: "soldier", space: "b1" });
    const { old, seen, fresh } = await readDuringDelivery("bearers", 0);
    assert.deepEqual(data(seen), data(old));
    assert.equal(fresh.revision, old.revision + 1);
    assert.notDeepEqual(fresh.messages, old.messages, "control: the settle changed what the sender sees");
  });

  /** Guards the snapshot for the messages: a settle committing between the bearer and message reads does not put the delivered message into a view that carries the old revision and bearers. */
  it("keeps a message delivered mid-read out of the recipient's view of the old revision", async () => {
    const { old, seen, fresh } = await readDuringDelivery("messages", 1);
    assert.deepEqual(old.messages, [], "control: not delivered yet");
    assert.deepEqual(data(seen), data(old));
    assert.equal(fresh.revision, old.revision + 1);
    assert.deepEqual(fresh.messages.map((m) => m.body), ["news"]);
  });

  /** Guards the snapshot for units: an arrival that commits between the bearer and unit reads does not move the unit in a view that carries the old revision. */
  it("keeps a unit arrival that commits mid-read out of the old revision", async () => {
    const unitId = await spawnUnit(world, { gameId, seat: 0, kind: "scout", space: "c1" });
    await setUnitDestination(world, { gameId, unitId, destination: "C_hold" });
    const old = await loadView(world, gameId, 0, NO_PLAYER);
    assert.ok(old !== null);
    const { deps, fired } = interrupted("units", async () => {
      wall.advance(HOP_MS);
      await settle(world, gameId);
    });
    const seen = await loadView(deps, gameId, 0, NO_PLAYER);
    assert.ok(fired(), "the settle ran in the middle of the view's read");
    assert.deepEqual(data(seen), data(old));
    assert.equal((await loadView(world, gameId, 0, NO_PLAYER))?.units.own[0]?.space, "C_hold", "control: the unit arrived");
  });

  /** Guards the snapshot for roads: a condition change that commits just before the road read is not mixed into a view that carries the old revision. */
  it("keeps a road change that commits mid-read out of the old revision", async () => {
    const old = await loadView(world, gameId, 0, NO_PLAYER);
    assert.ok(old !== null);
    const { deps, fired } = interrupted("roads", async () => {
      await setRoadCondition(world, { gameId, between: ["a1", "a2"], condition: 10 });
    });
    const seen = await loadView(deps, gameId, 0, NO_PLAYER);
    assert.ok(fired(), "the change ran in the middle of the view's read");
    assert.deepEqual(data(seen), data(old));
    assert.notDeepEqual((await loadView(world, gameId, 0, NO_PLAYER))?.map.edges, old.map.edges, "control: the road changed");
  });

  /** Guards the other side of "before or after": a settle that commits before the view's first read is seen completely, with the new revision, bearers and message together. */
  it("shows the whole state after a settle that commits before the first read", async () => {
    const { old, seen, fresh } = await readDuringDelivery("game", 1);
    assert.deepEqual(data(seen), data(fresh));
    assert.equal(seen.revision, old.revision + 1);
    assert.deepEqual(seen.messages.map((m) => m.body), ["news"]);
  });
});
