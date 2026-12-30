/**
 * Covers Wagons (#503, design MH-22): how they travel and deliver, when a raider destroys them, what protects and what
 * stops them, what each seat is sent, and the QA command that sends one. The map is a road
 * `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `hub`-`c1` and no road on to `C_hold`; seat 0 has the towns `a2` and
 * `b2` and an unclaimed outer town `c1`, seat 1 the town `b1`. A Wagon's hop takes 10 minutes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { runCli } from "../src/qa-cli.ts";
import type { CliIo } from "../src/qa-cli.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaKickSeat, qaRemoveUnit, qaSendWagon, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { OwnWagonView, SeatView } from "../src/world/view.ts";
import type { GoodAmount } from "../src/world/goods.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const HOP = 10 * MIN;
const TOKEN = "qa-token-0123456789-abcdef";

const townsOf = [
  { towns: ["a2", "b2"], outerTowns: ["c1"] },
  { towns: ["b1"], outerTowns: [] },
  { towns: [], outerTowns: [] },
];
const MAP: StoredMap = {
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, ...townsOf[domain.seat] })),
};

const RULES: Partial<Ruleset> = {
  ...FLAT_GROUND,
  wagon_seconds_per_hop: 600,
  // No raids and no hits, so a raider stays where a test puts it and a fight runs until a test ends it.
  raid_interval_hours: 96,
  soldier_hit_percent: 0,
  raider_hit_percent: 0,
};

const FOOD: GoodAmount[] = [{ good: "food", amount: 7 }];

describe("Wagons", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, map: StoredMap = MAP, accountIds: string[] = []): Promise<string> =>
    createGame(db.pool, wall, {
      map, seed: 1, sandbox: true, randomRaiders: false, rulesKey: Buffer.alloc(32, 7), accountIds,
      ruleset: { ...RULES, ...ruleset },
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

  const send = async (id: string, from: string, to: string, cargo: GoodAmount[] = FOOD, seat = 0): Promise<string> =>
    (await qaSendWagon(world, id, { seat, from, to, cargo })).wagonId;

  const wagon = async (id: string, wagonId: string, seat = 0): Promise<OwnWagonView | undefined> =>
    (await view(id, seat)).wagons.own.find((one) => one.id === wagonId);

  const raider = async (id: string, space: string): Promise<string> =>
    (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;

  /** No raider appears on a hold, but one can come to it, so it is put there after appearing elsewhere. */
  async function raiderOnHold(id: string, hold: string): Promise<void> {
    const raiderId = await raider(id, "c1");
    await db.pool.query("UPDATE enemies SET space = $3 WHERE game_id = $1 AND id = $2", [id, raiderId, hold]);
  }

  const soldier = (id: string, space: string, seat = 2): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "soldier", space });

  /** A raider and a Soldier of `seat` with full intel: the fight has started when this returns. */
  async function fight(id: string, space: string, seat = 2): Promise<{ soldierId: string; raiderId: string }> {
    const soldierId = await soldier(id, space, seat);
    const raiderId = await raider(id, space);
    await qaSetIntel(world, id, seat, space, 100);
    return { soldierId, raiderId };
  }

  const held = (seen: SeatView, good: string): number | undefined =>
    seen.supply.find((one) => one.good === good)?.amount;

  async function stored(id: string, kind: string): Promise<[string, string, number][]> {
    const rows = await db.pool.query<{ place_id: string; good: string; amount: number }>(
      "SELECT place_id, good, amount FROM stores WHERE game_id = $1 AND place_kind = $2 ORDER BY place_id, good",
      [id, kind],
    );
    return rows.rows.map((row) => [row.place_id, row.good, row.amount]);
  }

  async function count(table: "wagons" | "stores", id: string): Promise<number> {
    const where = table === "stores" ? " AND place_kind = 'wagon'" : "";
    const rows = await db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE game_id = $1${where}`,
      [id],
    );
    return rows.rows[0]?.n ?? -1;
  }

  /** Guards that the Wagons' speed is a ruleset number of its own. */
  it("has its own placeholder speed in the ruleset", async () => {
    assert.ok(DEFAULT_RULESET.wagon_seconds_per_hop > 0);
    const id = await game({ wagon_seconds_per_hop: 60 });
    const wagonId = await send(id, "A_hold", "a2");
    assert.equal((await wagon(id, wagonId))?.arrivesAt, 2 * MIN);
  });

  /** Guards Musts 1 and 2: it goes by itself hop by hop, says when it arrives, and its cargo joins the supply with what is over a cap lost. */
  it("travels by itself to the hold and adds its cargo to the supply up to the caps", async () => {
    const id = await game({ supply_cap_wood: 50, supply_start_wood: 20, supply_start_food: 5 });
    const wagonId = await send(id, "b2", "A_hold", [{ good: "wood", amount: 500 }, { good: "food", amount: 7 }]);
    assert.deepEqual(await wagon(id, wagonId), {
      id: wagonId,
      travel: { from: "b2", to: "hub", departedAt: 0, arrivesAt: HOP, destination: "A_hold" },
      cargo: [{ good: "food", amount: 7 }, { good: "wood", amount: 500 }],
      arrivesAt: 4 * HOP,
    });
    await pass(id, HOP);
    assert.equal((await wagon(id, wagonId))?.travel.from, "hub");
    assert.equal((await wagon(id, wagonId))?.arrivesAt, 4 * HOP);
    await pass(id, 3 * HOP - 1);
    assert.equal(held(await view(id), "wood"), 20);
    await pass(id, 1);
    const after = await view(id);
    assert.deepEqual([held(after, "wood"), held(after, "food")], [50, 12]);
    assert.deepEqual(after.wagons.own, []);
    assert.deepEqual([await count("wagons", id), await count("stores", id)], [0, 0]);
    assert.deepEqual(after.losses, []);
    assert.deepEqual(await stored(id, "town"), []);
  });

  /** Guards that a town keeps what arrives, adds up later cargo and has no cap, and that only its owner is shown it. */
  it("leaves a town's cargo in the town, shown to its owner alone", async () => {
    const id = await game({ supply_cap_wood: 50 });
    const before = await view(id, 1);
    await send(id, "A_hold", "a2", [{ good: "wood", amount: 500 }]);
    await send(id, "A_hold", "a2", [{ good: "wood", amount: 2 }]);
    await pass(id, 2 * HOP);
    assert.deepEqual(await stored(id, "town"), [["a2", "wood", 502]]);
    const own = (await view(id)).towns.find((town) => town.space === "a2");
    assert.deepEqual(own?.leaving, [{ good: "wood", amount: 502 }]);
    const after = await view(id, 1);
    assert.deepEqual({ ...after, serverTime: 0, revision: 0 }, { ...before, serverTime: 0, revision: 0 });
  });

  /** Guards Must 3 on the way: a raider and no Soldier destroy it with its cargo as it enters, and it never comes back. */
  it("is destroyed with its cargo as it enters a raider's space", async () => {
    const id = await game();
    const raiderId = await raider(id, "a1");
    const wagonId = await send(id, "A_hold", "b2", [{ good: "logs", amount: 3 }, { good: "gold", amount: 4 }]);
    await pass(id, HOP);
    const seen = await view(id);
    assert.deepEqual(seen.losses, [{
      unitId: wagonId, kind: "wagon", space: "a1", lostAt: HOP,
      cargo: [{ good: "logs", amount: 3 }, { good: "gold", amount: 4 }],
    }]);
    assert.deepEqual(seen.wagons.own, []);
    assert.equal(JSON.stringify(seen).includes(raiderId), false, "the raider stays hidden");
    assert.deepEqual([(await view(id, 1)).losses, (await view(id, 2)).losses], [[], []]);
    await pass(id, 2 * DAY);
    assert.deepEqual([await count("wagons", id), await count("stores", id)], [0, 0]);
    assert.deepEqual(await stored(id, "town"), []);
  });

  /** Guards Must 4 outside vision: the space is told even where the owner cannot see, and a raider on the destination gets the cargo lost, not delivered. */
  it("names the space of a loss the owner cannot see, also at the destination", async () => {
    const id = await game();
    await raider(id, "b2");
    const wagonId = await send(id, "A_hold", "b2");
    await pass(id, 4 * HOP);
    const seen = await view(id);
    assert.equal(seen.vision.includes("b2"), false, "control");
    assert.deepEqual(seen.losses.map((one) => [one.unitId, one.space]), [[wagonId, "b2"]]);
    assert.deepEqual(await stored(id, "town"), []);
  });

  /** Guards the same at a hold: nothing joins the supply. */
  it("delivers nothing to a hold with a raider on it", async () => {
    const id = await game();
    await raiderOnHold(id, "A_hold");
    await send(id, "a2", "A_hold", [{ good: "metal", amount: 9 }]);
    await pass(id, 2 * HOP);
    const seen = await view(id);
    assert.equal(held(seen, "metal"), 0);
    // The seat's bearers waiting at the hold die too.
    assert.deepEqual(seen.losses.filter((one) => one.kind === "wagon").map((one) => one.space), ["A_hold"]);
  });

  /** Guards "a Wagon always sets off": from a space with a raider and no Soldier it is lost in the same instant. */
  it("sets off from a raider's space and is destroyed at once", async () => {
    const id = await game();
    await raider(id, "a2");
    const wagonId = await send(id, "a2", "A_hold");
    assert.equal(await wagon(id, wagonId), undefined);
    assert.deepEqual((await view(id)).losses.map((one) => [one.unitId, one.space, one.lostAt]), [[wagonId, "a2", 0]]);
    assert.deepEqual([await count("wagons", id), await count("stores", id)], [0, 0]);
  });

  /** Guards a raider appearing where a Wagon is: it is in the space it left until it arrives, and dies there at once. */
  it("is destroyed in the space a raider appears on", async () => {
    const id = await game();
    await send(id, "A_hold", "b2");
    await pass(id, HOP + MIN);
    await raider(id, "a1");
    assert.deepEqual((await view(id)).losses.map((one) => [one.space, one.lostAt]), [["a1", HOP + MIN]]);
  });

  /** Guards protection: any seat's Soldier saves it, and when the last one leaves it is destroyed. */
  it("is protected by any Soldier, and no longer", async () => {
    const id = await game();
    const guard = await soldier(id, "a1");
    await raider(id, "a1");
    const wagonId = await send(id, "A_hold", "a2");
    await pass(id, HOP);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a1");
    await setUnitDestination(world, { gameId: id, unitId: guard, destination: "A_hold" });
    await pass(id, HOUR);
    assert.equal(await wagon(id, wagonId), undefined);
    assert.equal((await view(id)).losses.length, 1);
  });

  /** Guards the other way a protector goes: removed. */
  it("is destroyed when the last Soldier is removed", async () => {
    const id = await game();
    const guard = await soldier(id, "a2");
    await raider(id, "a2");
    const wagonId = await send(id, "a2", "A_hold");
    assert.equal((await wagon(id, wagonId))?.travel.from, "a2", "control: it is protected");
    await qaRemoveUnit(world, id, guard);
    assert.equal(await wagon(id, wagonId), undefined);
    assert.deepEqual((await view(id)).losses.map((one) => one.unitId), [wagonId]);
  });

  /** Guards waiting outside a running fight: it stops, gains up to 99% of its step, shows it is waiting to its owner and to those who see it, and goes on afterwards. */
  it("waits outside a running fight and then goes on", async () => {
    const id = await game();
    const wagonId = await send(id, "A_hold", "b2");
    await pass(id, HOP + 4 * MIN);
    const { raiderId } = await fight(id, "a2");
    await pass(id, 2 * MIN);
    const now = HOP + 6 * MIN;
    const waiting = { from: "a1", to: "a2", destination: "b2", departedAt: now - 6 * MIN, arrivesAt: now + 4 * MIN, waiting: true };
    const own = await wagon(id, wagonId);
    assert.deepEqual(own?.travel, waiting);
    assert.equal(own.arrivesAt, now + 4 * MIN + 2 * HOP);
    assert.deepEqual((await view(id, 2)).wagons.others[0]?.travel, waiting, "seat 2's Soldier sees it");
    await pass(id, DAY);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a1", "never enters meanwhile");
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, HOP / 100 - 1);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a1");
    await pass(id, 1);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a2");
  });

  /** Guards a fight where the Wagon is: it gains nothing, and the whole rest of its step is left afterwards. */
  it("makes no progress while a fight runs in its own space", async () => {
    const id = await game();
    const wagonId = await send(id, "A_hold", "b2");
    await pass(id, HOP + 4 * MIN);
    const { raiderId } = await fight(id, "a1");
    await pass(id, HOUR);
    await qaRemoveUnit(world, id, raiderId);
    await pass(id, 6 * MIN - 1);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a1");
    await pass(id, 1);
    assert.equal((await wagon(id, wagonId))?.travel.from, "a2");
  });

  /** Guards MH-22 rule 3: when the Soldiers of the fight are gone and the raider is left, the Wagon is destroyed. */
  it("is destroyed when the fight it waits in is lost", async () => {
    const id = await game();
    const { soldierId } = await fight(id, "a2");
    await send(id, "a2", "A_hold");
    assert.equal((await view(id)).wagons.own.length, 1);
    await qaRemoveUnit(world, id, soldierId);
    assert.deepEqual((await view(id)).losses.map((one) => [one.kind, one.space]), [["wagon", "a2"]]);
  });

  /** Guards a Wagon sent into a fight: it starts out waiting. */
  it("starts out waiting when a fight runs ahead of it", async () => {
    const id = await game();
    await fight(id, "a1");
    const wagonId = await send(id, "A_hold", "a2");
    assert.equal((await wagon(id, wagonId))?.travel.waiting, true);
  });

  /** Guards the designer's decision on #502: a frozen seat's Wagons go on as any other's, and it can be sent more. */
  it("goes on for a frozen seat", async () => {
    const account = await createAccount(db.pool, "Fred", 10);
    assert.ok(account !== null);
    const id = await game({ supply_start_food: 0 }, MAP, [account.accountId]);
    await send(id, "a2", "A_hold");
    await qaKickSeat(world, id, 0);
    await send(id, "a2", "A_hold");
    await pass(id, 2 * HOP);
    assert.equal(held(await view(id), "food"), 14);
  });

  /** Guards the designer's decision on #503: Wagons give no vision, to their owner or anyone. */
  it("gives no vision", async () => {
    const id = await game();
    const before = (await view(id)).vision;
    await send(id, "A_hold", "b2");
    await pass(id, 3 * HOP);
    assert.deepEqual((await view(id)).vision, before);
  });

  /** Guards Musts 5 and 6: the owner sees it anywhere; another seat only while the space it left is in its vision, then with owner, destination and cargo but no arrival time, and intel makes no difference. */
  it("is shown to others only inside their vision, without its arrival time", async () => {
    const id = await game();
    const wagonId = await send(id, "A_hold", "b2", [{ good: "stone", amount: 5 }]);
    // Seat 1's Scout sees `c1` and `hub`, not `a1`.
    await spawnUnit(world, { gameId: id, seat: 1, kind: "scout", space: "c1" });
    await qaSetIntel(world, id, 1, "a1", 100);
    await pass(id, HOP);
    assert.deepEqual((await view(id, 1)).wagons, { own: [], others: [] }, "a1 is out of seat 1's vision");
    assert.equal(JSON.stringify(await view(id, 1)).includes(wagonId), false);
    await pass(id, 2 * HOP);
    assert.equal((await wagon(id, wagonId))?.travel.from, "hub");
    assert.equal((await view(id)).vision.includes("hub"), false, "control: the owner sees it outside its vision");
    assert.deepEqual((await view(id, 1)).wagons.others, [{
      id: wagonId,
      seat: 0,
      travel: { from: "hub", to: "b2", departedAt: 3 * HOP, arrivesAt: 4 * HOP, destination: "b2" },
      cargo: [{ good: "stone", amount: 5 }],
    }]);
  });

  describe("through the QA command", () => {
    let app: FastifyInstance;

    beforeEach(async () => {
      app = await buildApp({
        config: testConfig({ qaEnabled: true, qaToken: TOKEN, qaRateLimit: 1000 }),
        pool: db.pool,
        wall,
      });
    });
    afterEach(async () => {
      await app.close();
    });

    function post(id: string, body: object, seat = 0, headers: Record<string, string> = { "x-qa-token": TOKEN }): Promise<LightMyRequestResponse> {
      return app.inject({ method: "POST", url: `/qa/games/${id}/seats/${String(seat)}/wagon`, headers, payload: body });
    }

    const good = { from: "A_hold", to: "a2", cargo: [{ good: "food", amount: 1_000_000 }] };

    /** Guards Must 7: a Wagon between the seat's own places, its cargo taken from no store, also for an empty seat. */
    it("sends a Wagon with a cargo from nowhere", async () => {
      const id = await game({ supply_start_food: 5 });
      const response = await post(id, good);
      assert.equal(response.statusCode, 200);
      const wagonId = response.json<{ wagonId: string }>().wagonId;
      assert.deepEqual((await view(id)).wagons.own.map((one) => [one.id, one.cargo]), [[wagonId, good.cargo]]);
      assert.equal(held(await view(id), "food"), 5);
      assert.equal((await post(id, { from: "b1", to: "B_hold", cargo: FOOD }, 1)).statusCode, 200);
    });

    /** Guards who may use it: the QA token, on a running sandbox game. */
    it("refuses without the token, on a real game, a finished game and an unknown one", async () => {
      const id = await game();
      assert.equal((await post(id, good, 0, {})).statusCode, 401);
      assert.equal((await post(id, good, 0, { "x-qa-token": "x".repeat(TOKEN.length) })).statusCode, 401);
      const real = await createGame(db.pool, wall, { map: MAP, seed: 1 });
      assert.equal((await post(real, good)).statusCode, 403);
      assert.equal((await post(randomUUID(), good)).statusCode, 404);
      assert.equal((await post(id, good, 7)).statusCode, 404);
      await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
      assert.equal((await post(id, good)).statusCode, 409);
      assert.equal(await count("wagons", id), 0);
    });

    /** Guards where a Wagon may go from and to: the seat's own hold and starting towns, two different ones with a way between. */
    it("refuses places that are not the seat's own, the same place twice and no way", async () => {
      const id = await game();
      for (const [from, to] of [
        ["A_hold", "B_hold"], ["A_hold", "b1"], ["A_hold", "c1"], ["A_hold", "hub"], ["a1", "a2"], ["A_hold", "nowhere"],
      ] as const) {
        const response = await post(id, { from, to, cargo: FOOD });
        assert.equal(response.statusCode, 400, `${from} to ${to}`);
        assert.equal(response.json<{ error: { code: string } }>().error.code, "not_your_place", `${from} to ${to}`);
        assert.equal((await post(id, { from: to, to: from, cargo: FOOD })).statusCode, 400, `${to} to ${from}`);
      }
      assert.equal((await post(id, { from: "a2", to: "a2", cargo: FOOD })).statusCode, 400);
      const cut = await game({}, {
        ...MAP,
        terrain: { ...MAP.terrain, c1: "lake" },
        // The town b1 is seat 2's here: a town has one owner.
        domains: MAP.domains.map((domain) => ({ ...domain, towns: domain.seat === 2 ? ["b1"] : domain.seat === 1 ? [] : domain.towns })),
      });
      const response = await post(cut, { from: "C_hold", to: "b1", cargo: FOOD }, 2);
      assert.equal(response.json<{ error: { code: string } }>().error.code, "unreachable_space");
      assert.deepEqual([await count("wagons", id), await count("wagons", cut)], [0, 0]);
    });

    /** Guards the cargo: at least one known good, each once, each a whole number from 1 to 1000000. */
    it("refuses a cargo that is not goods and amounts", async () => {
      const id = await game();
      const cargoes: unknown[] = [
        undefined, [], {}, "food", [null], [{}], [{ good: "bread", amount: 1 }], [{ good: "food" }],
        [{ good: "food", amount: 0 }], [{ good: "food", amount: -1 }], [{ good: "food", amount: 1.5 }],
        [{ good: "food", amount: "3" }], [{ good: "food", amount: 1_000_001 }],
        [{ good: "food", amount: 1 }, { good: "food", amount: 2 }],
      ];
      for (const cargo of cargoes) {
        assert.equal((await post(id, { from: "A_hold", to: "a2", cargo })).statusCode, 400, JSON.stringify(cargo));
      }
      assert.equal((await post(id, { to: "a2", cargo: FOOD })).statusCode, 400);
      assert.equal((await post(id, { from: "A_hold", cargo: FOOD })).statusCode, 400);
      assert.equal(await count("wagons", id), 0);
    });

    /** Guards the command-line form: the goods as `good=amount`, and a malformed one is refused unsent. */
    it("sends the wagon command from the QA tool", async () => {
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
      assert.equal(await runCli(["wagon", id, "1", "-3,0", "1,0", "food=3", "cut_stone=9"], io), 0);
      for (const bad of [[], ["food"], ["food=1=2"], ["food=x"]]) {
        assert.equal(await runCli(["wagon", id, "1", "-3,0", "1,0", ...bad], io), 2, bad.join());
      }
      assert.deepEqual(calls, [[
        `http://localhost:3000/qa/games/${id}/seats/1/wagon`,
        '{"from":"-3,0","to":"1,0","cargo":[{"good":"food","amount":3},{"good":"cut_stone","amount":9}]}',
      ]]);
    });
  });
});
