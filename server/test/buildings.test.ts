/**
 * Covers build sites and resource buildings (#506, design MH-25): who may build where, the materials a site gets and in
 * what order, building, what a finished building sends, removal, a lost Builder, what each seat is sent and the starting
 * farm. The map is a grid of hexes "q,r" with a road along r = 0. Seat 0 holds "0,0" with the towns "2,0" and "0,-2";
 * seat 1 holds "10,0" with the town "8,0". "3,-1" is a lake with fish, "5,-1" the capital. Builders and Wagons take 5
 * minutes a space; a building costs 10 wood (the quarry 15) and takes 6 hours with all of it there.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { LightMyRequestResponse } from "fastify";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { addBuild, previewBuild, removeBuilding, removeJob, resumeJob } from "../src/world/builders.ts";
import type { BuildingKind } from "../src/world/buildings.ts";
import { damageSpace } from "../src/world/damage.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { WorldMap } from "../src/world/game-map.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { setGoods } from "../src/world/goods.ts";
import { qaKickSeat, qaRemoveUnit } from "../src/world/qa.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand } from "../src/world/settle.ts";
import { sendWagon } from "../src/world/wagons.ts";
import type { OwnBuildingView, SeatView } from "../src/world/view.ts";
import { BuilderWorld, HOUR, MIN } from "./builder-helpers.ts";
import { storedMapOf, withTowns } from "./fixtures/map.ts";
import { testConfig } from "./helpers.ts";

const HOP = 5 * MIN;

const HEXES = Object.fromEntries(
  Array.from({ length: 13 }, (_, at) => at - 1).flatMap((q) =>
    [-2, -1, 0, 1, 2].map((r) => [`${String(q)},${String(r)}`, { q, r }]),
  ),
);
const ROADS = Array.from({ length: 10 }, (_, q) => [`${String(q)},0`, `${String(q + 1)},0`, 100] as const);
const GRID: StoredMap = {
  ...storedMapOf(HEXES, { "3,-1": "lake" }, ROADS, ["0,0", "10,0"]),
  market: "5,-1",
  capital: ["5,-1"],
  deposits: { "3,-1": "fish", "0,2": "timber", "4,-2": "stone", "2,-2": "ore", "3,1": "gold", "5,0": "timber" },
};
const MAP = withTowns(GRID, [["2,0", "0,-2"], ["8,0"]]);

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

describe("build sites and resource buildings", () => {
  const t = new BuilderWorld({ wagon_seconds_per_hop: 300, supply_start_wood: 40 });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (ruleset: Partial<Ruleset> = {}, options: Partial<CreateGameOptions> = {}): Promise<string> =>
    t.game(ruleset, { map: MAP, ...options });
  const actor = (id: string, seat = 0): { gameId: string; seat: number; accountId: typeof NO_PLAYER } =>
    ({ gameId: id, seat, accountId: NO_PLAYER });
  const add = async (id: string, space: string, building: BuildingKind, seat = 0): Promise<string> =>
    (await addBuild(t.world, { ...actor(id, seat), space, building, idempotencyKey: randomUUID() })).jobId;
  const preview = (id: string, space: string, building: string, seat = 0): ReturnType<typeof previewBuild> =>
    previewBuild(t.world, { ...actor(id, seat), space, building });
  const site = async (id: string, space: string, seat = 0): Promise<OwnBuildingView> => {
    const found = (await t.view(id, seat)).buildings.own.find((one) => one.space === space);
    assert.ok(found, `no own building on ${space}`);
    return found;
  };
  const wood = (view: SeatView): number => view.supply.find((entry) => entry.good === "wood")?.amount ?? 0;
  const arrived = async (id: string, space: string): Promise<number> => (await site(id, space)).arrived?.[0]?.amount ?? 0;
  const setWood = async (id: string, amount: number): Promise<void> => {
    const client = await t.db.pool.connect();
    try {
      await setGoods(client, id, { kind: "hold", id: "0,0" }, "wood", amount);
    } finally {
      client.release();
    }
  };

  /** Guards Must 1: each kind goes on its own source only, and each refusal of a place. */
  it("lets a seat build only on the right source, in its own reach", async () => {
    const id = await game();
    const cases: [string, string, number, string][] = [
      ["5,-1", "farm", 409, "cannot_build_here"],
      ["0,0", "farm", 409, "cannot_build_here"],
      ["2,0", "farm", 409, "cannot_build_here"],
      ["8,0", "farm", 409, "cannot_build_here"],
      ["0,2", "farm", 409, "wrong_source"],
      ["3,-1", "farm", 409, "wrong_source"],
      ["1,1", "lumber_camp", 409, "wrong_source"],
      ["0,2", "quarry", 409, "wrong_source"],
      // Next to the hold, not to a town.
      ["0,1", "farm", 409, "not_next_to_town"],
      // Next to the other seat's town.
      ["7,0", "farm", 409, "not_next_to_town"],
      // 3 spaces from a town of each seat.
      ["5,0", "lumber_camp", 409, "contested_space"],
      ["nowhere", "farm", 400, "unknown_space"],
      ["1,1", "castle", 400, "bad_request"],
    ];
    for (const [space, building, status, code] of cases) {
      await assert.rejects(preview(id, space, building), refusal(status, code), `${building} on ${space}`);
      await assert.rejects(
        addBuild(t.world, { ...actor(id), space, building, idempotencyKey: randomUUID() }),
        refusal(status, code),
        `${building} on ${space}`,
      );
    }
    await assert.rejects(preview(id, "0,2", "lumber_camp", 1), refusal(409, "out_of_range"));
    for (const [space, building] of [
      ["1,1", "farm"], ["1,0", "farm"], ["0,2", "lumber_camp"], ["4,-2", "quarry"], ["2,-2", "mine"], ["3,1", "gold_mine"],
      ["3,-1", "fishery"],
    ] as const) {
      assert.equal((await preview(id, space, building)).building, building);
    }
    assert.deepEqual(await t.jobs(id), [], "neither a refusal nor a preview adds anything");
  });

  /** Guards a farm space next to two seats' towns going to nobody. */
  it("gives a farm space next to two seats' towns to neither", async () => {
    const id = await game({}, { map: withTowns(GRID, [["2,0"], ["8,0", "0,1"]]) });
    await assert.rejects(preview(id, "1,1", "farm"), refusal(409, "contested_space"));
    await assert.rejects(preview(id, "1,1", "farm", 1), refusal(409, "contested_space"));
  });

  /** Guards one building a space: what every seat sees refuses all, a site nobody has seen refuses only its owner. */
  it("is refused by another seat's building only once that is on the map", async () => {
    const id = await game();
    await t.db.pool.query(
      `INSERT INTO buildings (game_id, seat, kind, space, access) VALUES ($1, 1, 'farm', '1,1', '1,1')`,
      [id],
    );
    await preview(id, "1,1", "farm");
    await t.db.pool.query("UPDATE buildings SET revealed = true WHERE game_id = $1", [id]);
    await assert.rejects(preview(id, "1,1", "farm"), refusal(409, "space_taken"));
  });

  /** Guards Must 2, 3 and 7: the first Wagon beside the Builder, the site on the map when it arrives, and the building. */
  it("takes materials out, shows the site on arrival, builds it and sends the Builder home", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    assert.equal(wood(await t.view(id)), 30);
    assert.equal((await site(id, "1,1")).onMap, false);
    assert.deepEqual((await t.view(id, 1)).buildings.others, []);
    await assert.rejects(preview(id, "1,1", "farm"), refusal(409, "already_queued"));
    await t.pass(id, 2 * HOP);
    assert.equal(await arrived(id, "1,1"), 10);
    assert.equal((await site(id, "1,1")).onMap, true);
    assert.deepEqual((await t.view(id, 1)).buildings.others, [{ seat: 0, space: "1,1", kind: "farm", built: false }]);
    assert.equal((await t.builder(id)).state, "working");
    await t.pass(id, 6 * HOUR - MIN);
    assert.equal((await site(id, "1,1")).built, false);
    assert.equal((await site(id, "1,1")).progress?.finishesAt, 2 * HOP + 6 * HOUR);
    await t.pass(id, MIN);
    const built = await site(id, "1,1");
    assert.deepEqual(
      [built.built, built.arrived, built.makes, built.progress],
      [true, undefined, { good: "grain", amount: 2 }, undefined],
    );
    assert.deepEqual(await t.jobs(id), []);
    await t.pass(id, 2 * HOP);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards a robbed site (#507): what a raid took is missing again, so the next 3-hour check sends it from the hold. */
  it("sends a site again what a raid took", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await t.pass(id, 2 * HOP);
    await runCommand(t.world, id, async ({ client, game: found, map, now }) => {
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      await damageSpace(client, { gameId: id, config: found.config, map, now, schedule }, "1,1");
      return { value: undefined, changed: true };
    });
    assert.deepEqual([await arrived(id, "1,1"), wood(await t.view(id))], [7, 30]);
    await t.pass(id, 3 * HOUR);
    assert.deepEqual([await arrived(id, "1,1"), wood(await t.view(id))], [10, 27]);
  });

  /** Guards Must 2 and 3: the Builder goes with nothing, builds only the share that is there, and each 3-hour check brings more. */
  it("builds up to the share of the materials there, and checks every 3 hours from setting off", async () => {
    const id = await game({}, { townClock: true });
    await setWood(id, 0);
    await t.pass(id, HOUR);
    await add(id, "1,1", "farm");
    await t.pass(id, 2 * HOP);
    assert.equal((await t.builder(id)).state, "working");
    assert.equal((await site(id, "1,1")).progress?.capMs, 0);
    await setWood(id, 5);
    // The towns' moment at 3 hours brings a site nothing: its own check is at 4.
    await t.pass(id, 3 * HOUR - 2 * HOP - MIN);
    assert.equal(wood(await t.view(id)), 5);
    await t.pass(id, HOUR);
    assert.equal(wood(await t.view(id)), 0);
    await t.pass(id, MIN);
    await t.pass(id, 2 * HOP);
    assert.equal(await arrived(id, "1,1"), 5);
    await t.pass(id, 3 * HOUR - 4 * HOP);
    const half = (await site(id, "1,1")).progress;
    assert.deepEqual([half?.capMs, half?.finishesAt], [3 * HOUR, null]);
    await setWood(id, 5);
    await t.pass(id, 4 * HOUR);
    assert.equal((await site(id, "1,1")).built, false, "3 hours' work came with the second half");
    await t.pass(id, 2 * HOUR);
    assert.equal((await site(id, "1,1")).built, true);
  });

  /** Guards progress staying when materials are taken (#507's theft, done by hand here): work stops, nothing is undone. */
  it("keeps what is built when materials are taken, and stops until they are back", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await setWood(id, 0);
    await t.pass(id, 2 * HOP + 4 * HOUR);
    // Any change of the game settles the work first; a damaged road far off is one.
    await t.damage(id, "9,0");
    await t.db.pool.query("UPDATE stores SET amount = 5 WHERE game_id = $1 AND place_kind = 'site'", [id]);
    await t.damage(id, "10,0");
    await t.pass(id, 4 * HOUR);
    const progress = (await site(id, "1,1")).progress;
    assert.deepEqual([progress?.workDoneMs, progress?.countingSince, progress?.capMs], [4 * HOUR, null, 3 * HOUR]);
    // The next check sends what was taken again, and the work goes on from where it stood.
    await setWood(id, 5);
    await t.pass(id, 3 * HOUR + 2 * HOP + 2 * HOUR);
    assert.equal((await site(id, "1,1")).built, true);
  });

  /** Guards Must 3 and designer answer 5: the site higher in the queue gets all it needs first, also when a lower one sets off. */
  it("leaves in the hold what a site higher in the queue still misses", async () => {
    const id = await game();
    await setWood(id, 0);
    await add(id, "1,1", "farm");
    await setWood(id, 12);
    await add(id, "1,0", "farm");
    assert.equal(wood(await t.view(id)), 10, "only what the higher one does not miss");
    await t.pass(id, 3 * HOUR);
    assert.equal(wood(await t.view(id)), 0);
    await t.pass(id, 2 * HOP);
    assert.equal(await arrived(id, "1,1"), 10);
    assert.equal(await arrived(id, "1,0"), 2);
  });

  /** Guards goods lost on the way counting as missing again. */
  it("sends again what was lost on the way", async () => {
    const id = await game();
    await add(id, "0,2", "lumber_camp");
    await t.pass(id, MIN);
    const raider = await t.raider(id, "0,1");
    await t.pass(id, HOP);
    assert.deepEqual((await t.view(id)).wagons.own, []);
    await qaRemoveUnit(t.world, id, raider);
    const [job] = await t.jobs(id);
    assert.ok(job?.paused, "the Builder was lost with it");
    await t.pass(id, 25 * HOUR);
    assert.equal(wood(await t.view(id)), 30, "no Wagon goes while the job is paused");
    await resumeJob(t.world, { ...actor(id), jobId: job.id });
    assert.equal(wood(await t.view(id)), 20);
    await t.pass(id, 2 * HOP);
    assert.equal(await arrived(id, "0,2"), 10);
  });

  /** Guards a job resumed after its Builder died at the site, which is on the map by then: the site is still its own. */
  it("finishes a site on the map once its job is resumed", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await t.pass(id, 2 * HOP + HOUR);
    assert.equal((await site(id, "1,1")).onMap, true);
    const raider = await t.raider(id, "1,1");
    await qaRemoveUnit(t.world, id, raider);
    const [job] = await t.jobs(id);
    assert.ok(job?.paused, "the Builder was lost at the site");
    await t.pass(id, 25 * HOUR);
    await resumeJob(t.world, { ...actor(id), jobId: job.id });
    assert.deepEqual((await t.jobs(id)).map((one) => [one.id, one.started, one.paused]), [[job.id, true, false]]);
    await t.pass(id, 7 * HOUR);
    assert.equal((await site(id, "1,1")).built, true);
    assert.deepEqual(await t.jobs(id), []);
  });

  /** Another seat's finished farm on the map, put there by hand: no map here lets two seats build on one space. */
  const theirs = async (id: string, space: string): Promise<void> => {
    await t.db.pool.query(
      `INSERT INTO buildings (game_id, seat, kind, space, access, built, revealed)
       VALUES ($1, 1, 'farm', $2, $2, true, true)`,
      [id, space],
    );
  };

  /** Guards one building a space: a Builder arriving second finds its site and job gone, and the materials come home. */
  it("demolishes an arriving site where another seat's building showed first", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await theirs(id, "1,1");
    await t.pass(id, 2 * HOP);
    const seen = await t.view(id);
    assert.deepEqual([seen.buildings.own, seen.builds], [[], []]);
    await t.pass(id, 4 * HOP);
    assert.equal(wood(await t.view(id)), 40);
  });

  /** Guards a waiting job being dropped, with nothing paid, when another seat's building has taken its space. */
  it("drops a waiting job whose space was taken meanwhile", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await add(id, "1,0", "farm");
    await add(id, "0,2", "lumber_camp");
    await theirs(id, "0,2");
    await t.pass(id, 8 * HOUR);
    const seen = await t.view(id);
    assert.deepEqual(seen.builds, []);
    assert.deepEqual(seen.buildings.own.map((one) => one.space).sort(), ["1,0", "1,1"]);
    assert.equal(wood(seen), 20);
  });

  /** Guards a Builder on a building job repairing nothing beside its site, while it builds or after (#530). */
  it("leaves neighbouring damage alone on a building job", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await t.pass(id, 2 * HOP);
    await t.damage(id, "1,0");
    await t.pass(id, HOUR);
    assert.equal((await t.builder(id)).repair, null);
    await t.pass(id, 10 * HOUR);
    assert.equal((await site(id, "1,1")).built, true);
    assert.equal((await t.builder(id)).state, "at_hold");
    assert.deepEqual(await t.damaged(id), ["1,0"]);
  });

  /** Guards a fishery whose bank is the hold: the materials need no Wagon, and the Builder builds at home. */
  it("builds a fishery from the hold itself", async () => {
    const map = withTowns(
      {
        ...storedMapOf(HEXES, { "1,-1": "lake" }, ROADS, ["0,0", "10,0"]),
        market: "5,-1",
        capital: ["5,-1"],
        deposits: { "1,-1": "fish" },
      },
      [["2,0", "0,-2"], ["8,0"]],
    );
    const id = await game({}, { map, townClock: true });
    assert.equal((await preview(id, "1,-1", "fishery")).access, "0,0");
    await add(id, "1,-1", "fishery");
    assert.equal(wood(await t.view(id)), 30);
    assert.equal(await arrived(id, "1,-1"), 10);
    assert.deepEqual((await t.view(id)).wagons.own, []);
    await t.pass(id, 6 * HOUR);
    assert.equal((await site(id, "1,-1")).built, true);
    await t.pass(id, 3 * HOUR);
    assert.ok((await t.view(id)).wagons.own.some((wagon) => wagon.cargo[0]?.good === "fish"));
  });

  /** Guards Must 9 and designer answer 5 of 2026-12-31: removing the job takes the site, turns the Wagon back and keeps the goods. */
  it("turns the Wagon back and brings the Builder home when a started job is removed", async () => {
    const id = await game();
    const jobId = await add(id, "0,2", "lumber_camp");
    await t.pass(id, HOP + MIN);
    await removeJob(t.world, { ...actor(id), jobId });
    let seen = await t.view(id);
    assert.deepEqual(seen.buildings.own, []);
    assert.equal(seen.wagons.own[0]?.travel?.destination, "0,0");
    await t.pass(id, HOP);
    seen = await t.view(id);
    assert.equal(wood(seen), 40);
    assert.deepEqual(seen.wagons.own, []);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /**
   * Guards removal: a site's materials come home by Wagon and only its owner may remove it; a finished building is
   * refused (#587) and stays.
   */
  it("removes an own site and no finished building, and nobody else's", async () => {
    const id = await game();
    await add(id, "1,1", "farm");
    await t.pass(id, 2 * HOP);
    const nothing = refusal(404, "building_not_found");
    await assert.rejects(removeBuilding(t.world, { ...actor(id, 1), space: "1,1" }), nothing);
    await assert.rejects(removeBuilding(t.world, { ...actor(id), space: "2,1" }), nothing);
    await removeBuilding(t.world, { ...actor(id), space: "1,1" });
    const seen = await t.view(id);
    assert.deepEqual([seen.buildings.own, seen.builds], [[], []]);
    assert.deepEqual(seen.wagons.own.map((wagon) => [wagon.travel?.destination, wagon.cargo]), [["0,0", [{ good: "wood", amount: 10 }]]]);
    assert.deepEqual((await t.view(id, 1)).buildings.others, []);
    await t.pass(id, 2 * HOP);
    assert.equal(wood(await t.view(id)), 40);

    await add(id, "1,0", "farm");
    await t.pass(id, 7 * HOUR);
    assert.equal((await site(id, "1,0")).built, true);
    await assert.rejects(removeBuilding(t.world, { ...actor(id), space: "1,0" }), refusal(409, "already_built"));
    await assert.rejects(removeBuilding(t.world, { ...actor(id, 1), space: "1,0" }), nothing);
    assert.deepEqual((await t.view(id)).buildings.own.map((one) => [one.space, one.built]), [["1,0", true]]);
    assert.deepEqual((await t.view(id)).wagons.own, []);
  });

  /** Guards a frozen seat adding and removing nothing, while what it started is built and goes on sending. */
  it("keeps a frozen seat's buildings going", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    assert.ok(account !== null);
    const { accountId } = account;
    const id = await game({}, { townClock: true, accountIds: [accountId] });
    await add(id, "1,1", "farm");
    await t.pass(id, HOP);
    await qaKickSeat(t.world, id, 0);
    await assert.rejects(add(id, "1,0", "farm"), refusal(409, "seat_frozen"));
    await assert.rejects(preview(id, "1,0", "farm"), refusal(409, "seat_frozen"));
    await assert.rejects(removeBuilding(t.world, { ...actor(id), space: "1,1" }), refusal(409, "seat_frozen"));
    // Built after 6 hours and 2 hops, and its first Wagon 3 hours on.
    await t.pass(id, 9 * HOUR + HOP + MIN);
    assert.equal((await site(id, "1,1")).built, true);
    assert.ok((await t.view(id)).wagons.own.some((wagon) => wagon.cargo[0]?.good === "grain"));
  });

  /** Guards #587 and #503: a building sends 3 hours after it is finished and every 3 hours after, raider or not. */
  it("sends its goods to the nearest town 3 hours after it is finished and every 3 hours after", async () => {
    const id = await game({}, { townClock: true });
    await add(id, "1,1", "farm");
    const finished = 2 * HOP + 6 * HOUR;
    const grain = async (): Promise<unknown[]> =>
      (await t.view(id)).wagons.own.filter((one) => one.cargo[0]?.good === "grain").map((one) => [one.cargo, one.travel?.destination]);
    const one = [[[{ good: "grain", amount: 2 }], "2,0"]];
    await t.pass(id, finished);
    assert.equal((await site(id, "1,1")).nextWagonAt, finished + 3 * HOUR);
    assert.deepEqual(await grain(), [], "nothing on being finished");
    // The towns' moment at 9 hours is not the building's.
    await t.pass(id, 3 * HOUR - MIN);
    assert.deepEqual(await grain(), []);
    await t.pass(id, MIN);
    assert.deepEqual(await grain(), one);
    assert.equal((await site(id, "1,1")).nextWagonAt, finished + 6 * HOUR);
    await t.pass(id, HOP + MIN);
    await t.raider(id, "1,1");
    await t.pass(id, 3 * HOUR - HOP - MIN);
    assert.deepEqual(await grain(), []);
    // The building's own space is in vision, so the lost Wagon is placed on it.
    assert.ok((await t.view(id)).losses.some((loss) => loss.kind === "wagon" && loss.space === "1,1"));
  });

  /** Guards Must 7 and 8 and designer answer 2: others get no cost or materials, and the owner no progress out of vision. */
  it("sends materials to the owner only, and progress only in vision", async () => {
    const id = await game();
    await add(id, "4,-2", "quarry");
    await t.pass(id, HOUR);
    const own = await site(id, "4,-2");
    assert.deepEqual(own.cost, [{ good: "wood", amount: 15 }]);
    assert.deepEqual(own.arrived, [{ good: "wood", amount: 15 }]);
    assert.equal(own.progress, null);
    assert.equal((await t.builder(id)).state, "away");
    {
      const seen = await t.view(id, 1);
      assert.deepEqual(seen.buildings.own, []);
      assert.deepEqual(seen.buildings.others, [{ seat: 0, space: "4,-2", kind: "quarry", built: false }]);
      assert.deepEqual(seen.builds, []);
    }
  });

  /** Guards Must 5 and designer answer 3: a fishery's bank is the one with the fastest trip from the hold, and is shown before. */
  it("shows the routes, and uses a fishery's fastest bank", async () => {
    const id = await game();
    const shown = await preview(id, "3,-1", "fishery");
    assert.deepEqual(
      { ...shown, materialsRoute: [shown.materialsRoute[0], shown.materialsRoute.at(-1)] },
      {
        space: "3,-1", building: "fishery", access: shown.access, cost: [{ good: "wood", amount: 10 }],
        makes: { good: "fish", amount: 2 }, materialsRoute: ["0,0", shown.access], town: "2,0",
        productRoute: shown.productRoute,
      },
    );
    assert.equal(shown.materialsRoute.length, 3, "2 spaces from the hold, not 3 or more");
    const map = new WorldMap(MAP);
    assert.ok(map.neighbours("3,-1").some(({ to }) => to === shown.access));
    assert.deepEqual([shown.productRoute[0], shown.productRoute.at(-1)], [shown.access, "2,0"]);
    await add(id, "3,-1", "fishery");
    await t.pass(id, 2 * HOP);
    const built = await site(id, "3,-1");
    assert.deepEqual([built.access, built.onMap, built.arrived], [shown.access, true, [{ good: "wood", amount: 10 }]]);
  });

  /** Guards rule 9 of the outline: every seat of a generated game, empty ones too, starts with one farm by its town. */
  it("starts every seat of a generated game with a farm next to a starting town", async () => {
    for (const [seed, seats] of [[1, 4], [2, 4], [3, 8]] as const) {
      const id = await createGame(t.db.pool, t.wall, { seed, seats, sandbox: true });
      const farms = await t.db.pool.query<{ seat: number; space: string; kind: string; built: boolean; town: string }>(
        "SELECT seat, space, kind, built, access AS town FROM buildings WHERE game_id = $1 ORDER BY seat",
        [id],
      );
      assert.deepEqual(farms.rows.map((row) => [row.seat, row.kind, row.built]), Array.from({ length: seats }, (_, seat) => [seat, "farm", true]));
      const towns = await t.db.pool.query<{ seat: number; space: string }>("SELECT seat, space FROM towns WHERE game_id = $1", [id]);
      for (const farm of farms.rows) {
        const [q, r] = farm.space.split(",").map(Number) as [number, number];
        assert.ok(towns.rows.some((town) => {
          const [tq, tr] = town.space.split(",").map(Number) as [number, number];
          return town.seat === farm.seat && Math.max(Math.abs(q - tq), Math.abs(r - tr), Math.abs(q + r - tq - tr)) === 1;
        }), `seed ${String(seed)}, seat ${String(farm.seat)}`);
      }
    }
    const fixture = await game();
    assert.deepEqual((await t.view(fixture)).buildings.own, []);
  });

  /** Guards the HTTP side: `building` adds a build, without it a repair, and the preview and removal act for the caller's seat. */
  it("builds, previews and removes over HTTP for the caller's own seat", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    const other = await createAccount(t.db.pool, "Bob", 10);
    assert.ok(account !== null && other !== null);
    const id = await game({}, { accountIds: [account.accountId, other.accountId] });
    const app = await buildApp({ config: testConfig(), pool: t.db.pool, wall: t.wall });
    const as = async (
      token: string,
      method: "GET" | "POST",
      url: string,
      payload?: Record<string, unknown>,
    ): Promise<LightMyRequestResponse> =>
      app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload === undefined ? {} : { payload }) });
    try {
      const shown = await as(account.token, "GET", `/games/${id}/builds/preview?space=1,1&building=farm&seat=1`);
      assert.equal(shown.statusCode, 200, shown.body);
      assert.equal(shown.json<{ access: string }>().access, "1,1");
      const bad = await as(account.token, "GET", `/games/${id}/builds/preview?space=1,1&space=1,0&building=farm`);
      assert.equal(bad.statusCode, 400);
      const key = randomUUID();
      const payload = { space: "1,1", building: "farm", idempotencyKey: key };
      const first = await as(account.token, "POST", `/games/${id}/builds`, payload);
      assert.equal(first.statusCode, 200, first.body);
      assert.deepEqual((await as(account.token, "POST", `/games/${id}/builds`, payload)).json(), first.json());
      assert.deepEqual((await t.jobs(id)).map((job) => [job.kind, job.building, job.space]), [["build", "farm", "1,1"]]);
      assert.equal((await as(other.token, "POST", `/games/${id}/buildings/1,1/remove`)).statusCode, 404);
      assert.equal((await as(account.token, "POST", `/games/${id}/buildings/1,1/remove`)).statusCode, 200);
      assert.deepEqual(await t.jobs(id), []);
    } finally {
      await app.close();
    }
  });
});

describe("a Wagon at a site", () => {
  const t = new BuilderWorld({ wagon_seconds_per_hop: 300 });
  beforeEach(() => t.open());
  afterEach(() => t.close());

  /** Guards the exemption a site gives: only its own seat's Wagons, and only where its Wagons stop. */
  it("goes only to and from the seat's own site, where it stops", async () => {
    const id = await t.game({}, { map: MAP });
    const made = await t.db.pool.query<{ id: string }>(
      `INSERT INTO buildings (game_id, seat, kind, space, access) VALUES ($1, 0, 'farm', '1,1', '1,1') RETURNING id`,
      [id],
    );
    const siteId = (made.rows[0] as { id: string }).id;
    const send = (seat: number, from: string, to: string, end: { siteId?: string; fromSiteId?: string }): Promise<null> =>
      runCommand<null>(t.world, id, async ({ client, game, map, now }) => {
        const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
          scheduleEvent(client, id, kind, dueAt, payload);
        await sendWagon(client, { gameId: id, config: game.config, map, now, schedule }, {
          id: randomUUID(), seat, from, to, cargo: [], ...end,
        });
        return { value: null, changed: true };
      });
    const foreign = refusal(400, "not_your_place");
    await assert.rejects(send(1, "10,0", "1,1", { siteId }), foreign);
    await assert.rejects(send(0, "0,0", "2,1", { siteId }), foreign);
    await assert.rejects(send(1, "1,1", "10,0", { fromSiteId: siteId }), foreign);
    await assert.rejects(send(0, "2,1", "0,0", { fromSiteId: siteId }), foreign);
    await assert.rejects(send(0, "0,0", "1,1", {}), foreign);
    await send(0, "0,0", "1,1", { siteId });
  });
});
