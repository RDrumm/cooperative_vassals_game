/**
 * Regression tests written before fights (#416): what a player was not sent about a raider outside a fight, and what
 * the player and QA commands refused, stays that way. They pass before and after fights exist, so they check for the
 * fields that must or must never be sent, not for exact unit field lists.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const TOKEN = "qa-token-0123456789-abcdef";
const HOUR = 3_600_000;

describe("what fights must not change", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    app = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 10_000 }),
      pool: db.pool,
      wall,
    });
    accountIds = [];
    tokens = [];
    for (const name of ["Alice", "Bob"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      accountIds.push(registered.account_id);
      tokens.push(registered.token);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const qa = (url: string, payload: object = {}): Promise<LightMyRequestResponse> =>
    app.inject({ method: "POST", url, headers: { "x-qa-token": TOKEN }, payload });

  async function ok(url: string, payload: object = {}): Promise<LightMyRequestResponse> {
    const response = await qa(url, payload);
    assert.ok(response.statusCode < 300, response.body);
    return response;
  }

  async function pausedGame(): Promise<string> {
    const id = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, accountIds });
    await ok(`/qa/games/${id}/pause`);
    return id;
  }

  async function spawn(id: string, payload: object): Promise<string> {
    return (await ok(`/qa/games/${id}/units`, payload)).json<{ unitId: string }>().unitId;
  }

  async function view(id: string, seat: number): Promise<{ view: SeatView; body: string }> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${id}/view`,
      headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return { view: response.json<SeatView>(), body: response.body };
  }

  /** Guards the raider filter next to a Soldier: full intel is the seat's own, short of full shows nothing, and no seat is sent a raider out of its vision. */
  it("sends no raider without the seat's own full intel and vision", async () => {
    const id = await pausedGame();
    await spawn(id, { kind: "soldier", seat: 0, space: "a1" });
    await ok(`/qa/games/${id}/intel`, { seat: 0, space: "a1", percent: 99 });
    await ok(`/qa/games/${id}/intel`, { seat: 1, space: "a1", percent: 100 });
    await ok(`/qa/games/${id}/intel`, { seat: 0, space: "b1", percent: 100 });
    const near = await spawn(id, { kind: "enemy", space: "a1" });
    const far = await spawn(id, { kind: "enemy", space: "b1" });
    const nothingSeen = async (when: string): Promise<void> => {
      for (const seat of [0, 1]) {
        const seen = await view(id, seat);
        assert.deepEqual(seen.view.units.enemies, [], when);
        assert.equal(seen.body.includes(near), false, when);
        assert.equal(seen.body.includes(far), false, when);
      }
    };
    // At once, before anything wrongly started could be over again.
    await nothingSeen("as the raider is placed");
    await ok(`/qa/games/${id}/advance`, { durationMs: 3 * HOUR });
    await nothingSeen("three hours on");
  });

  /** Guards "without full intel nothing happens": a Soldier walking onto and past a hidden raider has the same path, arrival times and views as with no raider there. */
  it("walks past a hidden raider as if nothing were there", async () => {
    const games = [await pausedGame(), await pausedGame()];
    const soldiers: string[] = [];
    for (const id of games) {
      soldiers.push(await spawn(id, { kind: "soldier", seat: 0, space: "A_hold" }));
    }
    const hidden = await spawn(games[0] as string, { kind: "enemy", space: "a2" });
    for (const [index, id] of games.entries()) {
      await ok(`/qa/games/${id}/units/${soldiers[index] as string}/order`, { destination: "b1" });
    }
    for (let step = 0; step < 16; step += 1) {
      const seen: string[] = [];
      for (const [index, id] of games.entries()) {
        await ok(`/qa/games/${id}/advance`, { durationMs: 150_000 });
        const { view: own, body } = await view(id, 0);
        assert.equal(body.includes(hidden), false);
        const same = JSON.stringify({ ...own, revision: 0, serverTime: 0, inviteCode: null });
        seen.push(same.replaceAll(soldiers[index] as string, "soldier"));
      }
      assert.equal(seen[0], seen[1], `after ${String((step + 1) * 150)} seconds`);
    }
  });

  /** Guards the entries: a seen raider and another seat's unit never carry what is only stored, and keep the fields they had. */
  it("never sends a raider's times or a unit's order number", async () => {
    const id = await pausedGame();
    await spawn(id, { kind: "soldier", seat: 0, space: "a1" });
    const theirs = await spawn(id, { kind: "soldier", seat: 1, space: "a2" });
    await ok(`/qa/games/${id}/units/${theirs}/order`, { destination: "B_hold" });
    await spawn(id, { kind: "enemy", space: "c1" });
    const { view: seen, body } = await view(id, 0);
    for (const field of ["appearedAt", "appeared_at", "leavesAt", "leaves_at", "orderSeq", "order_seq"]) {
      assert.equal(body.includes(field), false, field);
    }
    const ally = seen.units.allies[0];
    assert.equal(ally?.id, theirs);
    assert.deepEqual([ally.seat, ally.kind, ally.space, ally.travel?.destination], [1, "soldier", "a2", "B_hold"]);
  });

  /** Guards the command refusals with a hidden raider on the unit: another seat's unit, an unknown unit and an unknown space are refused as before, and the owner's order is accepted. */
  it("refuses and accepts orders as before with a hidden raider there", async () => {
    const id = await pausedGame();
    const mine = await spawn(id, { kind: "soldier", seat: 0, space: "a2" });
    await spawn(id, { kind: "enemy", space: "a2" });
    const order = async (seat: number, unitId: string, destination: string): Promise<[number, string | undefined]> => {
      const response = await app.inject({
        method: "POST",
        url: `/games/${id}/orders`,
        headers: { authorization: `Bearer ${tokens[seat] as string}` },
        payload: { unitId, destination, idempotencyKey: crypto.randomUUID() },
      });
      return [response.statusCode, response.json<{ error?: { code: string } }>().error?.code];
    };
    assert.deepEqual(await order(1, mine, "b1"), [404, "game_not_found"]);
    assert.deepEqual(await order(0, crypto.randomUUID(), "b1"), [404, "game_not_found"]);
    assert.deepEqual(await order(0, mine, "nowhere"), [400, "unknown_space"]);
    assert.equal((await order(0, mine, "b1"))[1], undefined);
  });
});
