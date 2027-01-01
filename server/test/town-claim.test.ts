/**
 * Covers claiming an outer town (#505, design MH-25): the supply Wagon and what it takes, the town being the reserved
 * seat's when it arrives and then like a starting town, a Wagon lost on the way, every refusal, what each seat is told
 * and the two routes. The map is a grid of hexes "q,r" with a road along r = 0. Seat 0 holds "0,0" with the town "2,0"
 * and the outer towns "4,0" and "0,-2"; seat 1 holds "10,0" with the town "8,0" and the outer town "6,1". A Wagon takes
 * 5 minutes a space.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { addBuild, previewBuild } from "../src/world/builders.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { scheduleEvent } from "../src/world/game.ts";
import { qaKickSeat, qaSetSupply, qaStockTown } from "../src/world/qa.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand } from "../src/world/settle.ts";
import { claimOuterTown, previewTownClaim } from "../src/world/town-claim.ts";
import { setTownRequest } from "../src/world/towns.ts";
import { sendWagon, turnHome } from "../src/world/wagons.ts";
import type { SeatView } from "../src/world/view.ts";
import { BuilderWorld, HOUR, MIN } from "./builder-helpers.ts";
import { storedMapOf } from "./fixtures/map.ts";
import { testConfig } from "./helpers.ts";

const HOP = 5 * MIN;
/** The Wagon's four hops from the hold "0,0" to the outer town "4,0". */
const WAY = 4 * HOP;

const HEXES = Object.fromEntries(
  Array.from({ length: 13 }, (_, at) => at - 1).flatMap((q) =>
    [-2, -1, 0, 1, 2].map((r) => [`${String(q)},${String(r)}`, { q, r }]),
  ),
);
const ROADS = Array.from({ length: 10 }, (_, q) => [`${String(q)},0`, `${String(q + 1)},0`, 100] as const);
const GRID = storedMapOf(HEXES, {}, ROADS, ["0,0", "10,0"]);
const townsOf = [
  { towns: ["2,0"], outerTowns: ["4,0", "0,-2"] },
  { towns: ["8,0"], outerTowns: ["6,1"] },
];
const MAP: StoredMap = {
  ...GRID,
  market: "5,-1",
  capital: ["5,-1"],
  domains: GRID.domains.map((domain) => ({ ...domain, ...townsOf[domain.seat] })),
};

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

describe("claiming an outer town", () => {
  const t = new BuilderWorld({
    wagon_seconds_per_hop: 300, supply_start_wood: 70, supply_start_food: 30, town_request_start_hours: 0,
    upkeep_interval_hours: 1000,
  });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (ruleset: Partial<Ruleset> = {}, options: Partial<CreateGameOptions> = {}): Promise<string> =>
    t.game(ruleset, { map: MAP, ...options });
  const actor = (id: string, seat = 0): { gameId: string; seat: number; accountId: typeof NO_PLAYER } =>
    ({ gameId: id, seat, accountId: NO_PLAYER });
  /** Puts an account in seat 0, which some commands and a kick need. */
  const seatAlice = async (id: string): Promise<string> => {
    const accountId = (await createAccount(t.db.pool, "Alice", 10))?.accountId ?? "";
    await t.db.pool.query("UPDATE seats SET account_id = $2 WHERE game_id = $1 AND index = 0", [id, accountId]);
    return accountId;
  };
  const claim = (id: string, space = "4,0", seat = 0, key: string = randomUUID()): Promise<{ space: string }> =>
    claimOuterTown(t.world, { ...actor(id, seat), space, idempotencyKey: key });
  const preview = (id: string, space = "4,0", seat = 0): ReturnType<typeof previewTownClaim> =>
    previewTownClaim(t.world, { ...actor(id, seat), space });
  const held = (view: SeatView, good: string): number => view.supply.find((one) => one.good === good)?.amount ?? 0;
  const goods = async (id: string): Promise<[number, number]> => {
    const view = await t.view(id);
    return [held(view, "wood"), held(view, "food")];
  };
  const owner = async (id: string, space: string, seat = 0): Promise<number | null | undefined> =>
    (await t.view(id, seat)).map.places.towns.find((town) => town.space === space)?.seat;

  /** Guards Musts 1 and 2: the materials leave at once, the town is the seat's on arrival and not before. */
  it("claims the town when the Wagon arrives, with the materials taken as it sets off", async () => {
    const id = await game();
    assert.deepEqual(await claim(id), { space: "4,0" });
    assert.deepEqual(await goods(id), [40, 20]);
    const [wagon] = (await t.view(id)).wagons.own;
    assert.equal(wagon?.travel?.destination, "4,0");
    assert.deepEqual(wagon.cargo, [{ good: "food", amount: 10 }, { good: "wood", amount: 30 }]);
    await t.pass(id, WAY - 1);
    assert.equal(await owner(id, "4,0"), null);
    assert.deepEqual((await t.view(id)).towns.map((town) => town.space), ["2,0"]);
    await t.pass(id, 1);
    const view = await t.view(id);
    assert.equal(await owner(id, "4,0"), 0);
    assert.deepEqual(view.wagons.own, []);
    assert.deepEqual(view.towns.map((town) => town.space).sort(), ["2,0", "4,0"]);
    const claimed = view.towns.find((town) => town.space === "4,0");
    const starting = view.towns.find((town) => town.space === "2,0");
    assert.ok(claimed !== undefined && starting !== undefined);
    assert.deepEqual(claimed.lines, starting.lines);
    assert.deepEqual(claimed.leaving, [], "the materials are used up, not stored");
    assert.deepEqual(await goods(id), [40, 20]);
  });

  /** Guards the ruleset: the cost is the game's numbers, wood and food. */
  it("takes what the ruleset says", async () => {
    const id = await game({ claim_cost_wood: 7, claim_cost_food: 3 });
    assert.deepEqual((await preview(id)).cost, [{ good: "food", amount: 3 }, { good: "wood", amount: 7 }]);
    await claim(id);
    assert.deepEqual(await goods(id), [63, 27]);
  });

  /** Guards #530: a claimed town gives one more Builder, who takes a waiting job at once. */
  it("gives the owner one more Builder, who takes a waiting job", async () => {
    const id = await game();
    for (const space of ["1,0", "2,1"]) {
      await addBuild(t.world, { ...actor(id), space, building: "farm", idempotencyKey: randomUUID() });
    }
    assert.equal((await t.view(id)).units.builders.length, 1);
    assert.equal((await t.jobs(id)).filter((job) => job.started).length, 1);
    await claim(id);
    await t.pass(id, WAY);
    assert.equal((await t.view(id)).units.builders.length, 2);
    assert.equal((await t.jobs(id)).filter((job) => job.started).length, 2);
    assert.equal((await t.view(id, 1)).units.builders.length, 1);
  });

  /** Guards Must 2's rules: its pool goes home, its requests are sent to it and it can be built beside. */
  it("then follows the rules of a starting town", async () => {
    const id = await game({ town_gold_per_step: 1 }, { townClock: true });
    await assert.rejects(
      previewBuild(t.world, { ...actor(id), space: "4,1", building: "farm" }),
      refusal(409, "not_next_to_town"),
    );
    await claim(id);
    await t.pass(id, WAY);
    assert.equal((await previewBuild(t.world, { ...actor(id), space: "4,1", building: "farm" })).space, "4,1");
    await qaStockTown(t.world, id, 0, "4,0", [{ good: "gold", amount: 9 }]);
    await qaSetSupply(t.world, id, 0, "grain", 6);
    const accountId = await seatAlice(id);
    await setTownRequest(t.world, {
      gameId: id, seat: 0, accountId, space: "4,0", good: "grain", hours: 3, idempotencyKey: randomUUID(),
    });
    await t.pass(id, 3 * HOUR - WAY);
    const wagons = (await t.view(id)).wagons.own.map((wagon) => [wagon.away ? wagon.destination : wagon.travel.destination, wagon.cargo] as const);
    assert.ok(wagons.some(([to, cargo]) => to === "0,0" && cargo.some((one) => one.good === "gold" && one.amount >= 9)));
    assert.ok(wagons.some(([to, cargo]) => to === "4,0" && cargo.some((one) => one.good === "grain")));
  });

  /** Guards Must 3: a destroyed Wagon claims nothing and its materials are gone; another can then be sent. */
  it("claims nothing with a lost Wagon, and lets another be sent", async () => {
    const id = await game();
    await t.raider(id, "3,0");
    const key = randomUUID();
    await claim(id, "4,0", 0, key);
    await t.pass(id, WAY);
    assert.equal(await owner(id, "4,0"), null);
    const view = await t.view(id);
    assert.deepEqual(view.wagons.own, []);
    assert.equal(view.losses[0]?.kind, "wagon");
    assert.deepEqual(await goods(id), [40, 20]);
    assert.equal(view.units.builders.length, 1);
    assert.equal((await preview(id)).onItsWay, false);
    await claim(id, "4,0", 0, key);
    assert.deepEqual((await t.view(id)).wagons.own, [], "the old key sends nothing");
    assert.deepEqual(await goods(id), [40, 20]);
    await claim(id);
    assert.deepEqual(await goods(id), [10, 10]);
  });

  /** Guards Must 6 and one Wagon a town (designer): a second is refused, one to the other outer town is not. */
  it("refuses a second Wagon to the same town while one is on its way", async () => {
    const id = await game();
    const both = await Promise.allSettled([claim(id), claim(id)]);
    assert.deepEqual(both.map((one) => one.status).sort(), ["fulfilled", "rejected"]);
    await assert.rejects(claim(id), refusal(409, "wagon_on_its_way"));
    assert.equal((await preview(id)).onItsWay, true);
    assert.equal((await preview(id, "0,-2")).onItsWay, false);
    assert.deepEqual(await goods(id), [40, 20]);
    await claim(id, "0,-2");
    assert.equal((await t.view(id)).wagons.own.length, 2);
  });

  /** Guards a repeated command: the same key sends one Wagon and charges once. */
  it("sends one Wagon for a repeated key", async () => {
    const id = await game();
    const key = randomUUID();
    assert.deepEqual(await claim(id, "4,0", 0, key), await claim(id, "4,0", 0, key.toUpperCase()));
    assert.equal((await t.view(id)).wagons.own.length, 1);
    assert.deepEqual(await goods(id), [40, 20]);
    await assert.rejects(claim(id, "4,0", 0, "not-a-uuid"), refusal(400, "bad_request"));
  });

  /** Guards Must 4: only a town reserved for the seat, and only one it does not own; one answer for the rest. */
  it("refuses a town that is not the seat's to claim", async () => {
    const id = await game();
    for (const space of ["6,1", "8,0", "1,1", "0,0", "10,0", "nowhere", "a\u0000b"]) {
      await assert.rejects(claim(id, space), refusal(400, "not_reserved_for_you"), space);
      await assert.rejects(preview(id, space), refusal(400, "not_reserved_for_you"), space);
    }
    await assert.rejects(claim(id, "2,0"), refusal(409, "already_claimed"));
    await claim(id);
    await t.pass(id, WAY);
    await assert.rejects(claim(id), refusal(409, "already_claimed"));
    await assert.rejects(preview(id), refusal(409, "already_claimed"));
    await assert.rejects(claim(id, "4,0", 1), refusal(400, "not_reserved_for_you"));
    assert.deepEqual(await goods(id), [40, 20]);
  });

  /** Guards the Wagon itself: even without the command's checks, no claim goes to a town not reserved for the seat. */
  it("sends no claim Wagon to a town not reserved for the seat", async () => {
    const id = await game();
    for (const to of ["6,1", "8,0", "2,0", "1,1"]) {
      await assert.rejects(
        runCommand<null>(t.world, id, async ({ client, game: running, map, now }) => {
          const moment = { gameId: id, config: running.config, map, now, schedule: (): Promise<void> => Promise.resolve() };
          await sendWagon(client, moment, { id: randomUUID(), seat: 0, from: "0,0", to, cargo: [], claim: true });
          return { value: null, changed: true };
        }),
        refusal(400, "not_your_place"),
        to,
      );
    }
  });

  /** Guards a claim Wagon turned home: it brings its materials back and makes no town of the hold. */
  it("claims nothing once a claim Wagon is turned home", async () => {
    const id = await game();
    await claim(id);
    await t.pass(id, 2 * HOP);
    const wagonId = (await t.view(id)).wagons.own[0]?.id ?? "";
    await runCommand<null>(t.world, id, async ({ client, game: running, map, now }) => {
      const schedule = (kind: string, at: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, at, payload);
      await turnHome(client, { gameId: id, config: running.config, map, now, schedule }, wagonId);
      return { value: null, changed: true };
    });
    await t.pass(id, WAY);
    const view = await t.view(id);
    assert.deepEqual(view.wagons.own, []);
    assert.deepEqual(view.towns.map((town) => town.space), ["2,0"]);
    assert.equal(view.units.builders.length, 1);
    assert.deepEqual(await goods(id), [70, 30]);
  });

  /** Guards Must 1's materials: without all of them nothing is taken and the key stays unused. */
  it("refuses a claim the supply cannot pay, taking nothing", async () => {
    const id = await game();
    await qaSetSupply(t.world, id, 0, "wood", 29);
    const key = randomUUID();
    await assert.rejects(claim(id, "4,0", 0, key), refusal(409, "cannot_afford"));
    assert.deepEqual(await goods(id), [29, 30]);
    assert.deepEqual((await t.view(id)).wagons.own, []);
    await qaSetSupply(t.world, id, 0, "wood", 30);
    await claim(id, "4,0", 0, key);
    assert.deepEqual(await goods(id), [0, 20]);
  });

  /** Guards a frozen seat sending nothing, and its Wagon already under way still claiming the town (designer). */
  it("lets a Wagon go on when its seat freezes, and takes no new one", async () => {
    const id = await game();
    await seatAlice(id);
    await claim(id);
    await qaKickSeat(t.world, id, 0);
    await assert.rejects(claim(id, "0,-2"), refusal(409, "seat_frozen"));
    await assert.rejects(preview(id, "0,-2"), refusal(409, "seat_frozen"));
    await t.pass(id, WAY);
    assert.equal(await owner(id, "4,0", 1), 0);
  });

  /** Guards a finished game taking no claim. */
  it("refuses a claim in a finished game", async () => {
    const id = await game();
    await t.db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
    await assert.rejects(claim(id), refusal(409, "game_finished"));
  });

  /** Guards what others are told: the claim at once, wherever their vision is, and nothing of the Wagon or the town. */
  it("tells another seat of a claimed town and nothing else", async () => {
    const id = await game();
    await claim(id);
    const during = await t.view(id, 1);
    assert.deepEqual(during.wagons, { own: [], others: [] });
    assert.equal(await owner(id, "4,0", 1), null);
    await t.pass(id, WAY);
    await qaStockTown(t.world, id, 0, "4,0", [{ good: "gold", amount: 8311 }]);
    assert.equal(await owner(id, "4,0", 1), 0);
    const after = await t.view(id, 1);
    assert.deepEqual(after.towns.map((town) => town.space), ["8,0"]);
    const rest = { ...after, map: undefined };
    for (const secret of ["\"4,0\"", "8311"]) {
      assert.ok(!JSON.stringify(rest).includes(secret), `the view of seat 1 holds ${secret}`);
    }
  });

  /** Guards the cost and the route the reserved seat is shown, which change nothing. */
  it("previews the cost and the route", async () => {
    const id = await game();
    assert.deepEqual(await preview(id), {
      space: "4,0",
      cost: [{ good: "food", amount: 10 }, { good: "wood", amount: 30 }],
      route: ["0,0", "1,0", "2,0", "3,0", "4,0"],
      onItsWay: false,
    });
    assert.deepEqual(await goods(id), [70, 30]);
    assert.deepEqual((await t.view(id)).wagons.own, []);
  });

  /** Guards the two routes: the seat comes from the account, and an account without one is answered as for no game. */
  it("serves both over HTTP to the account that holds the seat", async () => {
    const id = await game();
    const app = await buildApp({ config: testConfig(), pool: t.db.pool, wall: t.wall });
    try {
      const register = async (name: string): Promise<{ account_id: string; token: string }> =>
        (await app.inject({ method: "POST", url: "/accounts", payload: { name } })).json();
      const [alice, eve] = [await register("Alice"), await register("Eve")];
      await t.db.pool.query("UPDATE seats SET account_id = $2 WHERE game_id = $1 AND index = 0", [id, alice.account_id]);
      const url = `/games/${id}/towns/${encodeURIComponent("4,0")}/claim`;
      const as = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
      for (const method of ["GET", "POST"] as const) {
        const outside = await app.inject({
          method, url, headers: as(eve.token), ...(method === "POST" ? { payload: { idempotencyKey: randomUUID() } } : {}),
        });
        assert.equal(outside.statusCode, 404);
        assert.equal((await app.inject({ method, url })).statusCode, 401);
      }
      const shown = await app.inject({ method: "GET", url, headers: as(alice.token) });
      assert.equal(shown.statusCode, 200);
      assert.equal(shown.headers["cache-control"], "no-store");
      assert.equal((await app.inject({ method: "POST", url, headers: as(alice.token), payload: {} })).statusCode, 400);
      const sent = await app.inject({
        method: "POST", url, headers: as(alice.token), payload: { idempotencyKey: randomUUID(), seat: 1 },
      });
      assert.equal(sent.statusCode, 200);
      assert.deepEqual(sent.json(), { space: "4,0" });
      assert.equal((await t.view(id)).wagons.own.length, 1);
    } finally {
      await app.close();
    }
  });
});
