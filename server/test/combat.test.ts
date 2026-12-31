/**
 * Covers fights (#416, design MH-16): when one starts, how its rounds are rolled, who joins and who cannot leave, what
 * happens to orders, wounds, healing, losses and a raider whose stay ends, and what each seat may and may not see of
 * it. Hit chances are set to 0 or 100 where a test needs to know the dice; the rules key is fixed.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { sendOrder } from "../src/world/orders.ts";
import { qaOrder, qaRemoveUnit, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { DEFAULT_RULESET, RulesetError, resolveRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { setUnitDestination, spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { OwnUnitView, SeatView } from "../src/world/view.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";
import { FLAT_GROUND, NO_FIGHT_MODIFIERS, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

const HOUR = 3_600_000;
const HOP = 300_000;
const KEY = Buffer.alloc(32, 7);

/** Nobody ever hits, so a fight runs until a test ends it. */
const NO_HITS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 0 };
/** The Soldiers always hit and the raider never does. */
const SOLDIERS_WIN: Partial<Ruleset> = { soldier_hit_percent: 100, raider_hit_percent: 0 };
/** The raider always hits and the Soldiers never do. */
const RAIDER_WINS: Partial<Ruleset> = { soldier_hit_percent: 0, raider_hit_percent: 100 };

describe("fight settings", () => {
  /** Guards the designer's numbers (health 2 and 1, 4 and 2 in 10, one hour, upkeep once a day) and the ten-sided dice: a chance that is no whole number of sides is refused. */
  it("are the designer's, in steps of 10 percent", () => {
    const set = DEFAULT_RULESET;
    assert.deepEqual(
      [set.soldier_health, set.raider_health, set.soldier_hit_percent, set.raider_hit_percent],
      [2, 1, 40, 20],
    );
    assert.deepEqual(
      [
        set.attack_rough_penalty_percent,
        set.attack_town_penalty_percent,
        set.attack_hold_penalty_percent,
        set.shared_fight_bonus_percent,
      ],
      [10, 10, 20, 20],
    );
    assert.deepEqual([set.fight_round_hours, set.upkeep_interval_hours], [1, 24]);
    for (const key of [
      "soldier_hit_percent",
      "raider_hit_percent",
      "attack_rough_penalty_percent",
      "attack_town_penalty_percent",
      "attack_hold_penalty_percent",
      "shared_fight_bonus_percent",
    ] as const) {
      assert.throws(() => resolveRuleset({ [key]: 45 }), RulesetError, key);
      assert.throws(() => resolveRuleset({ [key]: 110 }), RulesetError, key);
      assert.equal(resolveRuleset({ [key]: 0 })[key], 0);
    }
  });
});

describe("fights", () => {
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

  const game = (ruleset: Partial<Ruleset> = {}, rulesKey: Buffer = KEY, randomRaiders = false): Promise<string> =>
    createGame(db.pool, wall, {
      map: FIXTURE_MAP,
      seed: 1,
      sandbox: true,
      randomRaiders,
      upkeep: true,
      rulesKey,
      ruleset: { ...FLAT_GROUND, ...NO_FIGHT_MODIFIERS, ...ruleset },
    });

  async function pass(id: string, ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, id);
  }

  async function view(id: string, seat: number): Promise<SeatView> {
    const seen = await loadView(world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  const soldier = (id: string, seat: number, space: string): Promise<string> =>
    spawnUnit(world, { gameId: id, seat, kind: "soldier", space });

  const raider = async (id: string, space: string): Promise<string> =>
    (await qaSpawnUnit(world, id, { kind: "enemy", space })).unitId;

  /** A raider at `space` and a Soldier of seat 0 with full intel on it: the fight has started when this returns. */
  async function fight(id: string, space = "a2"): Promise<{ soldierId: string; raiderId: string }> {
    const soldierId = await soldier(id, 0, space);
    const raiderId = await raider(id, space);
    await qaSetIntel(world, id, 0, space, 100);
    return { soldierId, raiderId };
  }

  async function mine(id: string, unitId: string, seat = 0): Promise<OwnUnitView | undefined> {
    return (await view(id, seat)).units.own.find((unit) => unit.id === unitId);
  }

  async function fights(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ space: string }>("SELECT space FROM fights WHERE game_id = $1", [id]);
    return rows.rows.map((row) => row.space);
  }

  async function raiderIds(id: string): Promise<string[]> {
    const rows = await db.pool.query<{ id: string }>("SELECT id FROM enemies WHERE game_id = $1", [id]);
    return rows.rows.map((row) => row.id);
  }

  async function rounds(id: string): Promise<{ soldierHits: number; struck: string | null }[]> {
    const rows = await db.pool.query<{ outcome: { soldierHits: number; struck: string | null } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'fight_round' ORDER BY due_at, sequence",
      [id],
    );
    return rows.rows.map((row) => row.outcome);
  }

  /** Guards the start's condition: no fight without full intel, with intel short of full or with only another seat's; one with the Soldier's own full intel. */
  it("start only with the Soldier's own seat at full intel", async () => {
    const id = await game(NO_HITS);
    await soldier(id, 0, "a2");
    await raider(id, "a2");
    await qaSetIntel(world, id, 0, "a2", 99);
    await qaSetIntel(world, id, 1, "a2", 100);
    assert.deepEqual(await fights(id), []);
    await qaSetIntel(world, id, 0, "a2", 100);
    assert.deepEqual(await fights(id), ["a2"]);
  });

  /** Guards intel reaching full while both are already there: the fight starts at that instant and not before, also with the game settled long after. */
  it("start when a Scout brings intel to full", async () => {
    const id = await game(NO_HITS);
    const unitId = await soldier(id, 0, "a1");
    await raider(id, "a1");
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await pass(id, HOUR - 1);
    assert.deepEqual(await fights(id), []);
    await pass(id, 1);
    assert.deepEqual(await fights(id), ["a1"]);
    assert.equal((await mine(id, unitId))?.fighting, true);
  });

  /** Guards an arrival on the way elsewhere: the Soldier is held there, keeps where it was going, and goes on once the raider is destroyed. */
  it("hold a passing Soldier until they are over", async () => {
    const id = await game(SOLDIERS_WIN);
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "hub" });
    await pass(id, 2 * HOUR);
    await raider(id, "a2");
    const unitId = await soldier(id, 0, "A_hold");
    await setUnitDestination(world, { gameId: id, unitId, destination: "b1" });
    await pass(id, 2 * HOP);
    const held = await mine(id, unitId);
    assert.deepEqual([held?.space, held?.travel, held?.heldDestination, held?.fighting], ["a2", null, "b1", true]);
    // The log says it was caught, not that it went on.
    const arrivals = await db.pool.query<{ outcome: { result: string } }>(
      "SELECT outcome FROM event_log WHERE game_id = $1 AND kind = 'unit_arrive' ORDER BY due_at, sequence",
      [id],
    );
    assert.deepEqual(arrivals.rows.map((row) => row.outcome.result), ["onward", "held"]);
    await pass(id, HOUR);
    const after = await mine(id, unitId);
    assert.deepEqual([after?.fighting, after?.heldDestination, after?.travel?.destination], [false, null, "b1"]);
    assert.deepEqual(await raiderIds(id), []);
    await pass(id, 3 * HOP);
    assert.equal((await mine(id, unitId))?.space, "b1");
  });

  /** Guards a Soldier that was setting off (still in the space it is leaving): a fight that starts there drops its step, which starts afresh afterwards. */
  it("hold a Soldier that was just setting off", async () => {
    const id = await game(SOLDIERS_WIN);
    const unitId = await soldier(id, 0, "a2");
    await raider(id, "a2");
    await setUnitDestination(world, { gameId: id, unitId, destination: "hub" });
    await qaSetIntel(world, id, 0, "a2", 100);
    const held = await mine(id, unitId);
    assert.deepEqual([held?.travel, held?.heldDestination], [null, "hub"]);
    assert.equal((await db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'unit_arrive'", [id])).rowCount, 0);
    await pass(id, HOUR);
    const after = await mine(id, unitId);
    assert.deepEqual([after?.space, after?.travel?.destination, after?.travel?.departedAt], ["a2", "hub", HOUR]);
  });

  /** Guards the first roll: nothing is rolled until one whole round has passed. */
  it("roll first after one full round", async () => {
    const id = await game(SOLDIERS_WIN);
    const { raiderId } = await fight(id);
    await pass(id, HOUR - 1);
    assert.deepEqual(await raiderIds(id), [raiderId]);
    await pass(id, 1);
    assert.deepEqual(await raiderIds(id), []);
    assert.deepEqual(await fights(id), []);
  });

  /** Guards a raider's damage adding up over the rounds: with health 2 it survives one hit and falls to the second, in a later round. */
  it("destroy a raider once its damage over the rounds reaches its health", async () => {
    const id = await game({ ...SOLDIERS_WIN, raider_health: 2 });
    const { raiderId } = await fight(id);
    await pass(id, HOUR);
    assert.deepEqual(await raiderIds(id), [raiderId]);
    await pass(id, HOUR);
    assert.deepEqual(await raiderIds(id), []);
    assert.deepEqual(await fights(id), []);
  });

  /** Guards that both sides roll before damage: both fall in the same round. */
  it("can destroy both sides in one round", async () => {
    const id = await game({ soldier_health: 1, soldier_hit_percent: 100, raider_hit_percent: 100 });
    const { soldierId } = await fight(id);
    await pass(id, HOUR);
    assert.deepEqual(await raiderIds(id), []);
    assert.equal(await mine(id, soldierId), undefined);
    assert.equal((await view(id, 0)).losses.length, 1);
  });

  /** Guards health and the loss: a hit is 1 of 2, the second destroys the Soldier, and only its owner is told which, when and where, with nothing about the raider, also later. */
  it("wound, then destroy, and tell only the owner", async () => {
    const id = await game(RAIDER_WINS);
    const { soldierId, raiderId } = await fight(id);
    await pass(id, HOUR);
    assert.equal((await mine(id, soldierId))?.health, 1);
    await pass(id, HOUR);
    await pass(id, 100 * HOUR);
    const owner = await view(id, 0);
    assert.deepEqual(owner.losses, [{ unitId: soldierId, kind: "soldier", space: "a2", lostAt: 2 * HOUR }]);
    assert.equal(JSON.stringify(owner).includes(raiderId), false);
    for (const seat of [1, 2]) {
      assert.deepEqual((await view(id, seat)).losses, []);
      assert.equal(JSON.stringify(await view(id, seat)).includes(soldierId), false);
    }
  });

  /** Guards a raider that wins with time left: it stays, and is hidden again from a seat without full intel. */
  it("leave a surviving raider hidden again", async () => {
    const id = await game({ ...RAIDER_WINS, soldier_health: 1 });
    const { raiderId } = await fight(id);
    await soldier(id, 0, "a1");
    await pass(id, HOUR);
    assert.deepEqual(await fights(id), []);
    assert.deepEqual(await raiderIds(id), [raiderId]);
    assert.ok((await view(id, 0)).vision.includes("a2"));
    assert.deepEqual((await view(id, 0)).units.enemies, []);
  });

  /** Guards the raider's aim: each of its hits lands on one Soldier in the fight, drawn at random, whoever owns it. */
  it("land each raider hit on one random Soldier", async () => {
    const id = await game({ ...RAIDER_WINS, soldier_health: 100 });
    const { soldierId } = await fight(id);
    const other = await soldier(id, 1, "a2");
    await pass(id, 20 * HOUR);
    const first = 100 - ((await mine(id, soldierId))?.health ?? 0);
    const second = 100 - ((await mine(id, other, 1))?.health ?? 0);
    assert.equal(first + second, 20);
    assert.ok(first > 0 && second > 0, `${String(first)} and ${String(second)}`);
  });

  /** Guards joining: another seat's Soldier that walks in with no intel is held, rolls from the next round, and its owner sees the raider. */
  it("take in any Soldier that enters", async () => {
    const id = await game({ soldier_hit_percent: 100, raider_hit_percent: 0, raider_health: 100 });
    const { raiderId } = await fight(id);
    const joiner = await soldier(id, 1, "hub");
    await pass(id, HOUR);
    await setUnitDestination(world, { gameId: id, unitId: joiner, destination: "A_hold" });
    await pass(id, HOP);
    const held = await mine(id, joiner, 1);
    assert.deepEqual([held?.space, held?.fighting, held?.heldDestination], ["a2", true, "A_hold"]);
    const seen = await view(id, 1);
    assert.deepEqual(seen.intel.filter((entry) => entry.level === 1_000_000), []);
    assert.deepEqual(seen.units.enemies, [{ id: raiderId, space: "a2", health: 99, maxHealth: 100, fighting: true }]);
    await pass(id, HOUR - HOP);
    assert.deepEqual((await rounds(id)).map((round) => round.soldierHits), [1, 2]);
  });

  /** Guards "cannot leave": an order is accepted and remembered, the newest wins, stop forgets it, and no command draws a die. */
  it("keep the orders given to a fighting Soldier", async () => {
    const id = await game(NO_HITS);
    const { soldierId, raiderId } = await fight(id);
    const sent = await sendOrder(world, {
      gameId: id, fromSeat: 0, accountId: NO_PLAYER, unitId: soldierId, destination: "b1",
      idempotencyKey: crypto.randomUUID(),
    });
    assert.ok(sent.orderId !== "");
    // The bearer cannot walk into the fight (#419), so the order it carries waits with it outside.
    await pass(id, 4 * HOP);
    let held = await mine(id, soldierId);
    assert.deepEqual([held?.space, held?.travel, held?.heldDestination], ["a2", null, null]);
    await qaOrder(world, id, soldierId, "b1");
    assert.equal((await mine(id, soldierId))?.heldDestination, "b1");
    await qaOrder(world, id, soldierId, "hub");
    assert.equal((await mine(id, soldierId))?.heldDestination, "hub");
    await qaOrder(world, id, soldierId, "a2");
    assert.equal((await mine(id, soldierId))?.heldDestination, null);
    await qaOrder(world, id, soldierId, "a1");
    const drawn = await db.pool.query<{ rng_counter: string }>("SELECT rng_counter FROM games WHERE id = $1", [id]);
    assert.equal(Number(drawn.rows[0]?.rng_counter), 0);
    await qaRemoveUnit(world, id, raiderId);
    held = await mine(id, soldierId);
    assert.deepEqual([held?.fighting, held?.travel?.destination, held?.heldDestination], [false, "a1", null]);
  });

  /** Guards who a fight leaves free: a Scout ordered out of a fight's space leaves at once. */
  it("hold no Scout", async () => {
    const id = await game(NO_HITS);
    await fight(id);
    const unitId = await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a2" });
    await setUnitDestination(world, { gameId: id, unitId, destination: "hub" });
    assert.equal((await mine(id, unitId))?.travel?.destination, "hub");
    await pass(id, 2 * HOP);
    assert.equal((await mine(id, unitId))?.space, "hub");
  });

  /** Guards a raider whose stay is up at the very instant intel turns full: it leaves, and no fight starts to keep it. */
  it("do not start with a raider whose stay is up", async () => {
    // No raid falls as it leaves: one would find its space protected and start a fight (#441).
    const id = await game({ ...NO_HITS, intel_rise_seconds: 72 * 3600, raid_interval_hours: 48 });
    await soldier(id, 0, "a1");
    // The Scout first, so that its intel turns full before the raider's leaving is settled at the same instant.
    await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
    await raider(id, "a1");
    await pass(id, 72 * HOUR);
    assert.deepEqual(await fights(id), []);
    assert.deepEqual(await raiderIds(id), []);
  });

  /** Guards the patrol: a wounded or fighting Soldier covers nothing, so raiders appear beside it and on it, and one that lands on a wounded Soldier with full intel starts a fight; an unwounded one covers its spaces. */
  it("end the patrol of a wounded or fighting Soldier", async () => {
    const places = async (hurt: "no" | "wounded" | "fighting"): Promise<string[]> => {
      const id = await game({ ...NO_HITS, raiders_per_player_per_batch: 10 }, KEY, true);
      const unitId = await soldier(id, 0, "a1");
      await spawnUnit(world, { gameId: id, seat: 0, kind: "scout", space: "a1" });
      await pass(id, 3 * HOUR);
      if (hurt === "wounded") {
        await db.pool.query("UPDATE units SET damage = 1 WHERE game_id = $1 AND id = $2", [id, unitId]);
      }
      if (hurt === "fighting") {
        await raider(id, "a1");
      }
      await pass(id, 3 * HOUR);
      const rows = await db.pool.query<{ space: string }>("SELECT space FROM enemies WHERE game_id = $1", [id]);
      const spaces = rows.rows.map((row) => row.space).filter((space) => ["A_hold", "a1", "a2"].includes(space)).sort();
      assert.deepEqual(await fights(id), hurt === "no" ? [] : ["a1"], hurt);
      return spaces;
    };
    assert.deepEqual(await places("no"), []);
    assert.deepEqual(await places("wounded"), ["a1", "a2"]);
    assert.deepEqual(await places("fighting"), ["a1", "a2"]);
  });

  /** Guards a wounded Soldier's freedom: it can still be ordered away and can fight again. */
  it("let a wounded Soldier move and fight", async () => {
    const id = await game(RAIDER_WINS);
    const { soldierId, raiderId } = await fight(id);
    await pass(id, HOUR);
    await qaRemoveUnit(world, id, raiderId);
    await setUnitDestination(world, { gameId: id, unitId: soldierId, destination: "b2" });
    await pass(id, 2 * HOP);
    assert.deepEqual([(await mine(id, soldierId))?.space, (await mine(id, soldierId))?.health], ["b2", 1]);
    await raider(id, "b2");
    await qaSetIntel(world, id, 0, "b2", 100);
    assert.equal((await mine(id, soldierId))?.fighting, true);
  });

  /** Guards healing: 1 health at the upkeep and not before, and none for a Soldier in a fight. */
  it("heal at the upkeep, but not in a fight", async () => {
    const id = await game({ ...NO_HITS, soldier_health: 5 });
    const resting = await soldier(id, 0, "A_hold");
    const { soldierId } = await fight(id);
    await db.pool.query("UPDATE units SET damage = 3 WHERE game_id = $1", [id]);
    await pass(id, 24 * HOUR - 1);
    assert.equal((await mine(id, resting))?.health, 2);
    await pass(id, 1);
    assert.equal((await mine(id, resting))?.health, 3);
    assert.equal((await mine(id, soldierId))?.health, 2);
    await pass(id, 72 * HOUR);
    assert.equal((await mine(id, resting))?.health, 5);
  });

  /** Guards that the upkeep comes round with nobody wounded and no fight, so the revision it moves says nothing, and a Soldier wounded later still heals. */
  it("heal at every upkeep, also after days with nobody to heal", async () => {
    const id = await game();
    const unitId = await soldier(id, 0, "A_hold");
    let revision = (await view(id, 0)).revision;
    for (let day = 0; day < 3; day += 1) {
      await pass(id, 24 * HOUR);
      const after = (await view(id, 0)).revision;
      assert.ok(after > revision, `day ${String(day + 1)}`);
      revision = after;
    }
    await db.pool.query("UPDATE units SET damage = 1 WHERE game_id = $1", [id]);
    await pass(id, 24 * HOUR);
    assert.equal((await mine(id, unitId))?.health, 2);
  });

  /** Guards a stay that ends in a fight: the raider stays, and leaves at once when the last Soldier falls or is taken out. */
  it("keep a raider past its stay until they are over", async () => {
    const lost = await game({ ...RAIDER_WINS, soldier_health: 80 });
    const first = await fight(lost);
    await pass(lost, 79 * HOUR);
    assert.deepEqual(await raiderIds(lost), [first.raiderId]);
    assert.deepEqual(await fights(lost), ["a2"]);
    await pass(lost, HOUR);
    assert.deepEqual(await raiderIds(lost), []);

    const removed = await game(NO_HITS);
    const second = await fight(removed);
    await pass(removed, 73 * HOUR);
    assert.deepEqual(await raiderIds(removed), [second.raiderId]);
    await qaRemoveUnit(world, removed, second.soldierId);
    assert.deepEqual(await raiderIds(removed), []);
  });

  /** Guards what everyone in vision sees of a running fight, without any intel: each Soldier's health, fight and held destination, and the raider with its health. */
  it("are seen whole by every seat that can see the space", async () => {
    const id = await game({ ...RAIDER_WINS, soldier_health: 5 });
    const { soldierId, raiderId } = await fight(id);
    await setUnitDestination(world, { gameId: id, unitId: soldierId, destination: "b1" });
    const watcher = await soldier(id, 2, "a1");
    const seen = await view(id, 2);
    assert.deepEqual(seen.intel, []);
    assert.deepEqual(seen.units.enemies, [{ id: raiderId, space: "a2", health: 1, maxHealth: 1, fighting: true }]);
    assert.deepEqual(seen.units.allies, [{
      seat: 0, id: soldierId, kind: "soldier", space: "a2", travel: null,
      health: 5, maxHealth: 5, fighting: true, heldDestination: "b1",
    }]);
    assert.deepEqual(seen.losses, []);
    assert.equal((await mine(id, watcher, 2))?.fighting, false);
  });

  /** Guards the other side: a seat that cannot see the space learns nothing of the fight, not the raider, the Soldier or the fight itself. */
  it("are unseen outside vision", async () => {
    const id = await game(NO_HITS);
    const { soldierId, raiderId } = await fight(id);
    await qaSetIntel(world, id, 1, "a2", 100);
    const seen = await view(id, 1);
    assert.equal(seen.vision.includes("a2"), false);
    assert.deepEqual([seen.units.enemies, seen.units.allies], [[], []]);
    const body = JSON.stringify(seen);
    assert.equal(body.includes(raiderId) || body.includes(soldierId), false);
  });

  /** Guards a wounded Soldier outside a fight: everyone who sees it sees its health; a raider nobody fights stays hidden in the same view. */
  it("show a wounded Soldier's health to whoever sees it", async () => {
    const id = await game(NO_HITS);
    const unitId = await soldier(id, 0, "a2");
    await db.pool.query("UPDATE units SET damage = 1 WHERE game_id = $1", [id]);
    await soldier(id, 1, "hub");
    await raider(id, "a2");
    const seen = await view(id, 1);
    assert.deepEqual(seen.units.allies.map((ally) => [ally.id, ally.health, ally.fighting]), [[unitId, 1, false]]);
    assert.deepEqual(seen.units.enemies, []);
  });

  /** Guards reveal-all: it shows who is fighting and the raider's health. */
  it("show in reveal-all", async () => {
    const id = await game(NO_HITS);
    const { soldierId, raiderId } = await fight(id);
    const all = await loadRevealView(world, id);
    assert.equal(all.units.find((unit) => unit.id === soldierId)?.fighting, true);
    assert.deepEqual(all.enemies, [{ id: raiderId, space: "a2", health: 1, maxHealth: 1, fighting: true }]);
  });

  /** Guards determinism: the same rules key and events give the same rounds, however late the game is settled, and another key other ones. */
  it("follow from the rules key", async () => {
    const history = async (key: Buffer, step: number): Promise<string> => {
      const id = await game({ soldier_health: 40, raider_health: 40 }, key);
      await fight(id);
      for (let passed = 0; passed < 30 * HOUR; passed += step) {
        await pass(id, step);
      }
      return JSON.stringify((await rounds(id)).map((round) => [round.soldierHits, round.struck === null]));
    };
    const often = await history(KEY, HOUR);
    assert.equal(await history(KEY, 30 * HOUR), often);
    assert.notEqual(await history(Buffer.alloc(32, 8), HOUR), often);
  });
});
