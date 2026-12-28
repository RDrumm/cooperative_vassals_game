/** Covers `GET /games` (only the caller's own seats, with the seat count and nothing about others) and `POST /games/:id/messages` (authentication, the identical 404 for unknown games and non-members, the sender seat taken from the account, idempotent replay, validation errors, and that an undelivered body is never visible to anyone else). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { MAP_CACHE_LIMIT, WorldMap, clearMapCache, loadMap } from "../src/world/game-map.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import type { SeatView } from "../src/world/view.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

const SECRET = "the-secret-body";
const HOP_MS = 600_000;

interface Reply<T> {
  status: number;
  body: T;
}

describe("game routes", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let gameId: string;
  const tokens: string[] = [];
  let eve = "";

  async function call<T>(method: "GET" | "POST", url: string, token: string | null, payload?: unknown): Promise<Reply<T>> {
    const response = await app.inject({
      method,
      url,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    return { status: response.statusCode, body: response.json<T>() };
  }

  const post = (token: string | null, id: string, payload: unknown): Promise<Reply<Record<string, unknown>>> =>
    call("POST", `/games/${id}/messages`, token, payload);
  const viewOf = (token: string): Promise<Reply<SeatView>> => call("GET", `/games/${gameId}/view`, token);
  const valid = (toSeat: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    toSeat, body: SECRET, idempotencyKey: randomUUID(), ...extra,
  });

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
    const stranger = await app.inject({ method: "POST", url: "/accounts", payload: { name: "Eve" } });
    eve = stranger.json<{ token: string }>().token;
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** Guards authentication on the list route: no token is a 401. */
  it("GET /games requires authentication", async () => {
    assert.equal((await call("GET", "/games", null)).status, 401);
  });

  /** Guards that the list holds only the caller's own seats, with the seat and the seat count and no other fields. */
  it("GET /games lists the caller's games with seat and seat count only", async () => {
    const second = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    const bob = await db.pool.query<{ account_id: string }>("SELECT account_id FROM seats WHERE game_id = $1 AND index = 1", [gameId]);
    await db.pool.query("UPDATE seats SET account_id = $2 WHERE game_id = $1 AND index = 2", [second, bob.rows[0]?.account_id]);
    const result = await call<{ games: Record<string, unknown>[] }>("GET", "/games", tokens[1] as string);
    assert.equal(result.status, 200);
    const sorted = [...result.body.games].sort((a, b) => (a["seat"] as number) - (b["seat"] as number));
    assert.deepEqual(sorted, [
      { gameId, seat: 1, seatCount: 3 },
      { gameId: second, seat: 2, seatCount: 3 },
    ]);
    assert.deepEqual((await call<{ games: unknown[] }>("GET", "/games", eve)).body, { games: [], removed: [] });
  });

  /**
   * Guards the removed list (#304): only the caller's own kicks, as game ids alone, so no other seat's account learns
   * who was removed from what.
   */
  it("GET /games lists the games the caller was removed from, and only the caller's", async () => {
    const bob = await db.pool.query<{ account_id: string }>("SELECT account_id FROM seats WHERE game_id = $1 AND index = 1", [gameId]);
    await db.pool.query("UPDATE seats SET account_id = NULL, frozen_reason = 'vote' WHERE game_id = $1 AND index = 1", [gameId]);
    await db.pool.query("INSERT INTO kicked_accounts (game_id, account_id, kicked_at) VALUES ($1, $2, 0)", [
      gameId, bob.rows[0]?.account_id,
    ]);
    const kicked = await call<Record<string, unknown>>("GET", "/games", tokens[1] as string);
    assert.deepEqual(kicked.body, { games: [], removed: [{ gameId }] });
    for (const token of [tokens[0] as string, tokens[2] as string, eve]) {
      assert.deepEqual((await call<{ removed: unknown[] }>("GET", "/games", token)).body.removed, []);
    }
  });

  /** Guards authentication on the send route. */
  it("POST /games/:id/messages requires authentication", async () => {
    assert.equal((await post(null, gameId, valid(1))).status, 401);
  });

  /** Guards the access check: unknown game, malformed id and non-member give byte-identical 404s. */
  it("answers a non-member exactly like an unknown game", async () => {
    const unheld = await post(eve, gameId, valid(1));
    const unknown = await post(tokens[0] as string, randomUUID(), valid(1));
    const malformed = await post(tokens[0] as string, "not-a-uuid", valid(1));
    assert.equal(unheld.status, 404);
    assert.deepEqual(unheld.body, { error: { code: "game_not_found", message: "That game does not exist." } });
    assert.deepEqual(unknown, unheld);
    assert.deepEqual(malformed, unheld);
    assert.equal((await viewOf(tokens[1] as string)).body.messages.length, 0);
  });

  /** Guards against spoofing: a `fromSeat` in the body is ignored and the sender is the account's own seat. */
  it("takes the sender seat from the account, never from the request", async () => {
    const sent = await post(tokens[0] as string, gameId, valid(1, { fromSeat: 2, seat: 2, sender_seat: 2 }));
    assert.equal(sent.status, 200);
    const rows = await db.pool.query<{ sender_seat: number; recipient_seat: number }>(
      "SELECT sender_seat, recipient_seat FROM messages WHERE game_id = $1", [gameId],
    );
    assert.deepEqual(rows.rows, [{ sender_seat: 0, recipient_seat: 1 }]);
  });

  /** Guards the response shape and the delay: the sender sees the message at once, the recipient only after delivery. */
  it("returns messageId and sentAt, and hides the body from others until delivery", async () => {
    const sent = await post(tokens[0] as string, gameId, valid(1));
    assert.equal(sent.status, 200);
    assert.match(sent.body["messageId"] as string, /^[0-9a-f-]{36}$/);
    assert.equal(typeof sent.body["sentAt"], "number");
    assert.equal((await viewOf(tokens[0] as string)).body.messages.length, 1);
    assert.equal((await viewOf(tokens[1] as string)).body.messages.length, 0);
    assert.equal((await viewOf(tokens[2] as string)).body.messages.length, 0);
    wall.advance(6 * HOP_MS);
    assert.equal((await viewOf(tokens[1] as string)).body.messages.length, 1);
    assert.equal((await viewOf(tokens[2] as string)).body.messages.length, 0);
  });

  /** Guards F2: repeating an idempotency key returns the first result and launches no second bearer. */
  it("replays an idempotency key without sending twice", async () => {
    const payload = valid(1);
    const first = await post(tokens[0] as string, gameId, payload);
    const second = await post(tokens[0] as string, gameId, payload);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);
    const count = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM messages WHERE game_id = $1", [gameId]);
    assert.equal(count.rows[0]?.n, "1");
  });

  /** Guards validation: missing or mistyped fields, a bad key, empty text, self, an unknown seat and an unusable body. */
  it("rejects invalid input with a stable error", async () => {
    const token = tokens[0] as string;
    const cases: [unknown, number, string][] = [
      [undefined, 400, "bad_request"],
      [{ toSeat: "1", body: "x", idempotencyKey: randomUUID() }, 400, "bad_request"],
      [{ toSeat: 1, body: 5, idempotencyKey: randomUUID() }, 400, "bad_request"],
      [{ toSeat: 1, body: "x" }, 400, "bad_request"],
      [valid(1, { idempotencyKey: "nope" }), 400, "bad_request"],
      [valid(1, { body: "   " }), 400, "message_empty"],
      [valid(1, { body: "a\u0000b" }), 400, "bad_request"],
      [valid(0), 400, "message_to_self"],
      [valid(9), 404, "seat_not_found"],
      [valid(1, { body: "x".repeat(5000) }), 400, "message_too_long"],
    ];
    for (const [payload, status, code] of cases) {
      const result = await post(token, gameId, payload);
      assert.equal(result.status, status, code);
      assert.equal((result.body["error"] as { code: string }).code, code);
    }
    const count = await db.pool.query<{ n: string }>("SELECT count(*) AS n FROM messages WHERE game_id = $1", [gameId]);
    assert.equal(count.rows[0]?.n, "0");
  });

  /** Guards #341: every view names the map version, and a client that sends it back gets no spaces, terrain or deposits (#395). */
  it("leaves spaces, terrain and deposits out of a view when the client holds the map version", async () => {
    await db.pool.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, $2, 'road', 0)", [
      gameId,
      FIXTURE_MAP.spaces[1],
    ]);
    const full = await viewOf(tokens[0] as string);
    assert.equal(full.status, 200);
    assert.match(full.body.map.version, /^[0-9a-f]{16}$/);
    assert.deepEqual(full.body.map.spaces, FIXTURE_MAP.spaces);
    const kept = await call<Record<string, Record<string, unknown>>>(
      "GET", `/games/${gameId}/view?map=${full.body.map.version}`, tokens[0] as string,
    );
    assert.equal(kept.status, 200);
    const map = kept.body["map"] as Record<string, unknown>;
    assert.deepEqual(full.body.map.deposits, {});
    assert.ok(!("spaces" in map) && !("terrain" in map) && !("deposits" in map));
    // Everything that can change stays in.
    assert.deepEqual(map["edges"], full.body.map.edges);
    assert.deepEqual(map["places"], full.body.map.places);
    assert.equal(full.body.map.damaged.length, 1);
    assert.deepEqual(map["damaged"], full.body.map.damaged);
    assert.deepEqual(Object.keys(map).sort(), ["damaged", "edges", "places", "version"]);
    assert.deepEqual(kept.body["units"], full.body.units);
  });

  /** Guards #341: a version the game does not have gets the whole view, and a malformed one a stable 400. */
  it("sends the whole view for a different map version and rejects a malformed one", async () => {
    const other = await call<SeatView>("GET", `/games/${gameId}/view?map=00`, tokens[0] as string);
    assert.equal(other.status, 200);
    assert.deepEqual(other.body.map.spaces, FIXTURE_MAP.spaces);
    const bad = await call<{ error: { code: string } }>("GET", `/games/${gameId}/view?map=nope!`, tokens[0] as string);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, "bad_request");
    // A non-member still learns nothing from a malformed query.
    assert.equal((await call("GET", `/games/${gameId}/view?map=nope!`, eve)).status, 404);
  });

  /** Guards #341: the map version follows the spaces and terrain, so two games with one map share a tag. */
  it("gives games with the same map the same version", async () => {
    const second = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
    assert.equal((await loadMap(db.pool, second)).version, (await loadMap(db.pool, gameId)).version);
  });

  /**
   * Guards that the deposits are part of the map version (#395): a map that differs only in them gets another tag, and a
   * game stored before there were deposits is read as having none.
   */
  it("changes the map version with the deposits", async () => {
    const space = FIXTURE_MAP.spaces[1] as string;
    const stored = { ...FIXTURE_MAP, deposits: { [space]: "stone" as const } };
    const second = await createGame(db.pool, wall, { map: stored, seed: 2 });
    const changed = await loadMap(db.pool, second);
    assert.deepEqual(changed.deposits, { [space]: "stone" });
    assert.notEqual(changed.version, (await loadMap(db.pool, gameId)).version);
    const { deposits, ...older } = FIXTURE_MAP;
    assert.deepEqual(new WorldMap(older as StoredMap).deposits, deposits);
  });

  /** Guards #341: a game's map is read from the database once, then served from the cache. */
  it("reads a game's map from the database once", async () => {
    clearMapCache();
    const before = (await loadMap(db.pool, gameId)).version;
    // Were the cache absent, the missing row would make this throw.
    await db.pool.query("ALTER TABLE game_maps DISABLE TRIGGER ALL");
    await db.pool.query("DELETE FROM game_maps WHERE game_id = $1", [gameId]);
    assert.equal((await loadMap(db.pool, gameId)).version, before);
    clearMapCache();
    await assert.rejects(loadMap(db.pool, gameId), /has no map/);
  });

  /** Guards #341: the cache holds at most MAP_CACHE_LIMIT maps and drops the least recently used one first. */
  it("keeps at most the limit of maps and evicts the least recently used", async () => {
    clearMapCache();
    const reads: string[] = [];
    const rows = await db.pool.query<{ map: unknown }>("SELECT map FROM game_maps WHERE game_id = $1", [gameId]);
    const stored = (rows.rows[0] as { map: unknown }).map;
    const fake = {
      query: (_sql: string, values: string[]) => {
        reads.push(values[0] as string);
        return Promise.resolve({ rows: [{ map: stored }] });
      },
    } as unknown as pg.Pool;
    const ids = Array.from({ length: MAP_CACHE_LIMIT }, (_, index) => `game-${String(index)}`);
    for (const id of ids) {
      await loadMap(fake, id);
    }
    assert.equal(reads.length, MAP_CACHE_LIMIT);
    // Touch the oldest, so the second oldest is now the least recently used; then overflow by one.
    await loadMap(fake, ids[0] as string);
    await loadMap(fake, "one-more");
    assert.equal(reads.length, MAP_CACHE_LIMIT + 1, "touching a cached map reads nothing");
    await loadMap(fake, ids[0] as string);
    assert.equal(reads.length, MAP_CACHE_LIMIT + 1, "the touched map stayed");
    await loadMap(fake, ids[1] as string);
    assert.equal(reads.length, MAP_CACHE_LIMIT + 2, "the least recently used map was evicted");
    assert.equal(reads.at(-1), ids[1]);
    clearMapCache();
  });
});
