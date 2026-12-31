/**
 * What the server refused and hid before build sites (#506), which building must not loosen: repairs only on damaged
 * road spaces, once each; another seat's job found no more than one that never was; a frozen seat adding nothing;
 * Wagons only between a seat's own places; and no seat sent another's queue. These pass with and without #506. The
 * fixture map is the road `A_hold`-`a1`-`a2`-`hub`-`b2`-`b1`-`B_hold` with `c1` off `hub`.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createAccount } from "../src/accounts.ts";
import { AppError } from "../src/errors.ts";
import { removeJob } from "../src/world/builders.ts";
import { qaKickSeat } from "../src/world/qa.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand } from "../src/world/settle.ts";
import { scheduleEvent } from "../src/world/game.ts";
import { sendWagon } from "../src/world/wagons.ts";
import { BuilderWorld, TWO_FIRST } from "./builder-helpers.ts";

const refusal = (status: number, code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof AppError, String(error));
  assert.deepEqual([error.statusCode, error.code], [status, code]);
  return true;
};

describe("what was refused before build sites", () => {
  const t = new BuilderWorld();
  beforeEach(() => t.open());
  afterEach(() => t.close());

  const wagon = (id: string, seat: number, from: string, to: string): Promise<null> =>
    runCommand<null>(t.world, id, async ({ client, game, map, now }) => {
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      await sendWagon(client, { gameId: id, config: game.config, map, now, schedule }, {
        id: randomUUID(), seat, from, to, cargo: [],
      });
      return { value: null, changed: true };
    });

  /** Guards a repair needing damage, and one job for a space. */
  it("adds a repair only for a damaged space, once", async () => {
    const id = await t.game();
    await assert.rejects(t.add(id, "a1"), refusal(409, "not_damaged"));
    await assert.rejects(t.add(id, "nowhere"), refusal(400, "unknown_space"));
    await t.damage(id, "a1");
    await t.add(id, "a1");
    await assert.rejects(t.add(id, "a1"), refusal(409, "already_queued"));
  });

  /** Guards another seat's job answering as one that does not exist, and a frozen seat changing nothing. */
  it("keeps a queue to its own seat, and a frozen one as it is", async () => {
    const account = await createAccount(t.db.pool, "Alice", 10);
    assert.ok(account !== null);
    const { accountId } = account;
    const id = await t.game({}, { accountIds: [accountId] });
    await t.damage(id, "a1");
    const jobId = await t.add(id, "a1");
    await assert.rejects(
      removeJob(t.world, { gameId: id, seat: 1, accountId: NO_PLAYER, jobId }),
      refusal(404, "job_not_found"),
    );
    await qaKickSeat(t.world, id, 0);
    await assert.rejects(removeJob(t.world, { gameId: id, seat: 0, accountId: NO_PLAYER, jobId }), refusal(409, "seat_frozen"));
    assert.deepEqual(await t.queue(id), ["a1"]);
  });

  /** Guards a Wagon going from and to the seat's own hold and towns only. */
  it("sends no Wagon to or from another's place or a bare space", async () => {
    const id = await t.game({}, { map: TWO_FIRST });
    for (const [from, to] of [["A_hold", "b1"], ["A_hold", "B_hold"], ["A_hold", "hub"], ["b1", "A_hold"], ["hub", "a1"]]) {
      await assert.rejects(wagon(id, 0, from as string, to as string), refusal(400, "not_your_place"), `${String(from)} ${String(to)}`);
    }
  });

  /** Guards a queue being in its own seat's view only. */
  it("sends no seat another's queue", async () => {
    const id = await t.game();
    await t.damage(id, "a1", "hub");
    const jobs = [await t.add(id, "a1"), await t.add(id, "hub")];
    for (const seat of [1, 2]) {
      const seen = await t.view(id, seat);
      assert.deepEqual(seen.builds, []);
      for (const jobId of jobs) {
        assert.equal(JSON.stringify(seen).includes(jobId), false);
      }
    }
  });
});
