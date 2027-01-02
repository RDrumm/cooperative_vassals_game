/**
 * Covers a place on a letter (#577, design MH-02): the optional `place` of `POST /games/:id/messages` and of the view's
 * messages. Only a space of the game's map is accepted, only its id is stored and sent, the recipient gets it only with
 * the delivered letter, and letters without one, rows from before migration 0040 included, work as before.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { queryVisibleMessages } from "../src/world/bearers.ts";
import type { MessageView } from "../src/world/bearers.ts";
import type { SeatView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const HOP_MS = 600_000;
/** Far more than the four hops from seat 0's hold to seat 1's, out and home. */
const DELIVERED_MS = 20 * HOP_MS;
/** Seat 2's hold: not in the sight of seat 0 or seat 1. */
const PLACE = "C_hold";

describe("a place on a letter", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let gameId: string;
  const tokens: string[] = [];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
    tokens.length = 0;
    for (const [index, name] of ["Alice", "Bob", "Cy"].entries()) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId, index, registered.account_id,
      ]);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** Seat 0 sends seat 1 a letter with whatever `extra` adds to the request. */
  async function send(extra: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await app.inject({
      method: "POST",
      url: `/games/${gameId}/messages`,
      headers: { authorization: `Bearer ${tokens[0] as string}` },
      payload: { toSeat: 1, body: "look there", idempotencyKey: randomUUID(), ...extra },
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  }

  async function view(seat: number): Promise<SeatView> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${gameId}/view`,
      headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return response.json<SeatView>();
  }

  const letters = async (seat: number): Promise<readonly MessageView[]> => (await view(seat)).messages;

  /**
   * Guards Must 4: the recipient has neither the letter nor its place while the bearer is on the way, has both once it
   * arrives, and a third seat never gets either. The sender has its own place from the start.
   */
  it("gives the recipient the place only with the delivered letter", async () => {
    const sent = await send({ place: PLACE });
    assert.equal(sent.status, 200);
    assert.deepEqual(Object.keys(sent.body).sort(), ["messageId", "sentAt"]);
    assert.equal((await letters(0))[0]?.place, PLACE);
    wall.advance(HOP_MS);
    assert.deepEqual(await letters(1), []);
    wall.advance(DELIVERED_MS);
    const received = await letters(1);
    assert.equal(received.length, 1);
    assert.equal(received[0]?.place, PLACE);
    assert.deepEqual(await letters(2), []);
  });

  /**
   * Guards Must 3: the place adds its id to the message and changes nothing else in either view, so nothing about a
   * space out of the reader's sight, or of what the sender sees there, comes with it.
   */
  it("adds only the space id to the views", async () => {
    await send({ place: PLACE });
    wall.advance(DELIVERED_MS);
    for (const seat of [0, 1]) {
      const carrying = await view(seat);
      assert.equal(carrying.vision.includes(PLACE), false, "control: the place is out of sight");
      await db.pool.query("UPDATE messages SET place = NULL");
      const bare = await view(seat);
      const unplaced = (letter: MessageView): MessageView => {
        const copy = { ...letter };
        delete copy.place;
        return copy;
      };
      const stripped = { ...carrying, messages: carrying.messages.map(unplaced) };
      assert.deepEqual(stripped, bare);
      await db.pool.query("UPDATE messages SET place = $1", [PLACE]);
    }
  });

  /** Guards Must 6: a letter with no `place`, or `place: null`, is sent and read with no `place` key at all. */
  it("sends a letter without a place as before", async () => {
    assert.equal((await send()).status, 200);
    assert.equal((await send({ place: null })).status, 200);
    wall.advance(DELIVERED_MS);
    for (const seat of [0, 1]) {
      const list = await letters(seat);
      assert.equal(list.length, 2);
      assert.equal(list.some((letter) => "place" in letter), false);
    }
  });

  /**
   * Guards Must 5: text that is not a space of this game's map is 400 `unknown_space` and another type 400
   * `bad_request`; nothing is stored and no bearer leaves.
   */
  it("rejects anything that is not a space of the map", async () => {
    const unknown = { error: { code: "unknown_space", message: "That space is not on the map." } };
    for (const place of ["", "nowhere", "0,0", "c1 ", "C_HOLD", "c1\u0000", "__proto__", "toString"]) {
      assert.deepEqual(await send({ place }), { status: 400, body: unknown }, JSON.stringify(place));
    }
    const wrong = { error: { code: "bad_request", message: "place, if given, must be text." } };
    for (const place of [0, 1.5, true, false, ["c1"], [], { space: "c1" }, {}]) {
      assert.deepEqual(await send({ place }), { status: 400, body: wrong }, JSON.stringify(place));
    }
    assert.equal((await db.pool.query("SELECT 1 FROM messages")).rowCount, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM bearers WHERE state <> 'at_hold'")).rowCount, 0);
  });

  /**
   * Guards idempotency: a repeated key answers the first letter, whose place stays, whether the repeat names another
   * place, none or one that is not on the map; a letter first sent without one does not gain one.
   */
  it("keeps the first letter's place on a repeated key", async () => {
    for (const first of [{ place: PLACE }, {}]) {
      const idempotencyKey = randomUUID();
      const sent = await send({ ...first, idempotencyKey });
      for (const again of [{ place: "c1" }, {}, { place: "nowhere" }]) {
        assert.deepEqual(await send({ ...again, idempotencyKey }), sent);
      }
    }
    const stored = await db.pool.query<{ place: string | null }>("SELECT place FROM messages ORDER BY place");
    assert.deepEqual(stored.rows, [{ place: PLACE }, { place: null }]);
  });

  /** Guards Must 6 for rows that already exist: a letter written before migration 0040 reads as before. */
  it("reads a letter stored before places existed", async () => {
    const old = await createTestDatabase();
    const earlier = await mkdtemp(join(tmpdir(), "mig-"));
    try {
      for (const name of await readdir(MIGRATIONS_DIR)) {
        if (name < "0040") {
          await copyFile(join(MIGRATIONS_DIR, name), join(earlier, name));
        }
      }
      // `createGame` names the towns, so that table is there too.
      await copyFile(join(MIGRATIONS_DIR, "0044_town_names.sql"), join(earlier, "0044_town_names.sql"));
      await runMigrations(old.pool, earlier);
      const oldGame = await createGame(old.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      await old.pool.query(
        `INSERT INTO messages (game_id, sender_seat, recipient_seat, body, sent_at, delivered_at, idempotency_key)
         VALUES ($1, 0, 1, 'from before', 0, 1, $2)`,
        [oldGame, randomUUID()],
      );
      assert.ok((await runMigrations(old.pool, MIGRATIONS_DIR)).includes("0040_message_place.sql"));
      const [letter] = await queryVisibleMessages(old.pool, oldGame, 1);
      assert.ok(letter !== undefined);
      assert.equal(letter.body, "from before");
      assert.equal("place" in letter, false);
    } finally {
      await old.close();
      await rm(earlier, { recursive: true, force: true });
    }
  });
});
