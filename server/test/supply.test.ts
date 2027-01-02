/**
 * The supply at the hold (#502, design MH-12): the starting stock, the caps, the gold of the hold's population, who is
 * sent a supply, and the QA command that sets one.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { runCli } from "../src/qa-cli.ts";
import type { CliIo } from "../src/qa-cli.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { GOODS } from "../src/world/goods.ts";
import { DEFAULT_RULESET, parseRuleset } from "../src/world/ruleset.ts";
import { buildView } from "../src/world/view.ts";
import type { SeatView, WorldSnapshot } from "../src/world/view.ts";
import { createTestDatabase, testConfig, townNamesOf } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";

const TOKEN = "qa-token-0123456789-abcdef";
const HOUR = 60 * 60 * 1000;
/** Small numbers, so a cap is reached in a few steps. */
const RULES = {
  hold_gold_interval_hours: 2,
  hold_gold_per_step: 7,
  supply_cap_gold: 30,
  supply_start_gold: 10,
  supply_start_wood: 4,
  supply_cap_wood: 50,
  supply_start_food: 0,
};

/** A supply as a plain good-to-amount table, the zeroes left out. */
function amounts(view: SeatView): Record<string, number> {
  return Object.fromEntries(view.supply.filter((entry) => entry.amount > 0).map((entry) => [entry.good, entry.amount]));
}

describe("the supply at the hold", () => {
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
      config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000 }),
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

  /** A sandbox game on the fixture map with three seats, the third one empty. */
  function game(options: Partial<CreateGameOptions> = {}): Promise<string> {
    return createGame(db.pool, wall, {
      map: FIXTURE_MAP, seed: 1, sandbox: true, accountIds, ruleset: RULES, holdGold: true, ...options,
    });
  }

  async function viewAs(id: string, seat: number): Promise<SeatView> {
    const response = await app.inject({
      method: "GET", url: `/qa/games/${id}/view/${String(seat)}`, headers: { "x-qa-token": TOKEN },
    });
    assert.equal(response.statusCode, 200);
    return response.json<SeatView>();
  }

  async function playerView(id: string, player: number, query = ""): Promise<SeatView> {
    const response = await app.inject({
      method: "GET", url: `/games/${id}/view${query}`, headers: { authorization: `Bearer ${tokens[player] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return response.json<SeatView>();
  }

  function qa(url: string, payload: object): Promise<LightMyRequestResponse> {
    return app.inject({ method: "POST", url, headers: { "x-qa-token": TOKEN }, payload });
  }

  function setSupply(id: string, seat: number, good: unknown, amount: unknown): Promise<LightMyRequestResponse> {
    return qa(`/qa/games/${id}/seats/${String(seat)}/supply`, { good, amount });
  }

  function advance(hours: number): void {
    wall.advance(hours * HOUR);
  }

  /** Guards Musts 1 to 3: a new game lists all ten goods with their caps, and every seat, the empty one too, starts with the configured stock. */
  it("starts every seat with the starting stock and lists every good with its cap", async () => {
    const id = await game();
    for (const seat of [0, 1, 2]) {
      const view = await viewAs(id, seat);
      assert.deepEqual(view.supply.map((entry) => entry.good), [...GOODS]);
      assert.deepEqual(amounts(view), { gold: 10, wood: 4 });
      assert.deepEqual(view.supply.find((entry) => entry.good === "gold")?.cap, 30);
      assert.deepEqual(view.supply.find((entry) => entry.good === "metal")?.cap, DEFAULT_RULESET.supply_cap_metal);
    }
  });

  /** Guards that the placeholder defaults hand every player some wood. */
  it("includes wood in the default starting stock", () => {
    assert.ok(DEFAULT_RULESET.supply_start_wood > 0);
  });

  /** Guards Must 4: gold arrives at each step and not before, for every seat, into no other good. */
  it("adds the population's gold at regular steps", async () => {
    const id = await game();
    wall.advance(2 * HOUR - 1);
    assert.deepEqual(amounts(await viewAs(id, 0)), { gold: 10, wood: 4 });
    wall.advance(1);
    for (const seat of [0, 1, 2]) {
      assert.deepEqual(amounts(await viewAs(id, seat)), { gold: 17, wood: 4 });
    }
    advance(2);
    assert.deepEqual(amounts(await viewAs(id, 0)), { gold: 24, wood: 4 });
  });

  /** Guards Must 2: gold over the cap is lost, also when many steps settle at once, and the steps go on after spending. */
  it("loses what comes over the cap", async () => {
    const id = await game();
    advance(100);
    assert.equal(amounts(await viewAs(id, 0))["gold"], 30);
    assert.equal((await setSupply(id, 0, "gold", 2)).statusCode, 200);
    advance(2);
    assert.equal(amounts(await viewAs(id, 0))["gold"], 9);
  });

  /** Guards the designer's decision on #502: a frozen seat's economy goes on like any other. */
  it("goes on adding gold to a frozen seat", async () => {
    const id = await game();
    assert.equal((await qa(`/qa/games/${id}/seats/1/kick`, {})).statusCode, 200);
    advance(2);
    assert.equal(amounts(await viewAs(id, 1))["gold"], 17);
  });

  /** Guards that a game on a generated map, as every real one is, gets its gold without being asked for. */
  it("queues the gold in a game on a generated map", async () => {
    const id = await createGame(db.pool, wall, { seed: 1 });
    const queued = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'hold_gold'", [id]);
    assert.deepEqual(queued.rows.map((row) => Number(row.due_at)), [DEFAULT_RULESET.hold_gold_interval_hours * HOUR]);
  });

  /** Guards Must 6 on the real routes: each player is sent their own supply and no change to another seat's shows in it, the trimmed reply included. */
  it("sends a player their own supply only", async () => {
    const id = await game();
    const before = await playerView(id, 0);
    assert.equal((await setSupply(id, 1, "metal", 77)).statusCode, 200);
    assert.equal((await setSupply(id, 2, "ore", 66)).statusCode, 200);
    const after = await playerView(id, 0);
    assert.deepEqual(after.supply, before.supply);
    assert.deepEqual((await playerView(id, 0, `?map=${after.map.version}`)).supply, before.supply);
    assert.deepEqual(amounts(await playerView(id, 1)), { gold: 10, wood: 4, metal: 77 }, "control: its owner sees it");
  });

  /** Guards the filter in `buildView` itself: rows of other seats handed to it are in no view, as amounts or entries. */
  it("drops another seat's rows even when the snapshot holds them", () => {
    const snapshot: WorldSnapshot = {
      serverTime: 5, clockSpeed: 1, clockPaused: false, revision: 1, refreshIntervalMs: null, config: DEFAULT_RULESET,
      map: FIXTURE_WORLD, bearers: [], units: [], builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], damaged: new Set(), damagedPlaces: [],
      roads: [], messages: [], sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null },
      supply: [{ seat: 1, good: "gold", amount: 55 }, { seat: 0, good: "wood", amount: 3 }], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null,
    };
    assert.deepEqual(amounts(buildView(snapshot, 0)), { wood: 3 });
    assert.equal(buildView(snapshot, 0).supply.length, GOODS.length);
    assert.deepEqual(amounts(buildView(snapshot, 2)), {});
  });

  /** Guards Must 7: the command sets exactly that seat's good, from 0 to the cap, and is logged as a QA action. */
  it("lets QA set a seat's amount from zero to the cap", async () => {
    const id = await game();
    for (const amount of [30, 0, 12]) {
      const response = await setSupply(id, 2, "gold", amount);
      assert.equal(response.statusCode, 200);
      assert.equal(response.json<{ amount: number }>().amount, amount);
      assert.equal((await viewAs(id, 2)).supply.find((entry) => entry.good === "gold")?.amount, amount);
    }
    assert.equal(amounts(await viewAs(id, 0))["gold"], 10);
    const logged = await db.pool.query("SELECT 1 FROM event_log WHERE game_id = $1 AND kind = 'qa_set_supply' AND actor = 'qa'", [id]);
    assert.equal(logged.rowCount, 3);
  });

  /** Guards the command's limits: above the cap, below zero, a fraction, a string, an unknown good or seat are refused, and nothing is stored or logged. */
  it("refuses a bad QA amount, good or seat and changes nothing", async () => {
    const id = await game();
    const state = async (): Promise<unknown> => [
      (await db.pool.query("SELECT * FROM stores WHERE game_id = $1 ORDER BY 1, 2, 3, 4", [id])).rows,
      (await db.pool.query("SELECT * FROM event_log WHERE game_id = $1 ORDER BY sequence", [id])).rows,
      (await db.pool.query("SELECT revision FROM games WHERE id = $1", [id])).rows,
    ];
    const before = await state();
    for (const [seat, good, amount] of [
      [0, "gold", 31], [0, "gold", -1], [0, "gold", 1.5], [0, "gold", "5"], [0, "gold", undefined],
      [0, "silver", 1], [0, undefined, 1],
    ] as const) {
      const response = await setSupply(id, seat, good, amount);
      assert.equal(response.statusCode, 400, `${String(good)} ${String(amount)}`);
    }
    const noSeat = await setSupply(id, 7, "gold", 1);
    assert.equal(noSeat.statusCode, 404);
    assert.deepEqual(await state(), before);
  });

  /** Guards that the database itself refuses a negative amount, whatever code writes it. */
  it("refuses a negative amount in the database", async () => {
    const id = await game();
    await assert.rejects(
      db.pool.query("UPDATE stores SET amount = -1 WHERE game_id = $1", [id]),
      /violates check constraint/,
    );
  });

  /** Guards the ruleset: a starting stock above its cap is refused, and so is a negative one. */
  it("refuses a starting stock above the cap", () => {
    assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, supply_start_wood: 101, supply_cap_wood: 100 }), /supply_start_wood/);
    assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, supply_start_ore: -1 }), /supply_start_ore/);
    assert.equal(parseRuleset({ ...DEFAULT_RULESET, supply_start_wood: 0, hold_gold_per_step: 0 }).supply_start_wood, 0);
  });

  /** Guards the command-line form: `supply` posts the good and the amount to the seat's route, and a wrong count of arguments is refused unsent. */
  it("sends the supply command from the QA tool", async () => {
    const calls: [string, string | undefined][] = [];
    const io: CliIo = {
      env: { QA_URL: "http://localhost:3000", QA_TOKEN: TOKEN },
      fetch: (url, init) => {
        calls.push([url, init.body]);
        return Promise.resolve({ status: 200, text: () => Promise.resolve("{}") });
      },
      out: () => {},
      err: () => {},
    };
    const id = randomUUID();
    assert.equal(await runCli(["supply", id, "1", "cut_stone", "9"], io), 0);
    assert.equal(await runCli(["supply", id, "1", "cut_stone"], io), 2);
    assert.deepEqual(calls, [[`http://localhost:3000/qa/games/${id}/seats/1/supply`, '{"good":"cut_stone","amount":9}']]);
  });
});
