/**
 * Covers the build queue (#530, design MH-10 and MH-22): how many Builders a seat has, what may be added, the order
 * jobs are taken in, moving, removing and resuming them, what a destroyed Builder leaves behind, who may change a queue
 * and what each seat is sent. The fixture map is the road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off
 * `hub` and `C_hold` beside `c1`. A Builder's hop takes 5 minutes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { addRepair, moveJob, removeJob, resumeJob } from "../src/world/builders.ts";
import { createGame } from "../src/world/game.ts";
import { qaKickSeat, qaRemoveUnit, qaSpawnUnit } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { BuilderWorld, DAY, HOP, HOUR, MIN, REPAIR, TWO_FIRST } from "./builder-helpers.ts";
import { FIXTURE_MAP, storedMapOf, withTowns } from "./fixtures/map.ts";
import { testConfig } from "./helpers.ts";

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

describe("the build queue", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const act = (id: string, jobId: string, seat = 0): { gameId: string; seat: number; accountId: typeof NO_PLAYER; jobId: string } =>
    ({ gameId: id, seat, accountId: NO_PLAYER, jobId });

  /** One Builder's job on `a1` and two more waiting behind it, all damaged at once. */
  async function threeJobs(id: string): Promise<[string, string, string]> {
    await t.damage(id, "a1", "hub", "b1");
    return [await t.add(id, "a1"), await t.add(id, "hub"), await t.add(id, "b1")];
  }

  /** Guards one Builder for each town owned, all at the hold, none for an unclaimed town or a seat with no town. */
  it("gives each seat one Builder for each town it owns", async () => {
    const id = await t.game({}, { map: withTowns(FIXTURE_MAP, [["a1", "a2"], ["b1"]]) });
    const states = async (seat: number): Promise<string[]> =>
      (await t.view(id, seat)).units.builders.map((one) => one.state);
    assert.deepEqual(await states(0), ["at_hold", "at_hold"]);
    assert.deepEqual(await states(1), ["at_hold"]);
    assert.deepEqual(await states(2), []);
  });

  /** Guards the generated game: two starting towns, so two Builders, and no Builder unit on the map. */
  it("starts a generated game with 2 Builders a seat and no Builder unit", async () => {
    const id = await createGame(t.db.pool, t.wall, { seed: 5, sandbox: true });
    const seen = await t.view(id);
    assert.equal(seen.units.builders.length, 2);
    assert.deepEqual(seen.units.own.map((unit) => unit.kind).sort(), ["scout", "soldier"]);
  });

  /** Guards Builders not being units: the QA tool cannot spawn one. */
  it("cannot spawn a Builder", async () => {
    const id = await t.game();
    await assert.rejects(
      qaSpawnUnit(t.world, id, { kind: "builder" as "scout", seat: 0, space: "a1" }),
      refusal(400, "bad_request"),
    );
  });

  /** Guards what may be added: only a damaged space, once per queue, named by a UUID key. */
  it("refuses to add what is not there to repair", async () => {
    const id = await t.game();
    await assert.rejects(t.add(id, "a1"), refusal(409, "not_damaged"));
    await assert.rejects(t.add(id, "nowhere"), refusal(400, "unknown_space"));
    await t.damage(id, "a1");
    await t.add(id, "a1");
    await assert.rejects(t.add(id, "a1"), refusal(409, "already_queued"));
    await assert.rejects(
      addRepair(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, space: "a1", idempotencyKey: "x" }),
      refusal(400, "bad_request"),
    );
    assert.deepEqual(await t.queue(id), ["a1"]);
  });

  /** Guards the reach check: damage with no way there from the hold is refused and nothing is queued. */
  it("refuses a damaged space the hold cannot reach", async () => {
    const map = storedMapOf({ home: { q: 0, r: 0 }, cut: { q: 2, r: 0 } }, {}, [], ["home"]);
    const id = await t.game({}, { map: withTowns(map, [["home"]]) });
    await t.damage(id, "cut");
    await assert.rejects(t.add(id, "cut"), refusal(400, "unreachable_space"));
    assert.deepEqual(await t.queue(id), []);
  });

  /** Guards a repeated add: the same job id, and nothing new, even once that job is gone. */
  it("answers a repeated add with the first job and creates nothing", async () => {
    const id = await t.game();
    await t.damage(id, "a1");
    const input = { gameId: id, seat: 0, accountId: NO_PLAYER, space: "a1", idempotencyKey: randomUUID() } as const;
    const first = await addRepair(t.world, input);
    assert.deepEqual(await addRepair(t.world, input), first);
    await removeJob(t.world, act(id, first.jobId));
    assert.deepEqual(await addRepair(t.world, input), first);
    assert.deepEqual(await t.queue(id), []);
  });

  /** Guards the queue order: the next job always, none skipped, and a trip home between two jobs. */
  it("takes the jobs in order, going home after each", async () => {
    const id = await t.game();
    await threeJobs(id);
    assert.deepEqual((await t.jobs(id)).map((job) => job.started), [true, false, false]);
    await t.pass(id, HOP + REPAIR);
    const going = await t.builder(id);
    assert.deepEqual([going.jobId, going.travel?.destination], [null, "A_hold"]);
    assert.deepEqual(await t.queue(id), ["hub", "b1"]);
    await t.pass(id, HOP);
    assert.equal((await t.builder(id)).travel?.destination, "hub");
  });

  /** Guards two Builders taking the first two jobs, one each. */
  it("gives each free Builder its own job", async () => {
    const id = await t.game({}, { map: TWO_FIRST });
    const [first, second] = await threeJobs(id);
    const seen = (await t.view(id)).units.builders.map((one) => one.jobId);
    assert.deepEqual(seen, [first, second]);
  });

  /** Guards sliding waiting jobs: in front of another and to the end, with nothing changing for a move that is none. */
  it("moves waiting jobs into any order", async () => {
    const id = await t.game();
    const [, hub, b1] = await threeJobs(id);
    await moveJob(t.world, { ...act(id, b1), before: hub });
    assert.deepEqual(await t.queue(id), ["a1", "b1", "hub"]);
    await moveJob(t.world, { ...act(id, b1), before: null });
    assert.deepEqual(await t.queue(id), ["a1", "hub", "b1"]);
    const revision = (await t.view(id)).revision;
    await moveJob(t.world, { ...act(id, hub), before: b1 });
    await moveJob(t.world, { ...act(id, hub), before: hub });
    assert.equal((await t.view(id)).revision, revision);
  });

  /** Guards the lock: a started job is not moved, and nothing is put in front of it. */
  it("keeps a started job locked in its place", async () => {
    const id = await t.game();
    const [a1, hub] = await threeJobs(id);
    await assert.rejects(moveJob(t.world, { ...act(id, a1), before: null }), refusal(409, "job_started"));
    await assert.rejects(moveJob(t.world, { ...act(id, hub), before: a1 }), refusal(409, "job_started"));
    assert.deepEqual(await t.queue(id), ["a1", "hub", "b1"]);
  });

  /** Guards an order changed while a Builder leaves: the move is settled after the departure, and refused whole. */
  it("refuses a move of a job a Builder has just left for", async () => {
    const id = await t.game();
    const [, hub, b1] = await threeJobs(id);
    // Home again at this moment, unsettled: the command settles first, and the Builder leaves for `hub`.
    t.wall.advance(2 * HOP + REPAIR);
    await assert.rejects(moveJob(t.world, { ...act(id, b1), before: hub }), refusal(409, "job_started"));
    assert.deepEqual(await t.queue(id), ["hub", "b1"]);
    assert.equal((await t.builder(id)).travel?.destination, "hub");
  });

  /** Guards removing: a waiting job just goes; a started one turns its Builder home from where it is. */
  it("removes jobs and sends a removed job's Builder home", async () => {
    const id = await t.game();
    const [, hub, b1] = await threeJobs(id);
    await removeJob(t.world, act(id, b1));
    assert.deepEqual(await t.queue(id), ["a1", "hub"]);
    await t.pass(id, 2 * HOP + REPAIR + 2 * HOP);
    const out = await t.builder(id);
    assert.deepEqual([out.space, out.travel?.destination], ["a2", "hub"]);
    await removeJob(t.world, act(id, hub));
    const back = await t.builder(id);
    assert.deepEqual([back.space, back.travel?.to, back.travel?.destination], ["a2", "a1", "A_hold"]);
    await t.pass(id, 2 * HOP);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards a job removed during the first step: the Builder is in the hold, so it is home at once. */
  it("has a Builder home at once when its job is removed before it left the hold's space", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    const job = await t.add(id, "hub");
    await t.pass(id, MIN);
    await removeJob(t.world, act(id, job));
    assert.equal((await t.builder(id)).state, "at_hold");
    const queued = await t.db.pool.query("SELECT 1 FROM events WHERE game_id = $1 AND kind = 'builder_arrive'", [id]);
    assert.equal(queued.rowCount, 0);
  });

  /** Guards a waiting job whose space another seat repairs: it is dropped. */
  it("drops a waiting job once its space is repaired", async () => {
    const id = await t.game();
    await t.damage(id, "a1", "c1");
    await t.add(id, "a1", 0);
    await t.add(id, "c1", 0);
    await t.add(id, "c1", 2);
    await t.pass(id, HOP + REPAIR);
    assert.deepEqual(await t.damaged(id), []);
    assert.deepEqual([await t.queue(id, 0), await t.queue(id, 2)], [[], []]);
  });

  /** Guards a Builder on the way when its space is repaired: it goes on for the damage beside it. */
  it("goes on for the neighbours when its space is repaired on the way", async () => {
    const id = await t.game();
    await t.damage(id, "hub", "a2");
    await t.add(id, "hub", 2);
    await t.pass(id, 2 * HOP + REPAIR - MIN);
    await t.add(id, "hub", 0);
    await t.pass(id, MIN);
    assert.deepEqual(await t.damaged(id), ["a2"]);
    assert.equal((await t.builder(id, 0)).travel?.destination, "hub");
  });

  /** Guards a Builder on the way with nothing left anywhere in reach: it turns home at once. */
  it("turns home at once when nothing is left to repair", async () => {
    const id = await t.game();
    await t.damage(id, "hub");
    await t.add(id, "hub", 2);
    await t.pass(id, 2 * HOP + REPAIR - 6 * MIN);
    await t.add(id, "hub", 0);
    await t.pass(id, 6 * MIN);
    assert.deepEqual(await t.queue(id, 0), []);
    assert.equal((await t.builder(id, 0)).travel?.destination, "A_hold");
  });

  /** Guards a destroyed Builder: its job is paused, its owner told, the other Builder skips it, and it is back in a day. */
  it("pauses the job of a destroyed Builder until it is resumed", async () => {
    const id = await t.game({}, { map: TWO_FIRST });
    await t.damage(id, "a2", "b1");
    const hub = await t.add(id, "a2");
    await t.pass(id, 2 * HOP);
    const raiderId = await t.raider(id, "a2");
    assert.deepEqual((await t.view(id)).losses.map((loss) => [loss.kind, loss.space]), [["builder", "a2"]]);
    assert.deepEqual((await t.view(id, 1)).losses, []);
    assert.deepEqual((await t.jobs(id)).map((job) => [job.started, job.paused]), [[true, true]]);
    const lost = await t.builder(id);
    assert.deepEqual([lost.state, lost.space, lost.returnsAt], ["lost", null, 2 * HOP + DAY]);
    await qaRemoveUnit(t.world, id, raiderId);
    assert.equal((await t.builder(id, 0, 1)).state, "at_hold", "nobody goes to a paused job");
    await resumeJob(t.world, act(id, hub));
    assert.equal((await t.builder(id, 0, 1)).jobId, hub);
    await t.pass(id, DAY);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards resume with no free Builder: the job waits in its locked place for the next one, and resuming twice is quiet. */
  it("leaves a resumed job for the next free Builder", async () => {
    const id = await t.game();
    await t.damage(id, "a2", "a1");
    const hub = await t.add(id, "a2");
    await t.pass(id, 2 * HOP);
    const raiderId = await t.raider(id, "a2");
    await qaRemoveUnit(t.world, id, raiderId);
    await t.add(id, "a1");
    await resumeJob(t.world, act(id, hub));
    const revision = (await t.view(id)).revision;
    await resumeJob(t.world, act(id, hub));
    assert.equal((await t.view(id)).revision, revision);
    await assert.rejects(moveJob(t.world, { ...act(id, hub), before: null }), refusal(409, "job_started"));
    await t.pass(id, DAY);
    assert.equal((await t.builder(id)).jobId, hub);
  });

  /** Guards a Builder at home under a raider: destroyed like a bearer, with no job paused, and back once the hold is free. */
  it("keeps a Builder away while a raider is on its hold", async () => {
    const id = await t.game();
    const raiderId = await t.raider(id, "c1");
    await t.db.pool.query("UPDATE enemies SET space = 'A_hold' WHERE game_id = $1", [id]);
    await t.damage(id, "a1");
    await t.pass(id, HOUR);
    await t.add(id, "a1", 1);
    const lost = await t.builder(id);
    assert.deepEqual([lost.state, lost.returnsAt], ["lost", null]);
    await t.pass(id, DAY + HOUR);
    assert.equal((await t.builder(id)).state, "lost");
    await qaRemoveUnit(t.world, id, raiderId);
    assert.equal((await t.builder(id)).state, "at_hold");
  });

  /** Guards the frozen seat: every change is refused, and what is queued goes on. */
  it("refuses a frozen seat's changes and runs its queue on", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    const id = await t.game({}, { accountIds: [account?.accountId ?? ""] });
    const [a1, hub] = await threeJobs(id);
    await qaKickSeat(t.world, id, 0);
    await assert.rejects(t.add(id, "a1"), refusal(409, "seat_frozen"));
    await assert.rejects(moveJob(t.world, { ...act(id, hub), before: null }), refusal(409, "seat_frozen"));
    await assert.rejects(removeJob(t.world, act(id, a1)), refusal(409, "seat_frozen"));
    await assert.rejects(resumeJob(t.world, act(id, a1)), refusal(409, "seat_frozen"));
    await t.pass(id, 2 * HOP + REPAIR);
    assert.equal((await t.builder(id)).travel?.destination, "hub");
  });

  /** Guards another seat's queue: its job answers like one that does not exist, to every command, and stays. */
  it("answers another seat's job as if it did not exist", async () => {
    const id = await t.game();
    const [a1, hub] = await threeJobs(id);
    const missing = randomUUID();
    for (const jobId of [a1, hub, missing, "junk"]) {
      for (const call of [
        (): Promise<void> => moveJob(t.world, { ...act(id, jobId, 1), before: null }),
        (): Promise<void> => removeJob(t.world, act(id, jobId, 1)),
        (): Promise<void> => resumeJob(t.world, act(id, jobId, 1)),
      ]) {
        await assert.rejects(call(), refusal(404, "job_not_found"));
      }
    }
    const own = await (async (): Promise<string> => {
      await t.damage(id, "a2");
      return t.add(id, "a2", 1);
    })();
    await assert.rejects(moveJob(t.world, { ...act(id, own, 1), before: hub }), refusal(404, "job_not_found"));
    assert.deepEqual(await t.queue(id), ["a1", "hub", "b1"]);
  });

  /** Guards an account that does not hold the seat (a stranger, or one just kicked): refused like a non-member. */
  it("refuses an account that does not hold the seat", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    const id = await t.game({}, { accountIds: [account?.accountId ?? ""] });
    const [a1, hub] = await threeJobs(id);
    const stranger = { gameId: id, seat: 0, accountId: randomUUID(), jobId: hub };
    await assert.rejects(moveJob(t.world, { ...stranger, before: a1 }), refusal(404, "game_not_found"));
    await assert.rejects(removeJob(t.world, stranger), refusal(404, "game_not_found"));
    await assert.rejects(resumeJob(t.world, stranger), refusal(404, "game_not_found"));
    await assert.rejects(
      addRepair(t.world, { ...stranger, space: "b1", idempotencyKey: randomUUID() }),
      refusal(404, "game_not_found"),
    );
    assert.deepEqual(await t.queue(id), ["a1", "hub", "b1"]);
  });

  /** Guards the routes: the seat comes from the signed-in account, whatever the body says, and each command works. */
  it("serves the queue routes for the account's own seat only", async () => {
    const app = await buildApp({ config: testConfig(), pool: t.db.pool, wall: t.wall });
    try {
      const register = async (name: string): Promise<{ account_id: string; token: string }> =>
        (await app.inject({ method: "POST", url: "/accounts", payload: { name } })).json();
      const alice = await register("Alice");
      const bob = await register("Bob");
      const id = await t.game({}, { accountIds: [alice.account_id, bob.account_id] });
      await t.damage(id, "a1", "hub", "b1");
      const post = async (who: string, path: string, payload: object = {}): Promise<[number, unknown]> => {
        const response = await app.inject({
          method: "POST", url: `/games/${id}/builds${path}`, headers: { authorization: `Bearer ${who}` }, payload,
        });
        return [response.statusCode, response.json()];
      };
      const jobs: string[] = [];
      for (const space of ["a1", "hub", "b1"]) {
        const [status, body] = await post(alice.token, "", { space, idempotencyKey: randomUUID(), seat: 1 });
        assert.equal(status, 200);
        jobs.push((body as { jobId: string }).jobId);
      }
      assert.deepEqual(await t.queue(id, 1), []);
      assert.equal((await post(bob.token, `/${jobs[2] as string}/remove`, { seat: 0 }))[0], 404);
      assert.equal((await post(bob.token, `/${jobs[2] as string}/move`, { before: null }))[0], 404);
      assert.equal((await post(alice.token, `/${jobs[2] as string}/move`, {}))[0], 400);
      assert.equal((await post(alice.token, `/${jobs[2] as string}/move`, { before: jobs[1] }))[0], 200);
      assert.deepEqual(await t.queue(id), ["a1", "b1", "hub"]);
      assert.equal((await post(alice.token, `/${jobs[2] as string}/remove`))[0], 200);
      assert.equal((await post(alice.token, `/${jobs[1] as string}/resume`))[0], 200);
      assert.deepEqual(await t.queue(id), ["a1", "hub"]);
    } finally {
      await app.close();
    }
  });

  /** Guards the queue and what a Builder does being its owner's only: another seat's view holds no trace of either. */
  it("sends the queue, the job and the finish time to the owner only", async () => {
    const id = await t.game({ vision_radius_hops: 9 });
    const [a1] = await threeJobs(id);
    await t.pass(id, HOP);
    const other = await t.view(id, 1);
    assert.deepEqual(other.builds, []);
    assert.deepEqual(other.units.builders.map((one) => one.state), ["at_hold"]);
    assert.deepEqual(other.units.otherBuilders, [{ seat: 0, space: "a1", travel: null }]);
    assert.equal(JSON.stringify(other).includes(a1), false);
    assert.equal((await t.view(id, 0)).builds.length, 3);
  });

  /** Guards what others see, the same as of a bearer: in vision and away from its hold, with its step and destination. */
  it("shows another seat's Builder like a bearer", async () => {
    const id = await t.game({ vision_radius_hops: 1 });
    await t.damage(id, "a1", "hub");
    const others = async (): Promise<unknown> => (await t.view(id, 2)).units.otherBuilders;
    await t.add(id, "hub");
    assert.deepEqual(await others(), [], "at A_hold, out of seat 2's sight");
    await t.pass(id, 2 * HOP);
    assert.deepEqual(await others(), [], "a2 is out of sight too");
    await t.pass(id, HOP);
    assert.deepEqual(await others(), [], "hub is two hops from C_hold");
    const near = await t.game({ vision_radius_hops: 2 });
    await t.damage(near, "hub");
    await t.add(near, "hub");
    await t.pass(near, 2 * HOP);
    assert.deepEqual((await t.view(near, 2)).units.otherBuilders, []);
    await t.pass(near, HOP);
    assert.deepEqual((await t.view(near, 2)).units.otherBuilders, [{ seat: 0, space: "hub", travel: null }]);
  });

  /** Guards the hold: another seat's Builder is not shown there, idle or working, though the space is in vision. */
  it("never shows another seat's Builder at its own hold", async () => {
    const id = await t.game({ vision_radius_hops: 9 });
    assert.deepEqual((await t.view(id, 1)).units.otherBuilders, []);
    await t.damage(id, "A_hold");
    await t.add(id, "A_hold");
    assert.equal((await t.builder(id)).state, "working");
    assert.deepEqual((await t.view(id, 1)).units.otherBuilders, []);
  });

  /** Guards Builders giving no vision, and their owner seeing them live outside it. */
  it("gives no vision, and its owner sees it anywhere", async () => {
    const id = await t.game({ vision_radius_hops: 1 });
    const before = (await t.view(id)).vision;
    await t.damage(id, "b1");
    await t.add(id, "b1");
    await t.pass(id, 5 * HOP);
    const seen = await t.view(id);
    assert.deepEqual(seen.vision, before);
    assert.equal((await t.builder(id)).space, "b1");
  });
});
