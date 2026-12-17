/**
 * The ally kick vote (#300, design MH-13): the majority with and without frozen seats and its 2-yes minimum, expiry,
 * one open vote per target, withdrawing, who is refused, the kick a passed vote makes, votes that pass because a freeze
 * shrank the electorate, and views that never say who started a vote or who voted.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { Json } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { DAY_MS, kickSeat } from "../src/world/inactivity.ts";
import { HOUR_MS, votesNeeded } from "../src/world/kick-votes.ts";
import type { KickVote } from "../src/world/kick-votes.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { startKickVote, voteYes, withdrawYes } from "../src/world/vote-commands.ts";
import type { VoteReply } from "../src/world/vote-commands.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, FIXTURE_WORLD } from "./fixtures/map.ts";

/** The default time a vote stays open. */
const OPEN = 48 * HOUR_MS;

interface Account {
  id: string;
  token: string;
}

describe("the ally kick vote", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  /** `accounts[i]` holds seat i of the current game. */
  let accounts: Account[];
  let gameId: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    accounts = [];
    await newGame(3);
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function register(name: string): Promise<Account> {
    const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
    const registered = response.json<{ account_id: string; token: string }>();
    return { id: registered.account_id, token: registered.token };
  }

  /**
   * Makes a game with `seats` held seats and points `gameId` at it. The fixed map has holds for 3 (milestone 5), so
   * further seats are bare rows: they can vote and be voted on, but have no view.
   */
  async function newGame(seats: number, ruleset: Partial<Ruleset> = {}): Promise<void> {
    while (accounts.length < seats) {
      accounts.push(await register(`Player ${String(accounts.length)}`));
    }
    const ids = accounts.slice(0, Math.min(seats, 3)).map((account) => account.id);
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, seats: Math.min(seats, 3), accountIds: ids, ruleset });
    for (let seat = 3; seat < seats; seat += 1) {
      await db.pool.query("INSERT INTO seats (game_id, index, account_id, hold_space) VALUES ($1, $2, $3, 'none')", [
        gameId,
        seat,
        (accounts[seat] as Account).id,
      ]);
    }
  }

  const command = (seat: number, key: string = randomUUID()): Parameters<typeof voteYes>[1] => ({
    gameId,
    fromSeat: seat,
    accountId: (accounts[seat] as Account).id,
    idempotencyKey: key,
    voteId: "",
  });
  const start = (seat: number, targetSeat: number, key?: string): Promise<VoteReply> =>
    startKickVote(world, { ...command(seat, key), targetSeat });
  const yes = (seat: number, voteId: string, key?: string): Promise<VoteReply> =>
    voteYes(world, { ...command(seat, key), voteId });
  const withdraw = (seat: number, voteId: string, key?: string): Promise<VoteReply> =>
    withdrawYes(world, { ...command(seat, key), voteId });

  async function freeze(seat: number): Promise<void> {
    await runCommand(world, gameId, async ({ client, game, now }) => {
      const schedule = (kind: string, dueAt: number, payload?: Json): Promise<void> =>
        scheduleEvent(client, gameId, kind, dueAt, payload);
      const kicked = await kickSeat({ client, gameId, config: game.config, map: FIXTURE_WORLD, now, schedule }, seat, "inactivity");
      return { value: kicked, changed: true };
    });
  }

  async function pass(ms: number): Promise<void> {
    wall.advance(ms);
    await settle(world, gameId);
  }

  /** The seats with no player, in order. */
  async function gone(): Promise<number[]> {
    const result = await db.pool.query<{ index: number }>(
      "SELECT index FROM seats WHERE game_id = $1 AND account_id IS NULL ORDER BY index",
      [gameId],
    );
    return result.rows.map((row) => row.index);
  }

  async function view(seat: number): Promise<SeatView> {
    const loaded = await loadView(world, gameId, seat, NO_PLAYER);
    assert.ok(loaded !== null);
    return loaded;
  }

  async function votes(seat: number): Promise<KickVote[]> {
    return (await view(seat)).kickVotes;
  }

  async function count(table: "kick_votes" | "kick_vote_yes" | "kick_vote_keys"): Promise<number> {
    return (await db.pool.query(`SELECT 1 FROM ${table}`)).rowCount ?? 0;
  }

  async function pendingExpiries(): Promise<number> {
    return (await db.pool.query("SELECT 1 FROM events WHERE kind = 'kick_vote_expiry'")).rowCount ?? 0;
  }

  async function revision(): Promise<number> {
    const result = await db.pool.query<{ revision: string }>("SELECT revision FROM games WHERE id = $1", [gameId]);
    return Number(result.rows[0]?.revision);
  }

  /** Guards the threshold: more than half of the other held seats, never fewer than 2. */
  it("needs more than half of the other held seats, and at least 2", () => {
    const others = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    assert.deepEqual(others.map(votesNeeded), [2, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  });

  for (let seats = 4; seats <= 12; seats += 1) {
    for (const frozen of [0, Math.floor(seats / 3)]) {
      /** Guards the majority end to end: one yes short kicks nobody, the next yes kicks; frozen seats do not count. */
      it(`kicks at the majority with ${String(seats)} seats, ${String(frozen)} frozen`, async () => {
        await newGame(seats);
        const silent = Array.from({ length: frozen }, (_, index) => seats - 1 - index);
        // Marked by hand: the kick needs a hold, which the fixed map has for seats 0 to 2 only.
        await db.pool.query(
          "UPDATE seats SET account_id = NULL, frozen_reason = 'qa' WHERE game_id = $1 AND index = ANY($2::int[])",
          [gameId, silent],
        );
        const needed = votesNeeded(seats - 1 - frozen);
        const { voteId } = await start(1, 0);
        for (let seat = 2; seat < needed; seat += 1) {
          await yes(seat, voteId);
        }
        const [open] = await votes(1);
        assert.deepEqual([open?.yes, open?.needed], [needed - 1, needed]);
        assert.deepEqual(await gone(), [...silent].reverse(), "one yes short");
        await yes(needed, voteId);
        assert.deepEqual(await gone(), [0, ...[...silent].reverse()]);
        assert.deepEqual(await votes(1), []);
      });
    }
  }

  /** Guards the 2-yes minimum: with 2 held seats a vote opens, shows 2 needed, cannot pass and expires. */
  it("cannot pass with only two held seats", async () => {
    await freeze(2);
    const { voteId } = await start(1, 0);
    await yes(1, voteId);
    assert.deepEqual(await votes(0), [{ voteId, target: 0, yes: 1, needed: 2, youVoted: false }]);
    assert.deepEqual(await gone(), [2]);
    await pass(OPEN);
    assert.deepEqual(await votes(1), []);
    assert.deepEqual(await gone(), [2]);
  });

  /** Guards the passed vote's effects: a vote kick in the log, a frozen seat, and the account out for good. */
  it("kicks through the same kick as inactivity and logs it as a vote kick", async () => {
    const { voteId } = await start(1, 0);
    await yes(2, voteId);
    assert.deepEqual((await view(1)).frozenSeats, [{ seat: 0, reason: "vote" }]);
    assert.equal(await loadView(world, gameId, 0, (accounts[0] as Account).id), null);
    const log = await db.pool.query<{ payload: unknown; outcome: unknown; actor: string }>(
      "SELECT payload, outcome, actor FROM event_log WHERE game_id = $1 AND kind = 'vote_kick'",
      [gameId],
    );
    assert.deepEqual(log.rows, [
      { payload: { seat: 0 }, outcome: { accountId: (accounts[0] as Account).id }, actor: "system" },
    ]);
    const kicked = await db.pool.query("SELECT 1 FROM kicked_accounts WHERE game_id = $1", [gameId]);
    assert.equal(kicked.rowCount, 1);
    assert.equal(await pendingExpiries(), 0, "nothing left to expire");
  });

  /** Guards expiry at the config time, and that a new vote can then be started. */
  it("expires a vote that did not pass, then takes a new one", async () => {
    const { voteId } = await start(1, 0);
    await pass(OPEN - 1);
    assert.equal((await votes(2)).length, 1);
    await pass(1);
    assert.deepEqual(await votes(2), []);
    await assert.rejects(yes(2, voteId), { statusCode: 404, code: "vote_not_found" });
    await assert.rejects(withdraw(1, voteId), { statusCode: 404, code: "vote_not_found" });
    assert.notEqual((await start(1, 0)).voteId, voteId);
    assert.deepEqual(await gone(), []);
  });

  /** Guards that the expiry time comes from the game's ruleset. */
  it("takes the expiry time from the ruleset", async () => {
    await newGame(3, { kick_vote_hours: 1 });
    await start(1, 0);
    await pass(HOUR_MS - 1);
    assert.equal((await votes(2)).length, 1);
    await pass(1);
    assert.deepEqual(await votes(2), []);
  });

  /** Guards one open vote per target, while other targets stay open to votes. */
  it("opens one vote per target", async () => {
    await start(1, 0);
    await assert.rejects(start(2, 0), { statusCode: 409, code: "vote_already_open" });
    await assert.rejects(start(1, 0), { statusCode: 409, code: "vote_already_open" });
    await start(0, 1);
    assert.deepEqual((await votes(2)).map((vote) => [vote.target, vote.yes]), [[0, 1], [1, 1]]);
  });

  /** Guards Must 2 and 3: taking back every yes leaves the vote open, still blocking a new one, until it expires. */
  it("keeps a vote with no yes left open until it expires", async () => {
    await newGame(5);
    const { voteId } = await start(1, 0);
    await yes(2, voteId);
    await withdraw(1, voteId);
    await withdraw(2, voteId);
    await withdraw(2, voteId);
    assert.deepEqual(await votes(2), [{ voteId, target: 0, yes: 0, needed: 3, youVoted: false }]);
    await assert.rejects(start(3, 0), { code: "vote_already_open" });
    await yes(3, voteId);
    assert.equal((await votes(2))[0]?.yes, 1, "a withdrawn vote still takes a yes");
    await pass(OPEN);
    await start(3, 0);
  });

  /** Guards that the target has no say: it cannot start a vote on itself, say yes or withdraw. */
  it("refuses the target's own vote", async () => {
    const refused = { statusCode: 409, code: "own_vote" };
    await assert.rejects(start(0, 0), refused);
    const { voteId } = await start(1, 0);
    await assert.rejects(yes(0, voteId), refused);
    await assert.rejects(withdraw(0, voteId), refused);
    assert.equal(await count("kick_vote_yes"), 1);
    assert.deepEqual(await gone(), []);
  });

  /** Guards who can be targeted: a held seat only, not a frozen, unfilled or unknown one. */
  it("refuses a vote against a seat that has no player", async () => {
    await freeze(0);
    await assert.rejects(start(1, 0), { statusCode: 409, code: "seat_frozen" });
    await db.pool.query("UPDATE seats SET account_id = NULL WHERE game_id = $1 AND index = 2", [gameId]);
    await assert.rejects(start(1, 2), { statusCode: 409, code: "seat_empty" });
    for (const seat of [-1, 3, 32_768, 1_000_000_000]) {
      await assert.rejects(start(1, seat), { statusCode: 404, code: "seat_not_found" }, String(seat));
    }
    assert.equal(await count("kick_votes"), 0);
    assert.equal(await count("kick_vote_keys"), 0, "a refusal stores no key");
  });

  /** Guards the routes: outsiders and a kicked account get the non-member 404 on all three, and change nothing. */
  it("refuses a non-member and a kicked account on every vote route", async () => {
    const { voteId } = await start(1, 0);
    await freeze(2);
    const mallory = await register("Mallory");
    for (const account of [mallory, accounts[2] as Account]) {
      for (const url of ["kick-votes", `kick-votes/${voteId}/yes`, `kick-votes/${voteId}/withdraw`]) {
        const response = await app.inject({
          method: "POST",
          url: `/games/${gameId}/${url}`,
          headers: { authorization: `Bearer ${account.token}` },
          payload: { targetSeat: 1, idempotencyKey: randomUUID() },
        });
        assert.equal(response.statusCode, 404, url);
        assert.equal(response.json<{ error: { code: string } }>().error.code, "game_not_found", url);
      }
    }
    await assert.rejects(yes(2, voteId), { code: "game_not_found" }, "the check inside the command");
    assert.equal(await count("kick_vote_keys"), 1);
    assert.equal(await count("kick_vote_yes"), 1);
  });

  /** Guards the frozen check itself, for a held seat still marked frozen: every vote command is refused, repeats too. */
  it("refuses a frozen seat's vote commands", async () => {
    const key = randomUUID();
    const { voteId } = await start(1, 0, key);
    await db.pool.query("UPDATE seats SET frozen_reason = 'vote' WHERE game_id = $1 AND index = 1", [gameId]);
    const refused = { statusCode: 409, code: "seat_frozen" };
    await assert.rejects(start(1, 2), refused);
    await assert.rejects(start(1, 0, key), refused);
    await assert.rejects(yes(1, voteId), refused);
    await assert.rejects(withdraw(1, voteId), refused);
  });

  /** Guards the other refusals: a finished game, a bad key, an unknown, malformed or other game's vote. */
  it("refuses bad keys, unknown votes and finished games", async () => {
    const first = gameId;
    const { voteId } = await start(1, 0);
    await assert.rejects(yes(2, voteId, "nope"), { statusCode: 400, code: "bad_request" });
    await assert.rejects(yes(2, randomUUID()), { statusCode: 404, code: "vote_not_found" });
    await assert.rejects(yes(2, "not-a-vote"), { statusCode: 404, code: "vote_not_found" });
    await newGame(3);
    await assert.rejects(yes(2, voteId), { statusCode: 404, code: "vote_not_found" });
    gameId = first;
    await db.pool.query("UPDATE games SET status = 'finished' WHERE id = $1", [gameId]);
    await assert.rejects(yes(2, voteId), { statusCode: 409, code: "game_finished" });
    await assert.rejects(start(1, 2), { statusCode: 409, code: "game_finished" });
    assert.deepEqual(await gone(), []);
  });

  /** Guards F2: a repeated key returns the first reply and does nothing, even after the vote or the yes is gone. */
  it("answers a repeated command without doing it again", async () => {
    await newGame(5);
    const startKey = randomUUID();
    const yesKey = randomUUID();
    const withdrawKey = randomUUID();
    const reply = await start(1, 0, startKey);
    assert.deepEqual(reply, { voteId: reply.voteId });
    const { voteId } = reply;
    await yes(2, voteId, yesKey);
    await withdraw(2, voteId, withdrawKey.toUpperCase());
    const before = await revision();
    assert.deepEqual(await yes(2, voteId, yesKey), reply, "the delayed yes does not come back");
    assert.equal((await votes(2))[0]?.yes, 1);
    await yes(2, voteId);
    assert.deepEqual(await withdraw(2, voteId, withdrawKey), reply);
    assert.equal((await votes(2))[0]?.yes, 2);
    assert.equal(await revision(), before + 1, "only the new yes changed anything");
    await pass(OPEN);
    assert.deepEqual(await start(1, 0, startKey), reply);
    assert.deepEqual(await votes(2), [], "no second vote");
  });

  /** Guards two last votes at once: one kick, and the later one finds the vote gone. */
  it("kicks once when two votes arrive together", async () => {
    await newGame(5);
    const { voteId } = await start(1, 0);
    await yes(2, voteId);
    const both = await Promise.allSettled([yes(3, voteId), yes(4, voteId)]);
    assert.deepEqual(both.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    assert.deepEqual(await gone(), [0]);
  });

  /** Guards two starts at once: one vote. */
  it("opens one vote when two starts arrive together", async () => {
    const both = await Promise.allSettled([start(1, 0), start(2, 0)]);
    assert.deepEqual(both.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(await count("kick_votes"), 1);
  });

  /** Guards a freeze of the target: its vote closes with its expiry, and nobody else is kicked. */
  it("closes the vote when its target freezes", async () => {
    await start(1, 0);
    await freeze(0);
    assert.deepEqual(await votes(1), []);
    assert.equal(await count("kick_votes"), 0);
    assert.equal(await pendingExpiries(), 0);
    assert.deepEqual(await gone(), [0]);
  });

  /** Guards "frozen seats neither vote nor count": a voter's yes leaves every tally when the voter freezes. */
  it("drops the yes of a seat that freezes", async () => {
    await newGame(6);
    const { voteId } = await start(1, 0);
    await yes(2, voteId);
    await freeze(1);
    assert.deepEqual(await votes(2), [{ voteId, target: 0, yes: 1, needed: 3, youVoted: true }]);
    assert.deepEqual(await gone(), [1]);
  });

  /** Guards the designer's rule for a smaller electorate, on the real inactivity path: the vote passes at once. */
  it("kicks at once when a freeze gives a vote its majority", async () => {
    await newGame(3);
    for (let seat = 3; seat < 5; seat += 1) {
      accounts.push(await register(`Late ${String(seat)}`));
    }
    await newGame(5);
    await pass(2 * DAY_MS);
    for (const seat of [0, 1]) {
      assert.ok((await loadView(world, gameId, seat, (accounts[seat] as Account).id)) !== null);
    }
    const { voteId } = await start(1, 0);
    await yes(3, voteId);
    assert.deepEqual(await gone(), []);
    // Seat 2 has not opened the game for 3 days: the other held seats drop from 4 to 3, so 2 yes are enough.
    await pass(DAY_MS);
    assert.deepEqual(await gone(), [0, 2]);
    assert.deepEqual((await view(1)).frozenSeats, [{ seat: 0, reason: "vote" }, { seat: 2, reason: "inactivity" }]);
  });

  /**
   * Guards the order and the re-check: the votes against seats 0 and 1 both get a majority when seat 2 freezes. The
   * older vote kicks first, and the newer one is counted again without that seat.
   */
  it("passes the oldest vote first and counts again after each kick", async () => {
    const run = async (firstTarget: 0 | 1): Promise<number[]> => {
      await newGame(5);
      const voters = { 0: [4, 3], 1: [0, 3] } as const;
      for (const target of firstTarget === 0 ? ([0, 1] as const) : ([1, 0] as const)) {
        const [starter, second] = voters[target];
        await yes(second, (await start(starter, target)).voteId);
      }
      assert.deepEqual(await gone(), []);
      await freeze(2);
      return gone();
    };
    // Seat 0 goes first: seat 1's vote loses seat 0's yes and stays open.
    assert.deepEqual(await run(0), [0, 2]);
    assert.equal((await votes(1))[0]?.yes, 1);
    // Seat 1 goes first: seat 0's vote keeps both yes, so it passes too.
    assert.deepEqual(await run(1), [0, 1, 2]);
  });

  /** Guards Must 4 and 5: each seat's view gives exactly the target, the tally and its own yes. */
  it("shows each seat the tally and only its own yes", async () => {
    await newGame(6);
    const { voteId } = await start(1, 0);
    await yes(3, voteId);
    const tally = { voteId, target: 0, yes: 2, needed: 3 };
    assert.deepEqual(await votes(0), [{ ...tally, youVoted: false }]);
    assert.deepEqual(await votes(1), [{ ...tally, youVoted: true }]);
    assert.deepEqual(await votes(2), [{ ...tally, youVoted: false }]);
    const response = await app.inject({
      method: "GET",
      url: `/games/${gameId}/view`,
      headers: { authorization: `Bearer ${(accounts[0] as Account).token}` },
    });
    assert.deepEqual(response.json<SeatView>().kickVotes, [{ ...tally, youVoted: false }]);
    for (const account of accounts) {
      assert.equal(response.body.includes(account.id), false);
    }
  });

  /**
   * Guards Must 5 as a whole: two games that differ only in who started the vote and who voted give a seat that did
   * not vote, and the target, identical views.
   */
  it("gives the same views whoever started and whoever voted", async () => {
    const run = async (starter: number, other: number): Promise<string[]> => {
      await newGame(6);
      const { voteId } = await start(starter, 0);
      await yes(other, voteId);
      const seen = [await view(0), await view(2)];
      return seen.map((one) => JSON.stringify(one).replaceAll(voteId, "vote"));
    };
    assert.deepEqual(await run(1, 3), await run(4, 5));
  });

  /** Guards the reply bodies: a command says which vote and nothing about the tally or whether it passed. */
  it("replies with the vote id alone, over the routes", async () => {
    const post = async (seat: number, url: string, fields: Record<string, unknown> = {}): Promise<unknown> => {
      const response = await app.inject({
        method: "POST",
        url: `/games/${gameId}/${url}`,
        headers: { authorization: `Bearer ${(accounts[seat] as Account).token}` },
        payload: { idempotencyKey: randomUUID(), ...fields },
      });
      return { status: response.statusCode, body: response.json<unknown>() };
    };
    const started = (await post(1, "kick-votes", { targetSeat: 0 })) as { body: { voteId: string } };
    const { voteId } = started.body;
    const ok = { status: 200, body: { voteId } };
    assert.deepEqual(started, ok);
    assert.deepEqual(await post(1, `kick-votes/${voteId}/withdraw`), ok);
    assert.deepEqual(await post(1, `kick-votes/${voteId}/yes`), ok);
    assert.deepEqual(await post(2, `kick-votes/${voteId}/yes`), ok);
    assert.deepEqual(await gone(), [0]);
    for (const [url, fields] of [
      ["kick-votes", { targetSeat: "1" }],
      ["kick-votes", { targetSeat: 1.5 }],
      ["kick-votes", { targetSeat: 2, idempotencyKey: 7 }],
      [`kick-votes/${voteId}/yes`, { idempotencyKey: null }],
      [`kick-votes/${voteId}/withdraw`, { idempotencyKey: null }],
    ] as const) {
      assert.equal(((await post(1, url, fields)) as { status: number }).status, 400, JSON.stringify(fields));
    }
  });
});
