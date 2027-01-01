/**
 * Covers towns (#504, design MH-25): what a town stores and refines, its population's gold, the Wagons that take its
 * surplus to the hold and bring what its lines ask for, the two commands of its owner (a line's request setting and its disable switch), what each seat is sent, and the
 * QA command that stocks one. The map is a road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold`; seat 0 has the towns
 * `a2` and `b2` and an unclaimed outer town `c1`, seat 1 the town `b1`. A Wagon's hop takes 10 minutes and a line
 * refines a piece an hour.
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
import type { StoredMap } from "../src/world/game-map.ts";
import type { GoodAmount } from "../src/world/goods.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaKickSeat, qaSetSupply, qaSpawnUnit, qaStockTown } from "../src/world/qa.ts";
import { DEFAULT_RULESET, parseRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import type { RawGood } from "../src/world/town-store.ts";
import { requestChoices, shareEvenly } from "../src/world/towns.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView, TownLineView, TownView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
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

/** No town gold and nothing asked for unless a test says so, so that each test sees only what it is about. */
const RULES: Partial<Ruleset> = {
  ...FLAT_GROUND,
  wagon_seconds_per_hop: 600,
  town_gold_per_step: 0,
  town_request_start_hours: 0,
};

describe("towns", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let accountIds: string[];
  let tokens: string[];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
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

  const game = (ruleset: Partial<Ruleset> = {}, sandbox = true): Promise<string> =>
    createGame(db.pool, wall, {
      map: MAP, seed: 1, sandbox, randomRaiders: !sandbox, townClock: true, rulesKey: Buffer.alloc(32, 7), accountIds,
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

  async function town(id: string, space = "a2", seat = 0): Promise<TownView> {
    const found = (await view(id, seat)).towns.find((one) => one.space === space);
    assert.ok(found !== undefined, `seat ${String(seat)} has the town ${space}`);
    return found;
  }

  async function line(id: string, good: RawGood, space = "a2"): Promise<TownLineView> {
    return (await town(id, space)).lines.find((one) => one.good === good) as TownLineView;
  }

  const stock = (id: string, goods: GoodAmount[], space = "a2", seat = 0): Promise<unknown> =>
    qaStockTown(world, id, seat, space, goods);

  async function held(id: string, good: string, seat = 0): Promise<number> {
    return (await view(id, seat)).supply.find((one) => one.good === good)?.amount ?? 0;
  }

  /** What the seat's Wagons under way to a town carry, by town. */
  const coming = async (id: string): Promise<[string, GoodAmount[]][]> =>
    (await wagons(id)).filter(([destination]) => destination !== "A_hold");

  /** What the seat's Wagons under way carry, by destination. */
  async function wagons(id: string): Promise<[string, GoodAmount[]][]> {
    return (await view(id)).wagons.own
      .map((wagon): [string, GoodAmount[]] => [wagon.away ? wagon.destination : wagon.travel.destination, wagon.cargo])
      .sort((a, b) => a[0].localeCompare(b[0]));
  }

  async function command(
    id: string,
    action: "request" | "disable",
    payload: Record<string, unknown>,
    account = 0,
    space = "a2",
  ): Promise<LightMyRequestResponse> {
    return app.inject({
      method: "POST",
      url: `/games/${id}/towns/${space}/${action}`,
      headers: { authorization: `Bearer ${tokens[account] as string}` },
      payload: { idempotencyKey: randomUUID(), ...payload },
    });
  }

  async function ask(id: string, good: RawGood, hours: number, space = "a2"): Promise<void> {
    const response = await command(id, "request", { good, hours }, 0, space);
    assert.equal(response.statusCode, 200, response.body);
  }

  const code = (response: LightMyRequestResponse): string => response.json<{ error: { code: string } }>().error.code;

  describe("storing and refining", () => {
    /** Guards Musts 1 and 2: raw goods fill their line first, one piece is taken out to be refined and the rest waits in the pool. */
    it("fills the line's storage first, takes one piece to refine and pools the rest", async () => {
      const id = await game();
      await stock(id, [{ good: "ore", amount: 15 }, { good: "wood", amount: 4 }]);
      const ore = await line(id, "ore");
      assert.deepEqual([ore.stored, ore.capacity, ore.working, ore.doneAt, ore.output], [10, 10, true, HOUR, "metal"]);
      assert.deepEqual((await town(id)).leaving, [{ good: "ore", amount: 4 }, { good: "wood", amount: 4 }]);
    });

    /** Guards Must 2: each line makes one piece an hour, side by side, grain and fish both into food. */
    it("refines one piece of each raw good at a time, the lines side by side", async () => {
      const id = await game();
      await stock(id, [
        { good: "grain", amount: 2 }, { good: "fish", amount: 2 }, { good: "logs", amount: 2 },
        { good: "stone", amount: 2 }, { good: "ore", amount: 2 },
      ]);
      await pass(id, HOUR);
      assert.deepEqual((await town(id)).leaving, [
        { good: "food", amount: 2 }, { good: "wood", amount: 1 }, { good: "cut_stone", amount: 1 },
        { good: "metal", amount: 1 },
      ]);
      assert.ok((await town(id)).lines.every((one) => one.working && one.stored === 0));
      await pass(id, HOUR);
      assert.ok((await town(id)).lines.every((one) => !one.working && one.doneAt === null));
    });

    /** Guards the designer's answer of 2026-12-27: a line refills from the pool whenever it has room. */
    it("refills a line from the pool as it takes a piece", async () => {
      const id = await game({ town_line_storage: 2 });
      await stock(id, [{ good: "ore", amount: 6 }]);
      assert.deepEqual([(await line(id, "ore")).stored, (await town(id)).leaving], [2, [{ good: "ore", amount: 3 }]]);
      await pass(id, HOUR);
      assert.deepEqual([(await line(id, "ore")).stored, (await town(id)).leaving], [
        2, [{ good: "ore", amount: 2 }, { good: "metal", amount: 1 }],
      ]);
    });

    /** Guards Must 3: each town's population makes gold into its own pool, at each gold moment. */
    it("makes gold into every town's pool", async () => {
      const id = await game({ town_gold_per_step: 2, town_gold_interval_hours: 1 });
      await pass(id, HOUR);
      assert.deepEqual((await town(id, "a2")).leaving, [{ good: "gold", amount: 2 }]);
      assert.deepEqual((await town(id, "b2")).leaving, [{ good: "gold", amount: 2 }]);
      assert.deepEqual((await town(id, "b1", 1)).leaving, [{ good: "gold", amount: 2 }]);
    });
  });

  describe("Wagons to the hold", () => {
    /** Guards Must 4: every 3 hours, the same for every town, the pool leaves in one Wagon and the lines' storage stays. */
    it("sends the whole pool at each of the towns' moments and keeps what the lines store", async () => {
      const id = await game({ town_refine_hours: 100 });
      assert.equal((await town(id)).nextWagonAt, 3 * HOUR);
      await stock(id, [{ good: "ore", amount: 14 }, { good: "gold", amount: 5 }]);
      await pass(id, 3 * HOUR - 1);
      assert.deepEqual(await wagons(id), []);
      await pass(id, 1);
      assert.deepEqual(await wagons(id), [["A_hold", [{ good: "ore", amount: 3 }, { good: "gold", amount: 5 }]]]);
      assert.deepEqual([(await line(id, "ore")).stored, (await town(id)).leaving], [10, []]);
      assert.equal((await town(id)).nextWagonAt, 6 * HOUR);
      await pass(id, 2 * HOP);
      assert.equal(await held(id, "ore"), 3);
    });

    /** Guards that a town with an empty pool sends nothing. */
    it("sends no Wagon from an empty pool", async () => {
      const id = await game();
      await pass(id, 6 * HOUR);
      assert.deepEqual(await coming(id), []);
      const rows = await db.pool.query("SELECT 1 FROM wagons WHERE game_id = $1", [id]);
      assert.equal(rows.rowCount, 0);
    });

    /** Guards the designer's answer on #504: a town Wagon leaves on time under a raider with no Soldier and is lost with its cargo. */
    it("leaves on time with a raider on the town, and is lost", async () => {
      const id = await game();
      await stock(id, [{ good: "gold", amount: 5 }]);
      await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), []);
      const losses = (await view(id)).losses.filter((loss) => loss.kind === "wagon");
      assert.deepEqual(losses.map((loss) => loss.cargo), [[{ good: "gold", amount: 5 }]]);
    });

    /** Guards the answer on #502: a kicked seat's towns go on refining, asking and sending. */
    it("goes on for a frozen seat", async () => {
      const id = await game({ town_request_start_hours: 3 });
      await qaSetSupply(world, id, 0, "logs", 9);
      await stock(id, [{ good: "gold", amount: 5 }]);
      await qaKickSeat(world, id, 0);
      await pass(id, 3 * HOUR);
      assert.equal((await wagons(id)).length, 3, "gold to the hold, and logs to each town");
    });
  });

  describe("requests to the hold", () => {
    /** Guards the designer's choices: 3 pieces a delivery makes 24, 12, 6 or 3 a day, and a new line starts at 12 a day. */
    it("offers 24, 12, 6 and 3 a day, and starts every line at 12", async () => {
      assert.deepEqual(requestChoices(DEFAULT_RULESET).map((choice) => choice.perDay), [24, 12, 6, 3]);
      assert.equal(DEFAULT_RULESET.town_request_start_hours, 6);
      assert.equal(DEFAULT_RULESET.town_wagon_interval_hours, 3);
      const id = await game({ town_request_start_hours: 6 });
      assert.ok((await town(id)).lines.every((one) => one.requestHours === 6));
    });

    /** Guards Must 5: a due line gets the set size from the hold, by Wagon, at multiples of its hours from the start. */
    it("brings the set size at each due moment, taken from the hold", async () => {
      const id = await game({ town_refine_hours: 100 });
      await qaSetSupply(world, id, 0, "logs", 20);
      await ask(id, "logs", 6);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), []);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [["a2", [{ good: "logs", amount: 3 }]]]);
      assert.equal(await held(id, "logs"), 17);
      await pass(id, 2 * HOP);
      assert.deepEqual([(await line(id, "logs")).stored, (await line(id, "logs")).working], [2, true]);
    });

    /** Guards "share when due": goods due at the same moment for a town share one Wagon, others come on their own moments. */
    it("puts the goods due together in one Wagon", async () => {
      const id = await game();
      await qaSetSupply(world, id, 0, "logs", 20);
      await qaSetSupply(world, id, 0, "stone", 20);
      await ask(id, "logs", 3);
      await ask(id, "stone", 6);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [["a2", [{ good: "logs", amount: 3 }]]]);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [["a2", [{ good: "logs", amount: 3 }, { good: "stone", amount: 3 }]]]);
    });

    /** Guards the designer's answers: never more than the line's free storage, counting what is already on the way. */
    it("never asks for more than fits, counting what is on the way", async () => {
      // Hops of 2 hours: a delivery is still under way at the next moment.
      const id = await game({ town_line_storage: 4, town_refine_hours: 100, wagon_seconds_per_hop: 7200 });
      await qaSetSupply(world, id, 0, "logs", 50);
      await ask(id, "logs", 3);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [["a2", [{ good: "logs", amount: 3 }]]]);
      await pass(id, 3 * HOUR);
      assert.deepEqual((await coming(id)).map(([, cargo]) => cargo[0]?.amount).sort(), [1, 3]);
      assert.equal(await held(id, "logs"), 46);
      // The first delivery arrived at hour 7 and a piece was taken from it, so there is room for one more.
      await pass(id, 3 * HOUR);
      assert.equal(await held(id, "logs"), 45);
      await pass(id, 3 * HOUR);
      assert.equal(await held(id, "logs"), 45, "the line is spoken for");
    });

    /** Guards the answer to E: too little is shared evenly, the piece left over going to the first town in map order. */
    it("shares too little evenly among the towns asking", async () => {
      const id = await game();
      await qaSetSupply(world, id, 0, "ore", 5);
      await ask(id, "ore", 3, "a2");
      await ask(id, "ore", 3, "b2");
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [
        ["a2", [{ good: "ore", amount: 3 }]],
        ["b2", [{ good: "ore", amount: 2 }]],
      ]);
      assert.equal(await held(id, "ore"), 0);
    });

    /** Guards the sharing itself: a claim below its share leaves the rest to the others. */
    it("shares pieces evenly, leftovers in order", () => {
      assert.deepEqual(shareEvenly(10, [3, 3, 3]), [3, 3, 3]);
      assert.deepEqual(shareEvenly(8, [3, 3, 3]), [3, 3, 2]);
      assert.deepEqual(shareEvenly(7, [1, 9, 9]), [1, 3, 3]);
      assert.deepEqual(shareEvenly(2, [3, 3, 3]), [1, 1, 0]);
      assert.deepEqual(shareEvenly(0, [3]), [0]);
      assert.deepEqual(shareEvenly(1_000_000, [0, 500_000]), [0, 500_000]);
    });

    /** Guards that an empty hold, or a full line, sends no Wagon at all. */
    it("sends no Wagon when there is nothing to bring", async () => {
      const id = await game({ town_request_start_hours: 3 });
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), []);
    });

    /** Guards Must 10: surplus sent to the hold is not asked for again while the line is full. */
    it("does not ask the surplus it sends straight back", async () => {
      const id = await game({ town_refine_hours: 100 });
      await stock(id, [{ good: "ore", amount: 20 }]);
      await ask(id, "ore", 3);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await wagons(id), [["A_hold", [{ good: "ore", amount: 9 }]]]);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await wagons(id), []);
      assert.equal(await held(id, "ore"), 9);
    });
  });

  describe("the request command", () => {
    /** Guards Must 6: the change works at once, with no bearer, and takes effect at the next of the towns' moments. */
    it("sets one line of one town, from the next moment on", async () => {
      const id = await game();
      await qaSetSupply(world, id, 0, "fish", 9);
      const before = (await view(id)).revision;
      await ask(id, "fish", 3);
      assert.equal((await line(id, "fish")).requestHours, 3);
      assert.equal((await line(id, "grain")).requestHours, 0);
      assert.equal((await line(id, "fish", "b2")).requestHours, 0);
      assert.ok((await view(id)).revision > before);
      assert.deepEqual(await coming(id), [], "nothing leaves at once");
      await pass(id, 3 * HOUR);
      assert.equal((await coming(id)).length, 1);
      await ask(id, "fish", 0);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), []);
    });

    /** Guards the value: never or one of the choices, and nothing else, a missing one included. */
    it("refuses any other interval and any good that is not raw", async () => {
      const id = await game();
      for (const hours of [1, 2, 4, 48, -3, 3.5, "3", null, undefined]) {
        const response = await command(id, "request", { good: "ore", hours });
        assert.deepEqual([response.statusCode, code(response)], [400, "bad_request"], String(hours));
      }
      for (const good of ["gold", "metal", "nothing", 3, undefined]) {
        const response = await command(id, "request", { good, hours: 3 });
        assert.deepEqual([response.statusCode, code(response)], [400, "bad_request"], String(good));
        assert.equal((await command(id, "disable", { good, disabled: true })).statusCode, 400, String(good));
      }
      const unkeyed = await command(id, "request", { good: "ore", hours: 3, idempotencyKey: "x" });
      assert.equal(unkeyed.statusCode, 400);
      assert.ok((await town(id)).lines.every((one) => one.requestHours === 0));
    });

    /** Guards that only the owner's own town can be changed: another seat's, an unclaimed one and no town read alike. */
    it("refuses a town that is not the caller's, both commands", async () => {
      const id = await game();
      await stock(id, [{ good: "ore", amount: 3 }], "b1", 1);
      for (const space of ["b1", "c1", "hub", "A_hold", "nowhere", "%00"]) {
        for (const action of ["request", "disable"] as const) {
          const response = await command(id, action, { good: "ore", hours: 3, disabled: true }, 0, space);
          assert.deepEqual([response.statusCode, code(response)], [400, "not_your_town"], `${action} ${space}`);
        }
      }
      const other = (await town(id, "b1", 1)).lines.find((one) => one.good === "ore") as TownLineView;
      assert.deepEqual([other.requestHours, other.stored], [0, 2]);
    });

    /** Guards that an account without the seat is answered like an unknown game, and a kicked one changes nothing. */
    it("refuses an account that does not hold a seat, and one that was kicked", async () => {
      const id = await game();
      await qaKickSeat(world, id, 0);
      for (const action of ["request", "disable"] as const) {
        const response = await command(id, action, { good: "ore", hours: 3, disabled: true });
        assert.deepEqual([response.statusCode, code(response)], [404, "game_not_found"], action);
      }
      assert.equal((await line(id, "ore")).requestHours, 0);
    });

    /** Guards the frozen check by itself: a frozen seat is refused even where an account still sits on it. */
    it("refuses a frozen seat", async () => {
      const id = await game();
      await db.pool.query("UPDATE seats SET frozen_reason = 'qa' WHERE game_id = $1 AND index = 0", [id]);
      for (const action of ["request", "disable"] as const) {
        const response = await command(id, action, { good: "ore", hours: 3, disabled: true });
        assert.deepEqual([response.statusCode, code(response)], [409, "seat_frozen"], action);
      }
      assert.equal((await line(id, "ore")).requestHours, 0);
    });

    /** Guards the replay: a repeated key changes nothing, so a late retry cannot undo a newer choice. */
    it("changes nothing when a key is repeated", async () => {
      const id = await game();
      const idempotencyKey = randomUUID();
      await command(id, "request", { good: "ore", hours: 3, idempotencyKey });
      await ask(id, "ore", 12);
      const repeat = await command(id, "request", { good: "ore", hours: 3, idempotencyKey });
      assert.equal(repeat.statusCode, 200);
      assert.equal((await line(id, "ore")).requestHours, 12);
    });
  });

  describe("disabling a line", () => {
    const disable = async (id: string, good: RawGood, disabled = true): Promise<void> => {
      const response = await command(id, "disable", { good, disabled });
      assert.equal(response.statusCode, 200, response.body);
    };

    /** Guards the designer's change: the storage goes to the pool and leaves with the next Wagon, the piece in work is finished and the setting stays. */
    it("gives what the line stores to the pool, to leave with the next Wagon", async () => {
      const id = await game({ town_refine_hours: 2 });
      await stock(id, [{ good: "ore", amount: 14 }, { good: "logs", amount: 2 }]);
      await ask(id, "ore", 24);
      await disable(id, "ore");
      const ore = await line(id, "ore");
      assert.deepEqual([ore.disabled, ore.stored, ore.working, ore.requestHours], [true, 0, true, 24]);
      assert.deepEqual((await town(id)).leaving, [{ good: "ore", amount: 13 }]);
      assert.equal((await line(id, "logs")).stored, 1, "another line keeps its storage");
      assert.equal((await line(id, "logs")).disabled, false);
      await pass(id, 2 * HOUR);
      assert.deepEqual([(await line(id, "ore")).stored, (await line(id, "ore")).working], [0, false]);
      await pass(id, HOUR);
      assert.deepEqual(await wagons(id), [
        ["A_hold", [{ good: "ore", amount: 13 }, { good: "wood", amount: 1 }, { good: "metal", amount: 1 }]],
      ]);
    });

    /** Guards that nothing new enters a disabled line's storage: what arrives joins the pool. */
    it("adds nothing to the line's storage while it is disabled", async () => {
      const id = await game({ town_refine_hours: 100 });
      await disable(id, "ore");
      await stock(id, [{ good: "ore", amount: 7 }]);
      const ore = await line(id, "ore");
      assert.deepEqual([ore.stored, ore.working], [0, false]);
      assert.deepEqual((await town(id)).leaving, [{ good: "ore", amount: 7 }]);
    });

    /** Guards that a disabled line asks the hold for nothing, and asks again once it is enabled. */
    it("asks the hold for nothing while it is disabled", async () => {
      const id = await game({ town_refine_hours: 100 });
      await qaSetSupply(world, id, 0, "logs", 20);
      await ask(id, "logs", 3);
      await disable(id, "logs");
      await pass(id, 6 * HOUR);
      assert.deepEqual(await coming(id), []);
      assert.equal(await held(id, "logs"), 20);
      await disable(id, "logs", false);
      await pass(id, 3 * HOUR);
      assert.deepEqual(await coming(id), [["a2", [{ good: "logs", amount: 3 }]]]);
    });

    /** Guards that enabling a line lets it work again at once, on what still waits in the pool. */
    it("takes from the pool and starts again when it is enabled", async () => {
      const id = await game({ town_refine_hours: 2 });
      await disable(id, "ore");
      await stock(id, [{ good: "ore", amount: 4 }]);
      await disable(id, "ore", false);
      const ore = await line(id, "ore");
      assert.deepEqual([ore.disabled, ore.stored, ore.working, ore.doneAt], [false, 3, true, 2 * HOUR]);
      await pass(id, 2 * HOUR);
      assert.deepEqual((await town(id)).leaving, [{ good: "metal", amount: 1 }]);
    });

    /** Guards the value: true or false, and nothing else, a missing one included. */
    it("refuses a value that is not true or false", async () => {
      const id = await game();
      for (const disabled of [0, 1, "true", null, undefined]) {
        const response = await command(id, "disable", { good: "ore", disabled });
        assert.deepEqual([response.statusCode, code(response)], [400, "bad_request"], String(disabled));
      }
      assert.equal((await line(id, "ore")).disabled, false);
    });

    /** Guards the replay: a repeated key does not switch a line back. */
    it("changes nothing when a key is repeated", async () => {
      const id = await game();
      const idempotencyKey = randomUUID();
      await command(id, "disable", { good: "ore", disabled: true, idempotencyKey });
      await disable(id, "ore", false);
      assert.equal((await command(id, "disable", { good: "ore", disabled: true, idempotencyKey })).statusCode, 200);
      assert.equal((await line(id, "ore")).disabled, false);
    });
  });

  describe("commands that change nothing", () => {
    /** Guards hidden information: a command that leaves a line as it was does not move the revision others see, and stores its key. */
    it("leaves the revision where it was", async () => {
      const id = await game();
      await ask(id, "fish", 3);
      const before = (await view(id, 1)).revision;
      await ask(id, "fish", 3);
      await ask(id, "stone", 0);
      assert.equal((await command(id, "disable", { good: "stone", disabled: false })).statusCode, 200);
      assert.equal((await view(id, 1)).revision, before);
      const keys = await db.pool.query("SELECT 1 FROM town_command_keys WHERE game_id = $1", [id]);
      assert.equal(keys.rowCount, 4);
      assert.equal((await command(id, "disable", { good: "stone", disabled: true })).statusCode, 200);
      const disabled = (await view(id, 1)).revision;
      assert.ok(disabled > before);
      await command(id, "disable", { good: "stone", disabled: true });
      assert.equal((await view(id, 1)).revision, disabled);
    });
  });

  describe("a finished game", () => {
    /** Guards that neither command changes anything once the game is over. */
    it("refuses both commands", async () => {
      const id = await game();
      await stock(id, [{ good: "ore", amount: 3 }]);
      await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
      for (const action of ["request", "disable"] as const) {
        const response = await command(id, action, { good: "ore", hours: 3, disabled: true });
        assert.deepEqual([response.statusCode, code(response)], [409, "game_finished"], action);
      }
      const ore = await line(id, "ore");
      assert.deepEqual([ore.requestHours, ore.disabled, ore.stored], [0, false, 2]);
    });
  });

  describe("what is sent", () => {
    /** Guards Must 8: a seat's view lists its own towns only, and none for an unclaimed outer town. */
    it("lists a seat's own towns to it alone", async () => {
      const id = await game();
      await stock(id, [{ good: "ore", amount: 8 }]);
      assert.deepEqual((await view(id, 0)).towns.map((one) => one.space), ["a2", "b2"]);
      assert.deepEqual((await view(id, 1)).towns.map((one) => one.space), ["b1"]);
      assert.deepEqual((await view(id, 2)).towns, []);
      const other = await app.inject({
        method: "GET",
        url: `/games/${id}/view`,
        headers: { authorization: `Bearer ${tokens[1] as string}` },
      });
      assert.deepEqual(other.json<SeatView>().towns.map((one) => one.space), ["b1"]);
      assert.ok(other.json<SeatView>().towns[0]?.lines.every((one) => one.stored === 0));
    });
  });

  describe("the QA command", () => {
    const post = (id: string, payload: unknown, seat = 0, token = TOKEN): Promise<LightMyRequestResponse> =>
      app.inject({
        method: "POST",
        url: `/qa/games/${id}/seats/${String(seat)}/town`,
        headers: { "x-qa-token": token },
        payload: payload as Record<string, unknown>,
      });
    const GOODS_BODY = { space: "a2", goods: [{ good: "ore", amount: 3 }] };

    /** Guards Must 9: it needs the token and a sandbox game, a seat of it, one of its towns and whole amounts of goods. */
    it("refuses without the token, on a real game and for anything but the seat's own town", async () => {
      const id = await game();
      assert.equal((await post(id, GOODS_BODY, 0, "wrong-token-0123456789")).statusCode, 401);
      assert.equal(code(await post(await game({}, false), GOODS_BODY)), "not_sandbox");
      assert.equal((await post(randomUUID(), GOODS_BODY)).statusCode, 404);
      assert.equal((await post(id, GOODS_BODY, 9)).statusCode, 404);
      for (const space of ["b1", "c1", "A_hold", "nowhere", "a\u00002"]) {
        assert.equal(code(await post(id, { ...GOODS_BODY, space })), "not_your_town", space);
      }
      for (const goods of [[], undefined, [{ good: "iron", amount: 1 }], [{ good: "ore", amount: 0 }],
        [{ good: "ore", amount: 1.5 }], [{ good: "ore", amount: 1_000_001 }],
        [{ good: "ore", amount: 1 }, { good: "ore", amount: 1 }]]) {
        assert.equal((await post(id, { space: "a2", goods })).statusCode, 400, JSON.stringify(goods));
      }
      assert.deepEqual((await town(id)).leaving, []);
      assert.equal((await line(id, "ore")).stored, 0);
      assert.equal((await post(id, GOODS_BODY)).statusCode, 200);
      assert.equal((await line(id, "ore")).stored, 2);
    });

    /** Guards the command line's form of it. */
    it("sends the town command from the QA tool", async () => {
      const id = await game();
      const calls: { url: string; body: unknown }[] = [];
      const io: CliIo = {
        env: { QA_URL: "http://qa.test", QA_TOKEN: TOKEN },
        fetch: (url, init) => {
          calls.push({ url, body: JSON.parse(init.body as string) as unknown });
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        out: () => undefined,
        err: () => undefined,
      };
      assert.equal(await runCli(["town", id, "0", "a2", "ore=3", "gold=2"], io), 0);
      assert.deepEqual(calls, [
        {
          url: `http://qa.test/qa/games/${id}/seats/0/town`,
          body: { space: "a2", goods: [{ good: "ore", amount: 3 }, { good: "gold", amount: 2 }] },
        },
      ]);
      assert.notEqual(await runCli(["town", id, "0", "a2"], io), 0);
    });
  });

  /** Guards the ruleset: the towns' moments must divide every request setting, and the start setting must be one. */
  it("refuses a clock that misses a request setting, and a start setting that is none", () => {
    for (const bad of [{ town_wagon_interval_hours: 2 }, { town_wagon_interval_hours: 6 }, { town_request_start_hours: 5 }]) {
      assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, ...bad }), JSON.stringify(bad));
    }
    assert.ok(parseRuleset({ ...DEFAULT_RULESET, town_wagon_interval_hours: 1, town_request_start_hours: 0 }));
  });
});
