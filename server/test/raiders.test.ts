/**
 * Covers raiders (#415, design MH-06): when they appear and leave, where they may appear, what covers a space, that the
 * same rules key gives the same raiders, what the QA tools do with them, the sandbox switch, and that a hidden one shows
 * nowhere in a player's view.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { runCli } from "../src/qa-cli.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { coveredSpaces, raiderBan, spawnEnemy } from "../src/world/enemies.ts";
import type { CoverSources } from "../src/world/enemies.ts";
import { createGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { FULL_INTEL } from "../src/world/intel.ts";
import { qaRemoveUnit, qaSpawnUnit } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { DEFAULT_RULESET, RulesetError, resolveRuleset } from "../src/world/ruleset.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FIXTURE_MAP, FIXTURE_WORLD, SPACES, storedMapOf, worldOf } from "./fixtures/map.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;
const BATCH = 6 * HOUR;
const STAY = 72 * HOUR;
/** The fixture's spaces outside the King's land. */
/** Where a raider may appear: not the capital (`hub`) and not a seat's hold. */
const OPEN = SPACES.filter((space) => space !== "hub" && !space.endsWith("_hold"));

interface Stored {
  id: string;
  space: string;
  appeared_at: string;
  leaves_at: string;
}

describe("where a raider may appear (pure)", () => {
  /** Guards the places no raider ever appears: a seat's hold, the King's land, ground no unit can enter without a road, and a pocket no hold has a way to. */
  it("bans the King's land, impassable ground and pockets", () => {
    const map = worldOf(
      {
        home: { q: 0, r: 0 },
        lake: { q: 1, r: 0 },
        ford: { q: 0, r: 1 },
        cut: { q: 2, r: 0 },
      },
      { lake: "lake", ford: "river" },
      [["home", "ford", 100]],
      ["home"],
    );
    assert.equal(raiderBan(map, ["home"], "home"), "hold");
    assert.equal(raiderBan(map, ["home"], "lake"), "impassable_space");
    assert.equal(raiderBan(map, ["home"], "ford"), null, "a river with a road can be entered");
    assert.equal(raiderBan(map, ["home"], "cut"), "unreachable_space");
    assert.equal(raiderBan(FIXTURE_WORLD, ["A_hold"], "hub"), "kings_land");
  });
});

describe("what covers a space (pure)", () => {
  const soldier = (seat: number, space: string): CoverSources["units"][number] => ({
    seat, kind: "soldier", space, destination: null,
  });
  const full = (seat: number, space: string): CoverSources["intel"][number] => ({
    seat, space, level: FULL_INTEL, since: 0, rising: true,
  });
  const covered = (units: CoverSources["units"], intel: CoverSources["intel"]): string[] =>
    [...coveredSpaces({ map: FIXTURE_WORLD, config: DEFAULT_RULESET, now: 1000, units, intel })].sort();
  const everywhere = (seat: number): CoverSources["intel"] => SPACES.map((space) => full(seat, space));

  /** Guards the patrol's reach: a standing Soldier's own space and the ones beside it, and no farther. */
  it("covers a standing Soldier's space and those beside it, where its seat has full intel", () => {
    assert.deepEqual(covered([soldier(0, "a1")], everywhere(0)), ["A_hold", "a1", "a2"]);
    assert.deepEqual(covered([soldier(0, "a1")], [full(0, "a2")]), ["a2"]);
  });

  /** Guards the two-part rule: a patrol or intel alone covers nothing, nor does intel short of full. */
  it("needs both a patrol and full intel", () => {
    assert.deepEqual(covered([soldier(0, "a1")], []), []);
    assert.deepEqual(covered([], everywhere(0)), []);
    assert.deepEqual(covered([soldier(0, "a1")], [{ ...full(0, "a1"), level: FULL_INTEL - 1, since: 1000 }]), []);
  });

  /** Guards "one player": one seat's Soldier and another's Scouts do not cover a space together. */
  it("does not combine one player's Soldier with another's intel", () => {
    assert.deepEqual(covered([soldier(0, "a1")], everywhere(1)), []);
    assert.deepEqual(covered([soldier(0, "a1"), soldier(1, "b1")], [...everywhere(1)]), ["B_hold", "b1", "b2"]);
  });

  /** Guards who patrols: a travelling Soldier does not, and neither does a Scout or a Builder. */
  it("counts only standing Soldiers", () => {
    assert.deepEqual(covered([{ ...soldier(0, "a1"), destination: "hub" }], everywhere(0)), []);
    for (const kind of ["scout", "builder"]) {
      assert.deepEqual(covered([{ ...soldier(0, "a1"), kind }], everywhere(0)), [], kind);
    }
  });
});

describe("raider settings", () => {
  /** Guards the designer's numbers and the rule that keeps a leaving on a batch time: a stay that is not a whole number of batch intervals is refused. */
  it("are every 6 hours, one per player, for 3 days, and a stay is whole intervals", () => {
    const { raider_batch_hours, raiders_per_player_per_batch, raider_stay_hours } = DEFAULT_RULESET;
    assert.deepEqual([raider_batch_hours, raiders_per_player_per_batch, raider_stay_hours], [6, 1, 72]);
    assert.throws(() => resolveRuleset({ raider_stay_hours: 71 }), RulesetError);
    assert.throws(() => resolveRuleset({ raider_batch_hours: 5 }), RulesetError);
    assert.equal(resolveRuleset({ raider_batch_hours: 8 }).raider_batch_hours, 8);
  });
});

describe("raiders in a game", () => {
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

  const game = (options: Partial<CreateGameOptions> = {}): Promise<string> =>
    createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, sandbox: true, randomRaiders: true, ...options });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function raiders(id: string): Promise<Stored[]> {
    const rows = await db.pool.query<Stored>(
      "SELECT id, space, appeared_at, leaves_at FROM enemies WHERE game_id = $1 ORDER BY appeared_at, space",
      [id],
    );
    return rows.rows;
  }

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Guards the timing: nothing before 6 hours, then one raider per seat together, each on its own space outside the King's land, and the same again 6 hours later. */
  it("appear every 6 hours, one per seat, on different spaces", async () => {
    const id = await game();
    await pass(id, BATCH - 1);
    assert.deepEqual(await raiders(id), []);
    await pass(id, 1);
    const first = await raiders(id);
    assert.equal(first.length, 3, "every seat counts, though none has a player");
    assert.deepEqual(first.map((row) => Number(row.appeared_at)), [BATCH, BATCH, BATCH]);
    assert.equal(new Set(first.map((row) => row.space)).size, 3);
    assert.ok(first.every((row) => (OPEN as readonly string[]).includes(row.space)));
    await pass(id, BATCH);
    const second = await raiders(id);
    assert.equal(second.length, 5, "two more: that is every open space");
    assert.equal(new Set(second.map((row) => row.space)).size, 5, "no space holds two");
  });

  /** Guards the count's config and the frozen seats: with 2 per player a batch is twice the seats, frozen ones included. */
  it("counts every seat, frozen ones too, times the configured number", async () => {
    const id = await game({ seats: 2, ruleset: { raiders_per_player_per_batch: 2 } });
    await db.pool.query("UPDATE seats SET frozen_reason = 'qa' WHERE game_id = $1 AND index = 1", [id]);
    await pass(id, BATCH);
    assert.equal((await raiders(id)).length, 4);
  });

  /** Guards too few spaces: as many as fit appear, the rest are not owed, and batches go on. */
  it("fills only the spaces there are", async () => {
    const id = await game();
    const counts: number[] = [];
    for (let batch = 0; batch < 4; batch += 1) {
      await pass(id, BATCH);
      counts.push((await raiders(id)).length);
    }
    assert.deepEqual(counts, [3, 5, 5, 5]);
  });

  /** Guards the stay: a raider is there until 72 hours after it appeared, then gone, leaving nothing behind. */
  it("leave after 3 days", async () => {
    const id = await game();
    await pass(id, BATCH);
    const first = (await raiders(id)).map((row) => row.id);
    assert.deepEqual((await raiders(id)).map((row) => Number(row.leaves_at)), [BATCH + STAY, BATCH + STAY, BATCH + STAY]);
    await pass(id, STAY - 1);
    const before = (await raiders(id)).map((row) => row.id);
    assert.ok(first.every((one) => before.includes(one)));
    await pass(id, 1);
    const after = (await raiders(id)).map((row) => row.id);
    assert.ok(first.every((one) => !after.includes(one)));
    // The three spaces they freed, and no others, are filled again by the batch of the same instant.
    assert.equal(after.length, 5);
  });

  /** Guards the lazy settle: a month settled at once gives the same raiders as settling at every batch. */
  it("are the same however late the game is settled", async () => {
    const key = randomBytes(32);
    const [often, once] = [await game({ rulesKey: key }), await game({ rulesKey: key })];
    for (let batch = 0; batch < 20; batch += 1) {
      await pass(often, BATCH);
    }
    await settle(world, once);
    const places = async (id: string): Promise<string[]> =>
      (await raiders(id)).map((row) => `${row.appeared_at} ${row.space}`);
    assert.deepEqual(await places(once), await places(often));
  });

  /** Guards Must 7: the same rules key and events give the same raiders, and another key other ones. */
  it("follow from the rules key", async () => {
    const [key, other] = [randomBytes(32).fill(1), randomBytes(32).fill(2)];
    // One seat, so a batch is one raider and there are many ways to draw them.
    const ids = [];
    for (const rulesKey of [key, key, other]) {
      ids.push(await game({ seats: 1, rulesKey }));
    }
    const history: string[][] = [[], [], []];
    for (let batch = 0; batch < 6; batch += 1) {
      wall.advance(BATCH);
      for (const [index, id] of ids.entries()) {
        await settle(world, id);
        history[index]?.push((await raiders(id)).map((row) => row.space).join());
      }
    }
    assert.deepEqual(history[0], history[1]);
    assert.notDeepEqual(history[0], history[2]);
  });

  /** Guards cover in play: with one seat's Scout and Soldier standing together, no raider ever appears on what they cover, while every other space gets one sooner or later. */
  it("never appear on a covered space", async () => {
    const id = await game();
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a1" });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    const seen = new Set<string>();
    for (let batch = 0; batch < 60; batch += 1) {
      await pass(id, BATCH);
      for (const row of await raiders(id)) {
        seen.add(row.space);
      }
    }
    assert.deepEqual([...seen].sort(), ["b1", "b2", "c1"]);
  });

  /** Guards "another player's Scout does not count" in play: a Soldier of one seat beside another seat's Scout covers nothing. */
  it("appear where only different seats hold the patrol and the intel", async () => {
    const id = await game();
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a1" });
    await spawnUnit(world, { gameId: id, seat: 1, kind: "scout", space: "a1" });
    const seen = new Set<string>();
    for (let batch = 0; batch < 60; batch += 1) {
      await pass(id, BATCH);
      for (const row of await raiders(id)) {
        seen.add(row.space);
      }
    }
    assert.ok(["a1", "a2"].every((space) => seen.has(space)));
  });

  /** Guards Must 4: a raider nobody has intel on appears and leaves without changing any view beyond the revision, time and the roads its raids damage (#418), and the revision moves at batch times whether or not anything appeared. */
  it("show nowhere while hidden", async () => {
    const id = await game();
    const content = (seen: SeatView): unknown => ({
      ...seen,
      revision: 0,
      serverTime: 0,
      map: { ...seen.map, edges: seen.map.edges.map(({ from, to }) => ({ from, to })) },
    });
    const before = content(await view(id, 0));
    const revisions: number[] = [];
    // 3 batches fill the map, the 4th places nothing, and the run goes on past the first leavings.
    for (let batch = 0; batch < 14; batch += 1) {
      await pass(id, BATCH);
      const seen = await view(id, 0);
      assert.deepEqual(content(seen), before, `batch ${String(batch)}`);
      revisions.push(seen.revision);
    }
    const steps = revisions.slice(1).map((revision, index) => revision - (revisions[index] as number));
    assert.ok(steps.every((step) => step > 0 && step === steps[0]), `the revision moves by the same at every batch: ${steps.join()}`);
  });

  /** Guards the other side of Must 4: a raider on a space in the seat's vision and at its full intel is sent, as id and space. */
  it("are sent to a seat that has scouted them", async () => {
    const id = await game({ randomRaiders: false });
    const enemy = await spawnEnemy(world, { gameId: id, space: "a1" });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await pass(id, HOUR);
    assert.deepEqual((await view(id, 0)).units.enemies, [{ id: enemy, space: "a1" }]);
    assert.deepEqual((await view(id, 1)).units.enemies, []);
  });

  /** Guards Must 5: a QA raider may be put on a covered space (here one with no Soldier on it, so no fight starts), is in reveal-all, leaves after 3 days, and is refused the King's land, unknown and occupied spaces without using a random draw. */
  it("can be placed and removed by QA", async () => {
    // No raid within the stay: the one beside the covered space would take the raider there (#418).
    const id = await game({ randomRaiders: false, ruleset: { raid_interval_hours: 96 } });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "soldier", space: "a1" });
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await pass(id, HOUR);
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    assert.deepEqual((await loadRevealView(world, id)).enemies, [{ id: unitId, space: "a2" }]);
    const refused = (code: string) => (error: unknown): boolean => (error as { code?: string }).code === code;
    await assert.rejects(qaSpawnUnit(world, id, { kind: "enemy", space: "a2" }), refused("space_has_raider"));
    await assert.rejects(qaSpawnUnit(world, id, { kind: "enemy", space: "B_hold" }), refused("hold"));
    await assert.rejects(qaSpawnUnit(world, id, { kind: "enemy", space: "hub" }), refused("kings_land"));
    await assert.rejects(qaSpawnUnit(world, id, { kind: "enemy", space: "nowhere" }), refused("unknown_space"));
    const stored = await db.pool.query<{ rng_counter: string }>("SELECT rng_counter FROM games WHERE id = $1", [id]);
    assert.equal(Number(stored.rows[0]?.rng_counter), 0);
    await pass(id, STAY - 1);
    assert.equal((await raiders(id)).length, 1);
    await pass(id, 1);
    assert.deepEqual(await raiders(id), []);
  });

  /** Guards the spawn's own refusals: ground no unit can enter and a pocket no hold has a way to get no raider. */
  it("are not placed by QA where no unit can get", async () => {
    const map = storedMapOf(
      { home: { q: 0, r: 0 }, lake: { q: 1, r: 0 }, cut: { q: 2, r: 0 } },
      { lake: "lake" },
      [],
      ["home"],
    );
    const id = await game({ map, randomRaiders: false });
    for (const [space, code] of [["lake", "impassable_space"], ["cut", "unreachable_space"]] as const) {
      await assert.rejects(
        qaSpawnUnit(world, id, { kind: "enemy", space }),
        (error: unknown) => (error as { code?: string }).code === code,
        space,
      );
    }
    assert.deepEqual(await raiders(id), []);
  });

  /** Guards remove: a removed raider's leaving is cancelled with it, and its space is free again. */
  it("lose their leaving when removed", async () => {
    const id = await game({ randomRaiders: false });
    const { unitId } = await qaSpawnUnit(world, id, { kind: "enemy", space: "b1" });
    await qaRemoveUnit(world, id, unitId);
    const queued = await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'raider_leave'", [id]);
    assert.equal(queued.rowCount, 0);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "b1" });
    assert.equal((await raiders(id)).length, 1);
  });

  /** Guards the switch: off, nothing appears or is queued; only a sandbox game may have it off; a game on a generated map has raiders unless told otherwise. */
  it("can be turned off in a sandbox game only", async () => {
    const off = await game({ randomRaiders: false });
    await pass(off, 10 * BATCH);
    assert.deepEqual(await raiders(off), []);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE game_id = $1", [off])).rowCount, 0);
    await assert.rejects(game({ sandbox: false, randomRaiders: false }), RangeError);
    const real = await createGame(db.pool, wall, { seed: 1 });
    const queued = await db.pool.query<{ due_at: string }>(
      "SELECT due_at FROM events WHERE game_id = $1 AND kind = 'raider_batch'",
      [real],
    );
    assert.deepEqual(queued.rows.map((row) => Number(row.due_at)), [BATCH]);
  });

  /** Guards the route and the command-line flag: `raiders: false` and `--no-raiders` turn them off, a non-boolean is refused, and by default a QA game has them. */
  it("are turned off through the QA route and CLI", async () => {
    const token = "qa-token-0123456789-abcdef";
    const app: FastifyInstance = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: token, qaRateLimit: 1000 }), pool: db.pool, wall,
    });
    try {
      const account = (await app.inject({ method: "POST", url: "/accounts", payload: { name: "Alice" } })).json<{ account_id: string }>().account_id;
      const create = (body: object): Promise<LightMyRequestResponse> =>
        app.inject({ method: "POST", url: "/qa/games", headers: { "x-qa-token": token }, payload: { accountIds: [account], seed: 1, ...body } });
      const batches = async (response: LightMyRequestResponse): Promise<number | null> =>
        (await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'raider_batch'", [response.json<{ id: string }>().id])).rowCount;
      assert.equal(await batches(await create({})), 1);
      assert.equal(await batches(await create({ raiders: false })), 0);
      assert.equal((await create({ raiders: "no" })).statusCode, 400);
      let sent: unknown;
      await runCli(["create", account, "--no-raiders"], {
        env: { QA_URL: "http://localhost:1", QA_TOKEN: token },
        fetch: (_url, init) => {
          sent = JSON.parse(init.body ?? "null");
          return Promise.resolve({ status: 201, text: () => Promise.resolve("{}") });
        },
        out: () => undefined,
        err: () => undefined,
      });
      assert.deepEqual(sent, { accountIds: [account], raiders: false });
    } finally {
      await app.close();
    }
  });
});
