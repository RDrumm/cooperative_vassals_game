/**
 * Covers the combat log (#417): which rounds a seat is sent and what each says, when a fight joins its list and how
 * long it stays, and that nothing a seat was not shown gets in: no other seat's rolls or units, nothing from rounds
 * without a Soldier of its own, and nothing about a fight it only watched. Hit chances are set to 0 or 100 where a
 * test needs to know the dice; the rules key is fixed.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { loadFightLog } from "../src/world/fight-log.ts";
import type { FightLog, FightView } from "../src/world/fight-log.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaRemoveUnit, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase, testConfig, NO_FIGHT_MODIFIERS } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;

/** Nobody ever hits. */
const NO_HITS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 0 };
/** The Soldiers always hit and the raider never does. */
const SOLDIERS_WIN: Partial<Ruleset> = { soldier_hit_percent: 100, raider_hit_percent: 0 };
/** The raider always hits and the Soldiers never do. */
const RAIDER_WINS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 100 };

describe("combat log", () => {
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

  const game = (ruleset: Partial<Ruleset>, accountIds?: string[]): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      rulesKey: Buffer.alloc(32, 7),
      ruleset: { ...FLAT_GROUND, ...NO_FIGHT_MODIFIERS, ...ruleset },
      ...(accountIds === undefined ? {} : { accountIds }),
    });

  async function pass(id: string, hours: number): Promise<void> {
    wall.advance(hours * HOUR);
    await settle(world, id);
  }

  const log = (id: string, seat: number): Promise<FightLog> => loadFightLog(world, id, seat, NO_PLAYER);
  const fights = async (id: string, seat: number): Promise<FightView[]> => (await log(id, seat)).fights;

  const soldier = (id: string, seat: number): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "soldier", space: "a2" });

  /** A raider at "a2" where seat 0 has full intel: with a Soldier there, the fight has started when this returns. */
  async function raid(id: string): Promise<void> {
    await qaSetIntel(world, id, 0, "a2", 100);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
  }

  /** Guards the basic entry: listed only once the fight is over, with its place, times, result and the round. */
  it("lists a fight once it is over, with its rounds", async () => {
    const id = await game(SOLDIERS_WIN);
    await soldier(id, 0);
    await soldier(id, 0);
    await raid(id);
    assert.deepEqual(await fights(id, 0), []);
    await pass(id, 1);
    const [fight, ...rest] = await fights(id, 0);
    assert.equal(rest.length, 0);
    assert.ok(fight !== undefined);
    assert.deepEqual(
      { ...fight, id: "" },
      {
        id: "",
        space: "a2",
        startedAt: HOUR,
        endedAt: HOUR,
        raidersDestroyed: 1,
        soldiersLost: 0,
        soldiersWounded: 0,
        rounds: [{ at: HOUR, soldiers: 2, hits: 2, struck: null, raiderDestroyed: true, attacker: "soldiers", penalties: [], bonus: 0 }],
      },
    );
  });

  /** Guards the wounded and lost counts: a Soldier hit and alive is wounded, and counts only as lost once it falls. */
  it("counts the seat's wounded and lost Soldiers", async () => {
    const id = await game(RAIDER_WINS);
    const unit = await soldier(id, 0);
    await raid(id);
    await pass(id, 1);
    assert.deepEqual(await fights(id, 0), []);
    await qaRemoveUnit(world, id, unit);
    const [wounded] = await fights(id, 0);
    assert.deepEqual([wounded?.soldiersWounded, wounded?.soldiersLost, wounded?.raidersDestroyed], [1, 0, 0]);

    const second = await game(RAIDER_WINS);
    await soldier(second, 0);
    await raid(second);
    await pass(second, 2);
    const [lost] = await fights(second, 0);
    assert.deepEqual([lost?.soldiersWounded, lost?.soldiersLost, lost?.rounds.length], [0, 1, 2]);
    assert.deepEqual(lost?.rounds.map((round) => round.struck), [
      { seat: 0, destroyed: false },
      { seat: 0, destroyed: true },
    ]);
  });

  /** Guards a shared fight: each seat has only its own rolls, a late one nothing from before it joined (without intel), and another seat's Soldier is named by seat only, never by id. */
  it("gives each seat its own rolls and only the rounds it took part in", async () => {
    const id = await game(NO_HITS);
    const first = await soldier(id, 0);
    await raid(id);
    await pass(id, 1);
    const late = await soldier(id, 1);
    await pass(id, 1);
    await qaRemoveUnit(world, id, first);
    await qaRemoveUnit(world, id, late);
    assert.deepEqual((await fights(id, 0))[0]?.rounds.map((round) => [round.at, round.soldiers]), [
      [HOUR, 1],
      [2 * HOUR, 1],
    ]);
    assert.deepEqual((await fights(id, 1))[0]?.rounds.map((round) => [round.at, round.soldiers]), [[2 * HOUR, 1]]);
    assert.equal((await fights(id, 1))[0]?.startedAt, 2 * HOUR);
  });

  /** Guards another seat's Soldier being hit: the entry says whose and whether it fell, and carries no unit id of anybody. */
  it("names another seat's struck Soldier by seat only", async () => {
    const id = await game({ ...RAIDER_WINS, soldier_health: 1 });
    const units = [await soldier(id, 0), await soldier(id, 1)];
    await raid(id);
    await pass(id, 2);
    for (const seat of [0, 1]) {
      const seen = await log(id, seat);
      const text = JSON.stringify(seen);
      for (const unit of units) {
        assert.equal(text.includes(unit), false);
      }
      const rounds = seen.fights[0]?.rounds ?? [];
      assert.ok(rounds.every((round) => round.struck?.destroyed === true && round.soldiers === 1 && round.hits === 0));
      assert.equal(rounds.at(-1)?.struck?.seat, seat);
    }
  });

  /** Guards a seat that lost every Soldier while others fought on: its entry is there at once, ends at that round, and neither the later rounds nor the raider's end reach it, though its hold sees the space. */
  it("closes a seat's entry at its last round", async () => {
    const id = await game({ ...RAIDER_WINS, soldier_health: 1 });
    await soldier(id, 0);
    await soldier(id, 1);
    await soldier(id, 1);
    await soldier(id, 1);
    await raid(id);
    let out: FightView | undefined;
    let hour = 0;
    while (out === undefined) {
      hour += 1;
      await pass(id, 1);
      out = (await fights(id, 0))[0];
    }
    // The fixed key strikes seat 0 before seat 1's three are gone.
    assert.ok(hour < 4);
    assert.deepEqual([out.endedAt, out.rounds.length, out.soldiersLost], [hour * HOUR, hour, 1]);
    assert.deepEqual(await fights(id, 1), []);
    await pass(id, 6);
    assert.deepEqual(await fights(id, 0), [out]);
    assert.equal((await fights(id, 1))[0]?.endedAt, 4 * HOUR);
  });

  /** Guards coming back into a fight: the entry that was closed stays as it was and the return is a second one, without the rounds in between. */
  it("starts a second entry for a seat that comes back", async () => {
    const id = await game(NO_HITS);
    const first = await soldier(id, 0);
    const other = await soldier(id, 1);
    await raid(id);
    await pass(id, 1);
    await qaRemoveUnit(world, id, first);
    await pass(id, 1);
    const back = await soldier(id, 0);
    await pass(id, 1);
    assert.equal((await fights(id, 0)).length, 1);
    await qaRemoveUnit(world, id, back);
    await qaRemoveUnit(world, id, other);
    const mine = await fights(id, 0);
    assert.deepEqual(mine.map((fight) => fight.rounds.map((round) => round.at)), [[3 * HOUR], [HOUR]]);
    assert.notEqual(mine[0]?.id, mine[1]?.id);
  });

  /** Guards a seat that only watched: full intel on the space and a view of it give no entry. */
  it("lists nothing for a seat without a Soldier in the fight", async () => {
    const id = await game(SOLDIERS_WIN);
    await soldier(id, 0);
    await qaSetIntel(world, id, 1, "a2", 100);
    await raid(id);
    await pass(id, 1);
    assert.deepEqual(await fights(id, 1), []);
  });

  /** Guards retention: an entry is there until the configured hours after it ended, then left out, and its rows go when a later round is written. */
  it("keeps a fight for the configured hours", async () => {
    assert.equal(DEFAULT_RULESET.fight_log_hours, 168);
    const id = await game(SOLDIERS_WIN);
    await soldier(id, 0);
    await raid(id);
    await pass(id, 1);
    wall.advance(168 * HOUR - 1);
    assert.equal((await fights(id, 0)).length, 1);
    wall.advance(1);
    assert.deepEqual(await fights(id, 0), []);
    await qaSpawnUnit(world, id, { kind: "enemy", space: "a2" });
    await qaSetIntel(world, id, 0, "a2", 100);
    await pass(id, 1);
    const rows = await db.pool.query<{ round_at: string }>("SELECT round_at FROM fight_reports WHERE game_id = $1", [id]);
    assert.deepEqual(rows.rows.map((row) => Number(row.round_at)), [170 * HOUR]);

    const short = await game({ ...SOLDIERS_WIN, fight_log_hours: 2 });
    await soldier(short, 0);
    await raid(short);
    await pass(short, 1);
    wall.advance(2 * HOUR);
    assert.deepEqual(await fights(short, 0), []);
  });

  /** Guards the route: the caller gets its own seat's list and nobody else's, and it does not count as opening the game. */
  it("answers a member with their own seat's fights", async () => {
    const app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    try {
      const accounts: { account_id: string; token: string }[] = [];
      for (const name of ["Alice", "Bob"]) {
        const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
        accounts.push(response.json<{ account_id: string; token: string }>());
      }
      const id = await game(SOLDIERS_WIN, accounts.map((account) => account.account_id));
      await soldier(id, 0);
      await raid(id);
      wall.advance(HOUR);
      const opened = async (): Promise<unknown> =>
        (await db.pool.query("SELECT * FROM seats WHERE game_id = $1 ORDER BY index", [id])).rows;
      const before = await opened();
      const answers: FightLog[] = [];
      for (const account of accounts) {
        const response = await app.inject({
          method: "GET",
          url: `/games/${id}/fights`,
          headers: { authorization: `Bearer ${account.token}` },
        });
        assert.equal(response.statusCode, 200);
        assert.equal(response.headers["cache-control"], "no-store");
        answers.push(response.json<FightLog>());
      }
      assert.deepEqual(answers.map((answer) => [answer.seat, answer.fights.length]), [[0, 1], [1, 0]]);
      assert.deepEqual(await opened(), before);
    } finally {
      await app.close();
    }
  });

  /** Guards a seat that changes hands: the player who claims it reads its list, and the former holder, like an account that never had a seat and a game that does not exist, gets game_not_found. */
  it("gives the list to a seat's new holder and not its former one", async () => {
    const qaToken = "qa-token-0123456789-abcdef";
    const app = await buildApp({ config: testConfig({ qaEnabled: true, qaToken }), pool: db.pool, wall });
    try {
      const register = async (name: string): Promise<{ account_id: string; authorization: string }> => {
        const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
        const { account_id, token } = response.json<{ account_id: string; token: string }>();
        return { account_id, authorization: `Bearer ${token}` };
      };
      const alice = await register("Alice");
      const bob = await register("Bob");
      const carol = await register("Carol");
      const id = await game(SOLDIERS_WIN, [alice.account_id, bob.account_id]);
      await soldier(id, 0);
      await raid(id);
      await pass(id, 1);
      const get = async (url: string, authorization: string): Promise<{ status: number; body: unknown }> => {
        const response = await app.inject({ method: "GET", url, headers: { authorization } });
        return { status: response.statusCode, body: response.json<unknown>() };
      };
      const own = await get(`/games/${id}/fights`, alice.authorization);
      assert.equal((own.body as FightLog).fights.length, 1);

      const kicked = await app.inject({
        method: "POST",
        url: `/qa/games/${id}/seats/0/kick`,
        headers: { "x-qa-token": qaToken },
        payload: {},
      });
      assert.ok(kicked.statusCode < 300, kicked.body);
      const { inviteCode } = (await get(`/games/${id}/view`, bob.authorization)).body as { inviteCode: string };
      const claimed = await app.inject({
        method: "POST",
        url: "/claims",
        headers: { authorization: carol.authorization },
        payload: { code: inviteCode, idempotencyKey: randomUUID() },
      });
      assert.deepEqual(claimed.json<unknown>(), { gameId: id, seat: 0 });

      const inherited = await get(`/games/${id}/fights`, carol.authorization);
      assert.equal(inherited.status, 200);
      assert.deepEqual((inherited.body as FightLog).fights, (own.body as FightLog).fights);
      for (const [url, authorization] of [
        [`/games/${id}/fights`, alice.authorization],
        [`/games/${id}/fights`, (await register("Eve")).authorization],
        [`/games/${randomUUID()}/fights`, carol.authorization],
      ] as const) {
        const refused = await get(url, authorization);
        assert.equal(refused.status, 404, url);
        assert.equal((refused.body as { error: { code: string } }).error.code, "game_not_found", url);
      }
    } finally {
      await app.close();
    }
  });
});
