/**
 * Covers training at the hold (#508, design MH-21): paying when a unit is queued, what cannot be paid or no longer fits,
 * training one at a time, cancelling with a full refund, a unit appearing at its hold (also with nobody online, and
 * into a fight), who may change a queue and who is sent it. The fixture map's holds are `A_hold`, `B_hold` and `C_hold`;
 * the population's gold is off, so a supply only moves as these tests move it.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { qaKickSeat, qaSetIntel, qaSetSupply } from "../src/world/qa.ts";
import { loadRevealView } from "../src/world/qa-reveal.ts";
import { DEFAULT_RULESET, parseRuleset } from "../src/world/ruleset.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { addTraining, cancelTraining } from "../src/world/training.ts";
import type { UnitKind } from "../src/world/units.ts";
import { BuilderWorld, HOUR } from "./builder-helpers.ts";
import { testConfig } from "./helpers.ts";

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

const SOLDIER = 4 * HOUR;
const SCOUT = 2 * HOUR;

describe("training at the hold", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const game = (ruleset: Partial<Ruleset> = {}, accountIds?: string[]): Promise<string> =>
    t.game({ hold_gold_per_step: 0, ...ruleset }, accountIds === undefined ? {} : { accountIds });

  async function train(id: string, kind: UnitKind, seat = 0): Promise<string> {
    return (await addTraining(t.world, { gameId: id, seat, accountId: NO_PLAYER, kind, idempotencyKey: randomUUID() }))
      .jobId;
  }

  const cancel = (id: string, jobId: string, seat = 0): Promise<void> =>
    cancelTraining(t.world, { gameId: id, seat, accountId: NO_PLAYER, jobId });

  /** Sets a seat's food, wood and gold. */
  async function stock(id: string, food: number, wood: number, gold: number, seat = 0): Promise<void> {
    await qaSetSupply(t.world, id, seat, "food", food);
    await qaSetSupply(t.world, id, seat, "wood", wood);
    await qaSetSupply(t.world, id, seat, "gold", gold);
  }

  /** A seat's food, wood and gold. */
  async function held(id: string, seat = 0): Promise<number[]> {
    const { supply } = await t.view(id, seat);
    return ["food", "wood", "gold"].map((good) => supply.find((entry) => entry.good === good)?.amount ?? -1);
  }

  const queue = async (id: string, seat = 0): Promise<[UnitKind, number | null][]> =>
    (await t.view(id, seat)).training.queue.map((job) => [job.kind, job.finishesAt]);

  /** The kinds of the seat's units, all of which these tests expect at its hold. */
  async function trained(id: string, seat = 0): Promise<UnitKind[]> {
    const units = (await t.view(id, seat)).units.own;
    assert.equal(units.every((unit) => unit.space === ["A_hold", "B_hold", "C_hold"][seat]), true);
    return units.map((unit) => unit.kind).sort();
  }

  /** Puts a raider on seat 0's hold, which none can be spawned on. */
  async function raiderOnHold(id: string): Promise<void> {
    await t.raider(id, "c1");
    await t.db.pool.query("UPDATE enemies SET space = 'A_hold' WHERE game_id = $1", [id]);
  }

  /** Guards the numbers the client is sent: the decided goods and placeholder amounts, times and the limit of 10. */
  it("sends what each unit costs and takes, and the queue's limit", async () => {
    const seen = (await t.view(await game())).training;
    assert.equal(seen.limit, 10);
    assert.deepEqual(seen.units, [
      { kind: "soldier", durationMs: SOLDIER, cost: [{ good: "gold", amount: 10 }, { good: "food", amount: 10 }, { good: "wood", amount: 5 }] },
      { kind: "scout", durationMs: SCOUT, cost: [{ good: "gold", amount: 5 }, { good: "food", amount: 5 }] },
    ]);
    assert.deepEqual(seen.queue, []);
  });

  /** Guards the settings' validation: a negative cost, no time and no room in the queue are refused. */
  it("refuses training settings out of range", () => {
    for (const [key, value] of [["training_soldier_food", -1], ["training_scout_hours", 0], ["training_queue_limit", 0]] as const) {
      assert.throws(() => parseRuleset({ ...DEFAULT_RULESET, [key]: value }), new RegExp(key));
    }
  });

  /** Guards paying at once, one unit at a time, and each finished unit appearing at its hold in queue order. */
  it("takes the cost when queued and trains one at a time", async () => {
    const id = await game();
    await stock(id, 20, 20, 20);
    await train(id, "soldier");
    assert.deepEqual(await held(id), [10, 15, 10]);
    await train(id, "scout");
    assert.deepEqual(await held(id), [5, 15, 5]);
    assert.deepEqual(await queue(id), [["soldier", SOLDIER], ["scout", null]]);
    await t.pass(id, SOLDIER - 1);
    assert.deepEqual(await trained(id), []);
    await t.pass(id, 1);
    assert.deepEqual(await trained(id), ["soldier"]);
    assert.deepEqual(await queue(id), [["scout", SOLDIER + SCOUT]]);
    await t.pass(id, SCOUT);
    assert.deepEqual(await trained(id), ["scout", "soldier"]);
    assert.deepEqual(await queue(id), []);
    assert.deepEqual(await held(id), [5, 15, 5], "finishing costs nothing more");
  });

  /** Guards a queue running on while nobody is online: each unit starts when the one before it was done. */
  it("finishes a whole queue that nobody watched", async () => {
    const id = await game();
    await stock(id, 30, 20, 30);
    await train(id, "soldier");
    await train(id, "scout");
    await train(id, "soldier");
    await t.pass(id, SOLDIER + SCOUT + SOLDIER - 1);
    assert.deepEqual(await trained(id), ["scout", "soldier"]);
    assert.deepEqual(await queue(id), [["soldier", SOLDIER + SCOUT + SOLDIER]]);
    const again = await game();
    await stock(again, 30, 20, 30);
    for (const kind of ["soldier", "scout", "soldier"] as const) {
      await train(again, kind);
    }
    await t.pass(again, 100 * HOUR);
    assert.deepEqual(await trained(again), ["scout", "soldier", "soldier"]);
  });

  /** Guards the refusal of what cannot be paid, whichever good is short: nothing is taken and nothing queued. */
  it("refuses what the supply does not hold", async () => {
    const id = await game();
    for (const [food, wood, gold] of [[9, 5, 10], [10, 4, 10], [10, 5, 9], [0, 0, 0]] as const) {
      await stock(id, food, wood, gold);
      await assert.rejects(train(id, "soldier"), refusal(409, "cannot_afford"));
      assert.deepEqual(await held(id), [food, wood, gold]);
    }
    assert.deepEqual(await queue(id), []);
    await stock(id, 10, 5, 10);
    await train(id, "soldier");
    assert.deepEqual(await held(id), [0, 0, 0]);
  });

  /** Guards two adds at once with goods for one: the game lock lets exactly one through. */
  it("cannot spend the same goods twice", async () => {
    const id = await game();
    await stock(id, 10, 5, 10);
    const results = await Promise.allSettled([train(id, "soldier"), train(id, "soldier")]);
    assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    assert.deepEqual(await held(id), [0, 0, 0]);
    assert.equal((await queue(id)).length, 1);
  });

  /** Guards the queue's limit, which counts the unit in training: a refused add charges nothing, and room comes back. */
  it("refuses a unit beyond the queue's limit", async () => {
    const id = await game({ training_queue_limit: 3 });
    await stock(id, 100, 100, 100);
    for (let count = 0; count < 3; count += 1) {
      await train(id, "scout");
    }
    await assert.rejects(train(id, "scout"), refusal(409, "queue_full"));
    assert.deepEqual(await held(id), [85, 100, 85]);
    assert.equal((await queue(id)).length, 3);
    await train(id, "scout", 1);
    await t.pass(id, SCOUT);
    await train(id, "scout");
    assert.equal((await queue(id)).length, 3);
  });

  /** Guards cancelling a waiting unit: the whole cost back, and the one in training goes on untouched. */
  it("gives everything back for a cancelled waiting unit", async () => {
    const id = await game();
    await stock(id, 20, 20, 20);
    await train(id, "scout");
    const second = await train(id, "soldier");
    await cancel(id, second);
    assert.deepEqual(await held(id), [15, 20, 15]);
    assert.deepEqual(await queue(id), [["scout", SCOUT]]);
  });

  /** Guards cancelling the unit in training: all back, its time lost, the next one starts now and it never appears. */
  it("gives everything back for the unit in training and starts the next", async () => {
    const id = await game();
    await stock(id, 20, 20, 20);
    const first = await train(id, "soldier");
    await train(id, "scout");
    await t.pass(id, 3 * HOUR);
    await cancel(id, first.toUpperCase());
    assert.deepEqual(await held(id), [15, 20, 15]);
    assert.deepEqual(await queue(id), [["scout", 3 * HOUR + SCOUT]]);
    await t.pass(id, SCOUT);
    assert.deepEqual(await trained(id), ["scout"]);
    const events = await t.db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'unit_trained'", [id]);
    assert.equal(events.rowCount, 0);
  });

  /** Guards the supply's cap on a refund: what comes over it is lost. */
  it("loses a refund that does not fit under the cap", async () => {
    const id = await game({ supply_cap_food: 20, supply_cap_wood: 20, supply_cap_gold: 40 });
    await stock(id, 20, 20, 20);
    const job = await train(id, "soldier");
    await stock(id, 18, 20, 20);
    await cancel(id, job);
    assert.deepEqual(await held(id), [20, 20, 30]);
  });

  /** Guards against a second refund: a cancelled or finished unit is not in the queue any more. */
  it("gives nothing back twice", async () => {
    const id = await game();
    await stock(id, 20, 20, 20);
    const cancelled = await train(id, "scout");
    await cancel(id, cancelled);
    await assert.rejects(cancel(id, cancelled), refusal(404, "job_not_found"));
    const done = await train(id, "scout");
    await t.pass(id, SCOUT);
    await assert.rejects(cancel(id, done), refusal(404, "job_not_found"));
    assert.deepEqual(await held(id), [15, 20, 15]);
  });

  /** Guards another seat's job: it answers like one that does not exist, stays, and refunds nobody. */
  it("answers another seat's job as if it did not exist", async () => {
    const id = await game();
    await stock(id, 20, 20, 20);
    await stock(id, 1, 1, 1, 1);
    const job = await train(id, "soldier");
    for (const jobId of [job, randomUUID(), "junk"]) {
      await assert.rejects(cancel(id, jobId, 1), refusal(404, "job_not_found"));
    }
    assert.deepEqual([await held(id), await held(id, 1)], [[10, 15, 10], [1, 1, 1]]);
    assert.equal((await queue(id)).length, 1);
  });

  /** Guards a repeated add: the same job id, one payment, even once the job is gone or the goods are spent. */
  it("answers a repeated add with the first job and charges once", async () => {
    const id = await game();
    await stock(id, 10, 5, 10);
    const input = { gameId: id, seat: 0, accountId: NO_PLAYER, kind: "soldier", idempotencyKey: randomUUID() } as const;
    const first = await addTraining(t.world, input);
    assert.deepEqual(await addTraining(t.world, input), first);
    assert.equal((await queue(id)).length, 1);
    await cancel(id, first.jobId);
    assert.deepEqual(await addTraining(t.world, input), first);
    assert.deepEqual([await queue(id), await held(id)], [[], [10, 5, 10]]);
  });

  /** Guards what may be asked for: only Scouts and Soldiers, named by a UUID key. */
  it("refuses anything but a Scout or a Soldier", async () => {
    const id = await game();
    for (const kind of ["builder", "bearer", "wagon", "", null]) {
      await assert.rejects(
        addTraining(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, kind, idempotencyKey: randomUUID() }),
        refusal(400, "bad_request"),
      );
    }
    await assert.rejects(
      addTraining(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, kind: "scout", idempotencyKey: "x" }),
      refusal(400, "bad_request"),
    );
    assert.deepEqual([await queue(id), await held(id)], [[], [20, 20, 20]]);
  });

  /** Guards a finished game: nothing is queued or cancelled in it. */
  it("refuses changes once the game is over", async () => {
    const id = await game();
    const job = await train(id, "scout");
    await t.db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [id]);
    await assert.rejects(train(id, "scout"), refusal(409, "game_finished"));
    await assert.rejects(cancel(id, job), refusal(409, "game_finished"));
  });

  /** Guards the frozen seat: it can neither queue nor cancel, and what it had queued goes on. */
  it("refuses a frozen seat's changes and trains its queue on", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    const id = await game({}, [account?.accountId ?? ""]);
    await stock(id, 20, 20, 20);
    const job = await train(id, "soldier");
    await train(id, "scout");
    await qaKickSeat(t.world, id, 0);
    await assert.rejects(train(id, "scout"), refusal(409, "seat_frozen"));
    await assert.rejects(cancel(id, job), refusal(409, "seat_frozen"));
    await t.pass(id, SOLDIER + SCOUT);
    assert.deepEqual(await trained(id), ["scout", "soldier"]);
    assert.deepEqual(await held(id), [5, 15, 5]);
  });

  /** Guards an account that does not hold the seat (a stranger, or one just kicked): refused like a non-member. */
  it("refuses an account that does not hold the seat", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    const id = await game({}, [account?.accountId ?? ""]);
    const job = await train(id, "scout");
    const stranger = { gameId: id, seat: 0, accountId: randomUUID() };
    await assert.rejects(
      addTraining(t.world, { ...stranger, kind: "scout", idempotencyKey: randomUUID() }),
      refusal(404, "game_not_found"),
    );
    await assert.rejects(cancelTraining(t.world, { ...stranger, jobId: job }), refusal(404, "game_not_found"));
    assert.equal((await queue(id)).length, 1);
  });

  /** Guards the queue being its owner's only: no other seat's view and no QA reveal holds any trace of it. */
  it("sends the queue to its owner only", async () => {
    const id = await game({ vision_radius_hops: 9 });
    await stock(id, 20, 20, 20);
    const jobs = [await train(id, "soldier"), await train(id, "scout")];
    await t.pass(id, HOUR);
    assert.equal((await t.view(id)).training.queue.length, 2);
    for (const seen of [await t.view(id, 1), await t.view(id, 2), await loadRevealView(t.world, id)]) {
      const text = JSON.stringify(seen);
      assert.equal(jobs.some((job) => text.includes(job)), false);
      assert.equal(text.includes(`"finishesAt":${String(SOLDIER)}`), false);
    }
    assert.deepEqual((await t.view(id, 1)).training.queue, []);
  });

  /** Guards a Soldier finishing during a fight on its hold: it appears at once and joins it. */
  it("puts a finished Soldier into the fight on its hold", async () => {
    const id = await game();
    await t.soldier(id, "A_hold", 0);
    await train(id, "soldier");
    await raiderOnHold(id);
    await qaSetIntel(t.world, id, 0, "A_hold", 100);
    await t.pass(id, SOLDIER);
    const soldiers = (await t.view(id)).units.own;
    assert.deepEqual(soldiers.map((one) => [one.space, one.fighting]), [["A_hold", true], ["A_hold", true]]);
  });

  /** Guards a Scout finishing while a raider is on its hold: it appears at once and no fight starts. */
  it("puts a finished Scout beside a raider without a fight", async () => {
    const id = await game();
    await train(id, "scout");
    await raiderOnHold(id);
    await t.pass(id, SCOUT);
    assert.deepEqual(await trained(id), ["scout"]);
    const fights = await t.db.pool.query("SELECT 1 FROM fights WHERE game_id = $1", [id]);
    assert.equal(fights.rowCount, 0);
  });

  /** Guards the routes: the seat comes from the signed-in account, whatever the body says, and both commands work. */
  it("serves the training routes for the account's own seat only", async () => {
    const app = await buildApp({ config: testConfig(), pool: t.db.pool, wall: t.wall });
    try {
      const register = async (name: string): Promise<{ account_id: string; token: string }> =>
        (await app.inject({ method: "POST", url: "/accounts", payload: { name } })).json();
      const alice = await register("Alice");
      const bob = await register("Bob");
      const id = await game({}, [alice.account_id, bob.account_id]);
      await stock(id, 20, 20, 20);
      await stock(id, 20, 20, 20, 1);
      const post = async (who: string, path: string, payload: object = {}): Promise<[number, unknown]> => {
        const response = await app.inject({
          method: "POST", url: `/games/${id}/training${path}`, headers: { authorization: `Bearer ${who}` }, payload,
        });
        return [response.statusCode, response.json()];
      };
      const [status, body] = await post(alice.token, "", { kind: "soldier", idempotencyKey: randomUUID(), seat: 1 });
      assert.equal(status, 200);
      const { jobId } = body as { jobId: string };
      assert.deepEqual([await queue(id, 1), await held(id, 1)], [[], [20, 20, 20]]);
      assert.equal((await post(alice.token, "", { kind: "soldier" }))[0], 400);
      assert.equal((await post(alice.token, "", { idempotencyKey: randomUUID() }))[0], 400);
      assert.equal((await post(bob.token, `/${jobId}/cancel`, { seat: 0 }))[0], 404);
      assert.equal((await post(alice.token, `/${jobId}/cancel`))[0], 200);
      assert.deepEqual([await queue(id), await held(id)], [[], [20, 20, 20]]);
    } finally {
      await app.close();
    }
  });
});
