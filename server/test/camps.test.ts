/**
 * Covers raider camps and ruins (#573, design MH-06): which raider becomes a camp and when, where a camp may form, how a
 * camp grows from the raiders it turns away, what ruins do, the settings, the QA tools, and that no player is sent
 * anything about them.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { HELP, runCli } from "../src/qa-cli.ts";
import { campMayForm, campsDue, formCamps, keptClear, loadCamps } from "../src/world/camps.ts";
import type { Camp } from "../src/world/camps.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { RAIDER_BATCH, raiderHandlers, spawnEnemy } from "../src/world/enemies.ts";
import { createGame, loadGame } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { loadMap } from "../src/world/game-map.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import type { Hex } from "../src/world/mapgen.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { FULL_INTEL } from "../src/world/intel.ts";
import { qaCamps, qaMakeCamp, qaRuinCamp, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import type { RandomSource } from "../src/world/rng.ts";
import { DEFAULT_RULESET, RulesetError, resolveRuleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { createTown } from "../src/world/town-store.ts";
import { loadView } from "../src/world/view.ts";
import { discMap } from "./fixtures/disc-map.ts";
import { storedMapOf, worldOf } from "./fixtures/map.ts";
import { createTestDatabase, testConfig, withoutTownNames } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;
const BATCH = 6 * HOUR;
/** So far apart that no camp forms by itself in a test. */
const NO_CAMPS = { camp_interval_hours: 1_000_000 };

/** The hold `h` and `s01` to `s<length>` in a straight line from it, so a space's number is its distance. */
const lineHexes = (length: number): Record<string, Hex> =>
  Object.fromEntries<Hex>([
    ["h", { q: 0, r: 0 }],
    ...Array.from({ length }, (_, i): [string, Hex] => [`s${String(i + 1).padStart(2, "0")}`, { q: i + 1, r: 0 }]),
  ]);
const line = (length: number): StoredMap => storedMapOf(lineHexes(length), {}, [], ["h"]);

/** A random source that returns the given draws in turn and records what each was out of. */
function scripted(draws: readonly number[]): RandomSource & { bounds: number[] } {
  const left = [...draws];
  const bounds: number[] = [];
  return {
    bounds,
    nextInt(bound: number): number {
      bounds.push(bound);
      const draw = left.shift();
      assert.ok(draw !== undefined && draw < bound, `draw ${String(draw)} of ${String(bound)}`);
      return draw;
    },
    nextFloat: () => assert.fail("no float is drawn"),
  };
}

const refused = (code: string) => (error: unknown): boolean => (error as { code?: string }).code === code;

describe("where and when camps may form (pure)", () => {
  const map = worldOf(lineHexes(12), {}, [], ["h"]);
  const camp = (space: string, ruined = false): Camp => ({ id: space, space, trolls: 0, warriors: 0, ruined });
  const open = (ground: { towns?: string[]; camps?: Camp[] }, config = DEFAULT_RULESET): string[] =>
    map.spaces.filter((space) =>
      campMayForm(map, config, { holds: ["h"], towns: ground.towns ?? [], camps: ground.camps ?? [] }, space),
    );
  const numbers = (spaces: string[]): number[] => spaces.map((space) => Number(space.slice(1)));

  /** Guards the spacing: nothing within 3 of a hold, an owned town, a camp or ruins, and 4 away is far enough. */
  it("keeps 3 spaces from holds, owned towns, camps and ruins", () => {
    assert.deepEqual(numbers(open({})), [4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepEqual(numbers(open({ towns: ["s08"] })), [4, 12]);
    assert.deepEqual(numbers(open({ camps: [camp("s08")] })), [4, 12]);
    assert.deepEqual(numbers(open({ camps: [camp("s08", true)] })), [4, 12]);
    assert.equal(keptClear(map, DEFAULT_RULESET, [camp("s08")], "s11"), true);
    assert.equal(keptClear(map, DEFAULT_RULESET, [camp("s08")], "s12"), false);
  });

  /** Guards that the distance around ruins is its own setting, apart from the camp's. */
  it("keeps the ruin distance apart from the camp distance", () => {
    const config = { ...DEFAULT_RULESET, ruin_range_hexes: 1 };
    assert.deepEqual(numbers(open({ camps: [camp("s08", true)] }, config)), [4, 5, 6, 10, 11, 12]);
    assert.deepEqual(numbers(open({ camps: [camp("s08")] }, config)), [4, 12]);
  });

  /** Guards the rhythm: one camp every 2 days for 4 players, one a day for 8, and an even spread for other counts. */
  it("come one every 2 days for every 4 players", () => {
    const due = (seats: number, batches: number): number[] =>
      Array.from({ length: batches }, (_, i) => i + 1).flatMap((batch) =>
        Array<number>(campsDue(DEFAULT_RULESET, seats, batch * BATCH)).fill(batch),
      );
    assert.deepEqual(due(4, 24), [8, 16, 24]);
    assert.deepEqual(due(8, 12), [4, 8, 12]);
    assert.deepEqual(due(6, 16), [6, 11, 16]);
  });

  /** Guards the new settings' placeholders and limits. */
  it("have settings", () => {
    const config = DEFAULT_RULESET;
    assert.deepEqual(
      [config.camp_interval_hours, config.camp_interval_players, config.camp_range_hexes, config.ruin_range_hexes],
      [48, 4, 3, 3],
    );
    assert.deepEqual([config.camp_max_units, config.camp_trolls, config.camp_rough_weight], [10, 2, 3]);
    assert.equal(resolveRuleset({ camp_trolls: 0 }).camp_trolls, 0);
    for (const bad of [{ camp_range_hexes: 0 }, { ruin_range_hexes: 11 }, { camp_max_units: 0 }, { camp_rough_weight: 0 }]) {
      assert.throws(() => resolveRuleset(bad), RulesetError, JSON.stringify(bad));
    }
  });
});

describe("camps in a game", () => {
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
    createGame(db.pool, wall, { map: line(16), seed: 1, sandbox: true, randomRaiders: false, ...options });

  async function inTransaction(
    id: string,
    rng: RandomSource,
    work: (context: Parameters<(typeof raiderHandlers)[string]>[0]) => unknown,
    now = 0,
  ): Promise<void> {
    const stored = await loadGame(db.pool, id);
    assert.ok(stored !== null);
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await work({
        gameId: id,
        config: stored.config,
        map: await loadMap(client, id),
        event: { id: "0", kind: RAIDER_BATCH, dueAt: 0, payload: {}, sequence: 0 },
        now,
        rng,
        client,
        schedule: () => Promise.resolve(),
      });
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  }

  /** Runs one raider batch with the given draws and returns what each was out of. */
  async function batch(id: string, draws: readonly number[]): Promise<number[]> {
    const rng = scripted(draws);
    // The time of a game's first batch.
    await inTransaction(id, rng, (context) => raiderHandlers[RAIDER_BATCH]?.(context), BATCH);
    return rng.bounds;
  }

  /** Forms the camps due with the given draws and returns what each was out of. */
  async function form(id: string, due: number, draws: readonly number[]): Promise<number[]> {
    const rng = scripted(draws);
    await inTransaction(id, rng, (context) => formCamps(context, due));
    return rng.bounds;
  }

  // Sorted here and below, as databases differ in how they sort names.
  const raiders = async (id: string): Promise<string[]> =>
    (await db.pool.query<{ space: string }>("SELECT space FROM enemies WHERE game_id = $1", [id])).rows
      .map((row) => row.space)
      .sort();
  const camps = async (id: string): Promise<[string, number, number, boolean][]> =>
    (await loadCamps(db.pool, id))
      .sort((a, b) => a.space.localeCompare(b.space))
      .map((camp) => [camp.space, camp.trolls, camp.warriors, camp.ruined]);
  const spawn = async (id: string, ...spaces: string[]): Promise<void> => {
    for (const space of spaces) {
      await spawnEnemy(world, { gameId: id, space });
    }
  };
  const make = (id: string, space: string, trolls = 0, warriors = 0): Promise<{ campId: string }> =>
    qaMakeCamp(world, id, { space, trolls, warriors });
  const clearRaiders = (id: string): Promise<unknown> => db.pool.query("DELETE FROM enemies WHERE game_id = $1", [id]);

  /** Guards Must 2 in play: on the rhythm a raider becomes an empty camp, and it, its raids and its leaving are gone. */
  it("form from a raider on the rhythm", async () => {
    const map = discMap(9, ["-9,0", "9,-9", "0,9"]);
    const id = await game({ map, randomRaiders: true });
    const count = async (): Promise<number> => (await loadCamps(db.pool, id)).length;
    // 3 seats: one camp every 64 hours, so the 11th batch.
    wall.advance(10 * BATCH);
    await settle(world, id);
    assert.equal(await count(), 0);
    wall.advance(BATCH);
    await settle(world, id);
    const [camp, ...others] = await loadCamps(db.pool, id);
    assert.ok(camp !== undefined && others.length === 0);
    assert.deepEqual([camp.trolls, camp.warriors, camp.ruined], [0, 0, false]);
    assert.ok(!(await raiders(id)).includes(camp.space));
    const orphans = await db.pool.query(
      `SELECT 1 FROM events ev WHERE ev.game_id = $1 AND ev.kind IN ('raider_raid', 'raider_leave')
         AND NOT EXISTS (SELECT 1 FROM enemies e WHERE e.game_id = ev.game_id AND e.id::text = ev.payload->>'enemyId')`,
      [id],
    );
    assert.equal(orphans.rowCount, 0);
  });

  /** Guards "unscouted": a raider any seat has at full intel never becomes a camp; short of full it may. */
  it("never form from a scouted raider", async () => {
    const id = await game();
    await spawn(id, "s06", "s12");
    await qaSetIntel(world, id, 0, "s06", 100);
    await qaSetIntel(world, id, 0, "s12", 99);
    assert.deepEqual(await form(id, 2, [0]), [1]);
    assert.deepEqual(await camps(id), [["s12", 0, 0, false]]);
    assert.deepEqual(await raiders(id), ["s06"]);
  });

  /** Guards "not fighting": a raider in a running fight never becomes a camp. */
  it("never form from a fighting raider", async () => {
    const id = await game();
    await spawn(id, "s06");
    await db.pool.query("INSERT INTO fights (game_id, space, attacker) VALUES ($1, 's06', 'enemies')", [id]);
    assert.deepEqual(await form(id, 1, []), []);
    assert.deepEqual(await camps(id), []);
  });

  /** Guards the places: none forms near a hold or owned town; with no place nothing forms, and it is not owed. */
  it("never form near a hold or an owned town, and are not owed", async () => {
    const map = line(16);
    map.domains = [{ seat: 0, hold: "h", towns: ["s09"], outerTowns: [], units: [] }];
    const id = await game({ map });
    await spawn(id, "s03", "s06", "s12");
    assert.deepEqual(await form(id, 1, []), []);
    assert.deepEqual(await camps(id), []);
    await spawn(id, "s13");
    assert.deepEqual(await form(id, 1, [0]), [1]);
    assert.deepEqual(await camps(id), [["s13", 0, 0, false]]);
  });

  /** Guards the draw: a raider on rough ground counts 3 times, and one camp keeps the next 4 spaces away. */
  it("draw rough ground 3 times as often", async () => {
    const map = storedMapOf(lineHexes(16), { s05: "forest" }, [], ["h"]);
    for (const [draw, chosen] of [[0, "s05"], [2, "s05"], [3, "s13"]] as const) {
      const id = await game({ map });
      await spawn(id, "s05", "s13");
      assert.deepEqual(await form(id, 1, [draw]), [4]);
      assert.deepEqual(await camps(id), [[chosen, 0, 0, false]], String(draw));
    }
    const id = await game({ map });
    await spawn(id, "s05", "s08", "s13");
    // The first takes s05, which puts s08 out; the second can only take s13.
    assert.deepEqual(await form(id, 3, [0, 0]), [5, 1]);
    assert.deepEqual(await raiders(id), ["s08"]);
  });

  /** Guards Must 4: a pick near a camp gives it a unit, and the raider goes outside every range instead. */
  it("turn raiders away and grow", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    await make(id, "s06");
    // s05 is near the camp; of s01, s02 and s10 to s16, the third is s10.
    assert.deepEqual(await batch(id, [4, 2]), [16, 9]);
    assert.deepEqual(await camps(id), [["s06", 1, 0, false]]);
    assert.deepEqual(await raiders(id), ["s10"]);
  });

  /** Guards Must 5: trolls first up to two, then warriors, never more than 10, and a killed troll is replaced next. */
  it("gain two trolls, then warriors, up to 10", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    await make(id, "s06");
    const seen: string[] = [];
    for (let pick = 0; pick < 11; pick += 1) {
      await clearRaiders(id);
      await batch(id, [4, 0]);
      const [camp] = await loadCamps(db.pool, id);
      seen.push(`${String(camp?.trolls)}+${String(camp?.warriors)}`);
      assert.equal((await raiders(id)).length, 1, "the raider is still placed");
    }
    assert.deepEqual(seen, ["1+0", "2+0", "2+1", "2+2", "2+3", "2+4", "2+5", "2+6", "2+7", "2+8", "2+8"]);

    const other = await game({ ruleset: NO_CAMPS });
    await make(other, "s06", 1, 3);
    await batch(other, [4, 0]);
    assert.deepEqual(await camps(other), [["s06", 2, 3, false]]);
  });

  /** Guards which of two camps grows: the nearest with room, a random one of equally near ones, and only one. */
  it("grow the nearest camp with room", async () => {
    const id = await game({ ruleset: { ...NO_CAMPS, camp_max_units: 2 } });
    await make(id, "s05");
    await make(id, "s11");
    // s07 is 2 from s05 and 4 from s11; s09 is 2 from s11.
    await batch(id, [6, 0]);
    assert.deepEqual(await camps(id), [["s05", 1, 0, false], ["s11", 0, 0, false]]);
    await clearRaiders(id);
    // s08 is 3 from both: the second draw of three picks the camp.
    assert.deepEqual((await batch(id, [7, 1, 0])).length, 3);
    assert.deepEqual(await camps(id), [["s05", 1, 0, false], ["s11", 1, 0, false]]);
    await db.pool.query("UPDATE camps SET trolls = 2 WHERE game_id = $1 AND space = 's05'", [id]);
    await clearRaiders(id);
    await batch(id, [7, 0]);
    assert.deepEqual(await camps(id), [["s05", 2, 0, false], ["s11", 2, 0, false]]);
    await clearRaiders(id);
    // Both full: no unit, and the raider still goes elsewhere.
    await batch(id, [7, 0]);
    assert.deepEqual(await camps(id), [["s05", 2, 0, false], ["s11", 2, 0, false]]);
    assert.deepEqual(await raiders(id), ["s01"]);
  });

  /** Guards the nearest camp growing when a farther one is in range too, with no draw between them. */
  it("grow the nearer of two camps in range", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    await make(id, "s05");
    await make(id, "s09");
    // s08 is 3 from s05 and 1 from s09: only the space and the turned-away raider's new one are drawn.
    assert.equal((await batch(id, [7, 0])).length, 2);
    assert.deepEqual(await camps(id), [["s05", 0, 0, false], ["s09", 1, 0, false]]);
  });

  /** Guards that a tie between camps is drawn in the map's order, not in the order the database sorts their names. */
  it("draw a tie between camps in the map's order", async () => {
    const map = storedMapOf(Object.fromEntries(Object.entries(lineHexes(16)).reverse()), {}, [], ["h"]);
    const id = await game({ map, ruleset: NO_CAMPS });
    await make(id, "s05");
    await make(id, "s11");
    // The map lists s11 before s05, so the second of the two is s05. s08 is 3 from both.
    await batch(id, [8, 1, 0]);
    assert.deepEqual(await camps(id), [["s05", 1, 0, false], ["s11", 0, 0, false]]);
  });

  /** Guards "one raider adds at most one unit": the second pick never lands in a range, and with none outside no raider appears. */
  it("place the turned-away raider outside every range or nowhere", async () => {
    const id = await game({ map: line(7), ruleset: { ...NO_CAMPS, raiders_per_player_per_batch: 3 } });
    await make(id, "s04");
    // All 7 spaces are within 3 of the camp: three picks, three units, no raider, one draw each.
    assert.deepEqual(await batch(id, [0, 0, 0]), [7, 6, 5]);
    assert.deepEqual(await camps(id), [["s04", 2, 1, false]]);
    assert.deepEqual(await raiders(id), []);
  });

  /** Guards Must 6: ruins turn raiders away without feeding any camp out of range, and stay ruins. */
  it("are kept clear as ruins, which feed nothing", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    const ruins = await make(id, "s05", 2, 4);
    await qaRuinCamp(world, id, ruins.campId);
    await make(id, "s13");
    assert.deepEqual(await camps(id), [["s05", 0, 0, true], ["s13", 0, 0, false]]);
    // s04 is near the ruins only; outside both ranges are s01 and s09.
    assert.deepEqual(await batch(id, [3, 1]), [16, 2]);
    assert.deepEqual(await camps(id), [["s05", 0, 0, true], ["s13", 0, 0, false]]);
    assert.deepEqual(await raiders(id), ["s09"]);
    await assert.rejects(spawnEnemy(world, { gameId: id, space: "s03" }), refused("near_camp_or_ruins"));
    // A raid can take a raider into a range, and it forms no camp there.
    await db.pool.query("UPDATE enemies SET space = 's08' WHERE game_id = $1", [id]);
    assert.deepEqual(await form(id, 1, []), [], "no camp near ruins or a camp");
  });

  /** Guards the designer's answer: a pick near both ruins and a camp still gives the camp its unit. */
  it("still feed a camp from a pick that is also near ruins", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    const ruins = await make(id, "s05");
    await qaRuinCamp(world, id, ruins.campId);
    await make(id, "s10");
    // s08 is 3 from the ruins and 2 from the camp.
    await batch(id, [7, 0]);
    assert.deepEqual(await camps(id), [["s05", 0, 0, true], ["s10", 1, 0, false]]);
  });

  /** Guards that a camp stays when a town is claimed beside it, and goes on growing. */
  it("stay when a town is claimed beside them", async () => {
    const id = await game({ ruleset: NO_CAMPS });
    await make(id, "s06");
    await inTransaction(id, scripted([]), ({ client, config }) => createTown(client, config, id, 0, "s07"));
    await batch(id, [4, 0]);
    assert.deepEqual(await camps(id), [["s06", 1, 0, false]]);
  });

  /** Guards Must 7: a QA camp and its ruins change no seat's view and no reveal, and no view names them. */
  it("are in no view", async () => {
    const id = await game();
    await spawn(id, "s15");
    await qaSpawnUnit(world, id, { kind: "scout", seat: 0, space: "s06" });
    await qaSetIntel(world, id, 0, "s06", 100);
    const seen = async (): Promise<string> => {
      const view = await loadView(world, id, 0, NO_PLAYER);
      assert.ok(view !== null);
      const reveal = await loadRevealView(world, id);
      return JSON.stringify([{ ...withoutTownNames(view), revision: 0, serverTime: 0 }, { ...reveal, revision: 0, serverTime: 0 }]);
    };
    const before = await seen();
    const { campId } = await make(id, "s06", 2, 5);
    assert.equal(await seen(), before);
    await qaRuinCamp(world, id, campId);
    assert.equal(await seen(), before);
    assert.ok(!before.includes(campId) && !/camp|ruin|troll/i.test(before));
  });

  /**
   * Guards Must 7 where a leak would show: a seat with vision and full intel on camps the batch formed is sent the same
   * as when those camps are deleted from the same game.
   */
  it("are not shown to a seat that scouts them", async () => {
    const map = discMap(9, ["-9,0", "9,-9", "0,9"]);
    const id = await game({ map, randomRaiders: true, ruleset: { raid_interval_hours: 96 } });
    wall.advance(24 * BATCH);
    await settle(world, id);
    const formed = await loadCamps(db.pool, id);
    assert.equal(formed.length, 2);
    for (const { space } of formed) {
      await qaSpawnUnit(world, id, { kind: "scout", seat: 0, space });
      await qaSetIntel(world, id, 0, space, 100);
    }
    const seen = async (): Promise<unknown[]> => {
      const view = await loadView(world, id, 0, NO_PLAYER);
      assert.ok(view !== null);
      for (const { space } of formed) {
        assert.equal(view.intel.find((entry) => entry.space === space)?.level, FULL_INTEL, space);
      }
      const reveal = await loadRevealView(world, id);
      return [{ ...view, revision: 0, serverTime: 0 }, { ...reveal, revision: 0, serverTime: 0 }];
    };
    const withCamps = await seen();
    await db.pool.query("DELETE FROM camps WHERE game_id = $1", [id]);
    assert.deepEqual(await seen(), withCamps);
  });

  /**
   * Guards Must 7 against a twin game with no camps, both settled hourly: forming moves no revision, sends nothing and
   * queues no event of a new kind or between the batch times.
   */
  it("move no revision when they form", async () => {
    const map = discMap(9, ["-9,0", "9,-9", "0,9"]);
    const options = { map, randomRaiders: true, rulesKey: Buffer.alloc(32, 3) };
    const raidsOff = { raid_interval_hours: 96 };
    const [with_, without] = [
      await game({ ...options, ruleset: raidsOff }),
      await game({ ...options, ruleset: { ...raidsOff, ...NO_CAMPS } }),
    ];
    for (let hour = 1; hour <= 24 * 6; hour += 1) {
      wall.advance(HOUR);
      const [a, b] = [await settle(world, with_), await settle(world, without)];
      assert.equal(a.revision, b.revision, `hour ${String(hour)}`);
    }
    const offBatch = await db.pool.query(
      `SELECT kind, due_at FROM (SELECT game_id, kind, due_at FROM events UNION ALL SELECT game_id, kind, due_at FROM event_log) e
       WHERE game_id = $1 AND due_at % $2 <> 0`,
      [with_, BATCH],
    );
    assert.deepEqual(offBatch.rows, []);
    assert.equal((await loadCamps(db.pool, with_)).length, 2);
    assert.equal((await loadCamps(db.pool, without)).length, 0);
    const kinds = async (id: string): Promise<unknown[]> =>
      (await db.pool.query<{ kind: string }>("SELECT DISTINCT kind FROM events WHERE game_id = $1 ORDER BY kind", [id])).rows;
    assert.deepEqual(await kinds(with_), await kinds(without));
    assert.equal((await db.pool.query("SELECT 1 FROM push_outbox")).rowCount, 0);
  });

  /** Guards Must 8's refusals: only sandbox games, only where a camp may form, within the unit limits, and only a standing camp becomes ruins. */
  it("are refused by QA where they may not be", async () => {
    const id = await game();
    await spawn(id, "s12");
    await assert.rejects(make(id, "s03"), refused("no_camp_here"));
    await assert.rejects(make(id, "h"), refused("no_camp_here"));
    await assert.rejects(make(id, "nowhere"), refused("unknown_space"));
    await assert.rejects(make(id, "s12"), refused("space_has_raider"));
    await assert.rejects(make(id, "s06", 3, 0), refused("invalid_camp"));
    await assert.rejects(make(id, "s06", 2, 9), refused("invalid_camp"));
    const { campId } = await make(id, "s06", 2, 8);
    await assert.rejects(make(id, "s09"), refused("no_camp_here"));
    await assert.rejects(qaSpawnUnit(world, id, { kind: "enemy", space: "s09" }), refused("near_camp_or_ruins"));
    await qaRuinCamp(world, id, campId);
    await assert.rejects(qaRuinCamp(world, id, campId), refused("camp_not_found"));
    await assert.rejects(qaRuinCamp(world, id, "nonsense"), refused("camp_not_found"));

    const real = await game({ sandbox: false, randomRaiders: true });
    await assert.rejects(make(real, "s06"), refused("not_sandbox"));
    await assert.rejects(qaCamps(world, real), refused("not_sandbox"));
    await assert.rejects(qaRuinCamp(world, real, campId), refused("not_sandbox"));
    // Another sandbox game's camp is not this one's.
    const other = await game();
    const theirs = await make(other, "s06");
    await assert.rejects(qaRuinCamp(world, id, theirs.campId), refused("camp_not_found"));
  });

  /** Guards Must 8: the command line makes, lists and ruins camps through the routes. */
  it("are made, listed and ruined from the command line", async () => {
    const token = "qa-token-0123456789-abcdef";
    const app: FastifyInstance = await buildApp({
      config: testConfig({ qaEnabled: true, qaToken: token, qaRateLimit: 1000 }), pool: db.pool, wall,
    });
    try {
      const id = await game();
      const qa = async (...argv: string[]): Promise<{ status: number; body: Record<string, unknown> }> => {
        let text = "";
        const status = await runCli(argv, {
          env: { QA_URL: "http://localhost:1", QA_TOKEN: token },
          fetch: async (url, init) => {
            const response = await app.inject({
              method: init.method as "GET" | "POST",
              url: url.replace("http://localhost:1", ""),
              headers: init.headers,
              ...(init.body === undefined ? {} : { payload: init.body }),
            });
            return { status: response.statusCode, text: (): Promise<string> => Promise.resolve(response.body) };
          },
          out: (line) => {
            text += line;
          },
          err: (line) => {
            text += line;
          },
        });
        return { status, body: JSON.parse(text) as Record<string, unknown> };
      };
      const made = await qa("camp", id, "s06", "1", "4");
      assert.equal(made.status, 0, JSON.stringify(made.body));
      const campId = made.body["campId"] as string;
      assert.equal((await qa("camp", id, "s12")).status, 0);
      assert.equal((await qa("ruin", id, campId)).status, 0);
      const listed = (await qa("camps", id)).body["camps"] as Camp[];
      assert.deepEqual(
        listed.map((camp) => [camp.space, camp.trolls, camp.warriors, camp.ruined]),
        [["s06", 0, 0, true], ["s12", 0, 0, false]],
      );
      assert.equal(listed[0]?.id, campId);
      assert.equal((await qa("camp", id, "s02")).status, 1);
      for (const name of ["camp", "camps", "ruin"]) {
        assert.ok(HELP.includes(`  ${name} <game>`), name);
      }
    } finally {
      await app.close();
    }
  });
});
