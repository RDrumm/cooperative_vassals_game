/**
 * Covers the fight rules of #572 (design MH-16): which penalties an attacker has where, the bonus of fighting
 * together, who counts as the attacker, and that the dice, the view and the combat log agree on what applies. Where a
 * test needs to know the dice, the hit chances, penalties and bonus are set to 0 or 100; the rules key is fixed.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { loadFightLog } from "../src/world/fight-log.ts";
import { fightModifiers, hitPoints } from "../src/world/fight-rules.ts";
import type { FightModifiers } from "../src/world/fight-rules.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaRaid, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { RunningFightView } from "../src/world/view.ts";
import { FIXTURE_MAP, FIXTURE_WORLD, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, NO_FIGHT_MODIFIERS, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { WorldMap } from "../src/world/game-map.ts";

const HOUR = 3_600_000;
const HOP = 300_000;

describe("what applies to a fight", () => {
  // "a1" is open, "a2" rough; with these towns, "a1" and "c1" (rough) are towns. "A_hold" is a hold on open ground.
  const map = new WorldMap(withTowns(FIXTURE_MAP, [["a1", "c1"]]));
  const at = (space: string, seats: number[] = [0]): FightModifiers =>
    fightModifiers(DEFAULT_RULESET, map, space, "soldiers", seats);
  const town = { kind: "town", points: 1 } as const;
  const rough = { kind: "rough", points: 1 } as const;

  /** Guards the attacker's penalties: none in the open, -1 rough, -1 town, -2 hold, and rough and town add up. */
  it("takes the penalties of the space, added up", () => {
    assert.deepEqual(at("hub").penalties, []);
    assert.deepEqual(at("a2").penalties, [rough]);
    assert.deepEqual(at("a1").penalties, [town]);
    assert.deepEqual(at("c1").penalties, [rough, town]);
    assert.deepEqual(at("A_hold").penalties, [{ kind: "hold", points: 2 }]);
  });

  /** Guards the towns that count: every town space, also an unclaimed outer town (designer, 2026-12-31). */
  it("counts an unclaimed town", () => {
    const outer = new WorldMap({
      ...FIXTURE_MAP,
      domains: FIXTURE_MAP.domains.map((domain) => ({ ...domain, towns: [], outerTowns: ["hub"] })),
    });
    assert.deepEqual(fightModifiers(DEFAULT_RULESET, outer, "hub", "soldiers", [0]).penalties, [town]);
    assert.deepEqual(fightModifiers(DEFAULT_RULESET, FIXTURE_WORLD, "hub", "soldiers", [0]).penalties, []);
  });

  /** Guards the bonus: +2 with Soldiers of two players, one of the second being enough, and none for one player's many. */
  it("gives the bonus only when two players take part", () => {
    assert.equal(at("hub", [0, 0, 0]).bonus, 0);
    assert.equal(at("hub", [0, 0, 1]).bonus, 2);
    assert.equal(at("hub", []).bonus, 0);
  });

  /** Guards the hit chances: only the attacker pays, only Soldiers get the bonus, and a raider into a hold cannot hit. */
  it("turns a chance into die points", () => {
    const { soldier_hit_percent: soldiers, raider_hit_percent: raider } = DEFAULT_RULESET;
    const attacked = fightModifiers(DEFAULT_RULESET, map, "c1", "soldiers", [0, 1]);
    assert.equal(hitPoints(soldiers, "soldiers", attacked), 4);
    assert.equal(hitPoints(raider, "enemies", attacked), 2);
    const attacking = fightModifiers(DEFAULT_RULESET, map, "A_hold", "enemies", [0]);
    assert.equal(hitPoints(soldiers, "soldiers", attacking), 4);
    assert.equal(hitPoints(raider, "enemies", attacking), 0);
    assert.equal(hitPoints(10, "enemies", attacking), 0, "never below none");
    assert.equal(hitPoints(100, "soldiers", { attacker: "enemies", penalties: [], bonus: 2 }), 10, "never above all");
  });
});

describe("fights under the rules", () => {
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

  /** Nobody hits unless a test says so, so a fight runs on. */
  const game = (ruleset: Partial<Ruleset> = {}): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox: true,
      randomRaiders: false,
      rulesKey: Buffer.alloc(32, 7),
      ruleset: {
        ...FLAT_GROUND,
        ...NO_FIGHT_MODIFIERS,
        soldier_hit_percent: 0,
        raider_hit_percent: 0,
        ...ruleset,
      },
    });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  const soldier = (id: string, seat: number, space: string): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "soldier", space });
  const raider = async (id: string, space: string): Promise<string> =>
    (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;

  async function running(id: string, seat = 0): Promise<RunningFightView[]> {
    const view = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(view !== null);
    return view.fights;
  }

  async function attackers(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ attacker: string }>("SELECT attacker FROM fights WHERE game_id = $1", [id]);
    return rows.rows.map((row) => row.attacker);
  }

  /** Guards a Soldier that walks onto a raider it knows of: the Soldiers attack. */
  it("make the Soldier that enters the attacker", async () => {
    const id = await game();
    await raider(id, "a1");
    // A Scout keeps the intel full while the Soldier walks.
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await pass(id, HOUR);
    const unitId = await soldier(id, 0, "a2");
    await setUnitDestination(world, { gameId: id, unitId, destination: "a1" });
    await pass(id, HOP);
    assert.deepEqual(await attackers(id), ["soldiers"]);
  });

  /** Guards the arrival time of a walk: a Soldier that is older than the raider but walks onto it after it came attacks. */
  it("make an older Soldier that walks onto a newer raider the attacker", async () => {
    const id = await game();
    const unitId = await soldier(id, 0, "a2");
    await pass(id, HOUR);
    await raider(id, "a1");
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await pass(id, HOUR);
    await setUnitDestination(world, { gameId: id, unitId, destination: "a1" });
    await pass(id, HOP);
    assert.deepEqual(await attackers(id), ["soldiers"]);
  });

  /** Guards "whoever came last" with several Soldiers: one there before the raider and one after makes the Soldiers last. */
  it("take the latest Soldier's arrival", async () => {
    const id = await game();
    await soldier(id, 0, "a1");
    await pass(id, HOUR);
    await raider(id, "a1");
    const later = await soldier(id, 0, "a2");
    await pass(id, HOUR);
    await setUnitDestination(world, { gameId: id, unitId: later, destination: "a1" });
    await pass(id, HOP);
    assert.deepEqual(await attackers(id), []);
    await qaSetIntel(world, id, 0, "a1", 100);
    assert.deepEqual(await attackers(id), ["soldiers"]);
  });

  /**
   * Guards Soldiers retaking their own town or hold: they enter, so they attack and pay its penalty (designer,
   * 2026-12-31, #572). A raider is put on the hold directly, as it only gets there by a raid.
   */
  it("make Soldiers that retake their own town or hold pay its penalty", async () => {
    for (const [space, penalty] of [
      ["a1", { kind: "town", points: 1 }],
      ["A_hold", { kind: "hold", points: 2 }],
    ] as const) {
      const id = await createGame(db.pool, wall, {
        map: withTowns(FIXTURE_MAP, [["a1"]]),
        seed: 1,
        sandbox: true,
        randomRaiders: false,
        rulesKey: Buffer.alloc(32, 7),
        ruleset: { ...FLAT_GROUND, soldier_hit_percent: 0, raider_hit_percent: 0 },
      });
      const unitId = await soldier(id, 0, "a2");
      await raider(id, "a1");
      await db.pool.query("UPDATE enemies SET space = $2 WHERE game_id = $1", [id, space]);
      await pass(id, HOUR);
      await setUnitDestination(world, { gameId: id, unitId, destination: space });
      await pass(id, 2 * HOUR);
      await qaSetIntel(world, id, 0, space, 100);
      assert.deepEqual(await running(id), [{ space, attacker: "soldiers", penalties: [penalty], bonus: 0 }], space);
    }
  });

  /** Guards a raider that appears where a Soldier stands: it came last, so it attacks once intel starts the fight. */
  it("make a raider that came last the attacker", async () => {
    const id = await game();
    await soldier(id, 0, "a1");
    await pass(id, HOUR);
    await raider(id, "a1");
    await qaSetIntel(world, id, 0, "a1", 100);
    assert.deepEqual(await attackers(id), ["enemies"]);
  });

  /** Guards a fight nobody entered at its start: the Soldier walked onto an unknown raider, so it is the one that came last. */
  it("make a Soldier that came last the attacker when intel starts the fight", async () => {
    const id = await game();
    await raider(id, "a1");
    const unitId = await soldier(id, 0, "a2");
    await pass(id, HOUR);
    await setUnitDestination(world, { gameId: id, unitId, destination: "a1" });
    await pass(id, HOP + HOUR);
    assert.deepEqual(await attackers(id), []);
    await qaSetIntel(world, id, 0, "a1", 100);
    assert.deepEqual(await attackers(id), ["soldiers"]);
  });

  /**
   * Guards a raid stopped by a patrol: the raider is the attacker, and into a hold it can never hit, so the Soldier
   * stands unhurt while the fight runs.
   */
  it("make an intercepted raider the attacker", async () => {
    const id = await game({ raider_hit_percent: 20, attack_hold_penalty_percent: 20, raider_health: 100 });
    await soldier(id, 0, "A_hold");
    const raiderId = await raider(id, "a1");
    await qaSetIntel(world, id, 0, "a1", 100);
    const raided = await qaRaid(world, id, raiderId);
    assert.equal(raided.raid.movedTo, "A_hold");
    assert.deepEqual(await attackers(id), ["enemies"]);
    await pass(id, 20 * HOUR);
    const view = await loadView(world, id, 0, NO_PLAYER);
    assert.deepEqual(view?.fights, [
      { space: "A_hold", attacker: "enemies", penalties: [{ kind: "hold", points: 2 }], bonus: 0 },
    ]);
    assert.equal(view.units.own.find((unit) => unit.kind === "soldier" && unit.space === "A_hold")?.health, 2);
  });

  /** Guards joining and the view: a second player's Soldier leaves the side that attacks as it was and brings the bonus, which every seat that sees the space is told. */
  it("keep the sides when a Soldier joins and show what applies", async () => {
    const id = await game({ attack_rough_penalty_percent: 10, shared_fight_bonus_percent: 20 });
    await soldier(id, 0, "a2");
    await pass(id, HOUR);
    await raider(id, "a2");
    await qaSetIntel(world, id, 0, "a2", 100);
    const rough = { space: "a2", attacker: "enemies", penalties: [{ kind: "rough", points: 1 }] };
    assert.deepEqual(await running(id), [{ ...rough, bonus: 0 }]);
    const joiner = await soldier(id, 1, "hub");
    await setUnitDestination(world, { gameId: id, unitId: joiner, destination: "a2" });
    await pass(id, HOP);
    assert.deepEqual(await running(id), [{ ...rough, bonus: 2 }]);
    assert.deepEqual(await running(id, 1), [{ ...rough, bonus: 2 }]);
    // Seat 2 cannot see the space.
    assert.deepEqual(await running(id, 2), []);
  });

  /** Guards the dice taking the attacker's penalty and the defender's full chance, round by round. */
  it("roll the attacker's penalty", async () => {
    const id = await game({
      soldier_hit_percent: 100,
      raider_hit_percent: 100,
      attack_rough_penalty_percent: 100,
      soldier_health: 3,
      raider_health: 3,
    });
    await soldier(id, 0, "a2");
    await pass(id, HOUR);
    await raider(id, "a2");
    await qaSetIntel(world, id, 0, "a2", 100);
    await pass(id, 2 * HOUR);
    const rows = await db.pool.query<{ outcome: { soldierHits: number; struck: string | null } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'fight_round' ORDER BY due_at, sequence",
      [id],
    );
    // The raider attacks in rough ground and never hits; the Soldier defends and always does.
    assert.deepEqual(
      rows.rows.map(({ outcome }) => [outcome.soldierHits, outcome.struck]),
      [[1, null], [1, null]],
    );
  });

  /** Guards the bonus in the dice and the log: it counts while both players' Soldiers stand and ends when one's last falls, and each past round notes it. */
  it("end the bonus when a player's last Soldier falls", async () => {
    const id = await game({
      raider_hit_percent: 100,
      shared_fight_bonus_percent: 100,
      soldier_health: 1,
      raider_health: 100,
    });
    await soldier(id, 0, "a1");
    await soldier(id, 1, "a1");
    await pass(id, HOUR);
    await raider(id, "a1");
    await qaSetIntel(world, id, 0, "a1", 100);
    await pass(id, 2 * HOUR);
    // One Soldier fell in the first round, so the other rolled the second alone and missed; then it fell too.
    const logs = await Promise.all([0, 1].map((seat) => loadFightLog(world, id, seat, NO_PLAYER)));
    const rounds = logs.flatMap((log) => log.fights.flatMap((fight) => fight.rounds));
    const noted = rounds.map(({ at, hits, bonus, attacker, penalties }) => ({ at, hits, bonus, attacker, penalties }));
    const shared = { at: 2 * HOUR, hits: 1, bonus: 10, attacker: "enemies", penalties: [] };
    assert.deepEqual(noted.filter((round) => round.at === 2 * HOUR), [shared, shared]);
    assert.deepEqual(noted.filter((round) => round.at === 3 * HOUR), [{ ...shared, at: 3 * HOUR, hits: 0, bonus: 0 }]);
  });
});
