/** Covers the per-seat view: the pure fog rules in `buildView` (vision radius, the bearer-in-vision-space rule, other seats' bearers, bearer counts, undelivered message bodies), and `GET /games/:id/view` end to end (authentication, the identical 404 for unknown games and unheld seats, settling before building, revision and serverTime, and that seat A's messages to B never appear in seat C's view at any time). */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { bearerHandlers, sendMessage } from "../src/world/bearers.ts";
import type { MessageView } from "../src/world/bearers.ts";
import { createGame } from "../src/world/game.ts";
import { EDGES, SEAT_HOLDS, hopDistances, FIXTURE_WORLD } from "./fixtures/map.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { buildView } from "../src/world/view.ts";
import { visionOf } from "../src/world/vision.ts";
import type { BearerState, SeatView, WorldSnapshot } from "../src/world/view.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { FLAT_GROUND, createTestDatabase, testConfig, townNamesOf } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP } from "./fixtures/map.ts";

/** A bearer hop on flat ground (`FLAT_GROUND`): 10 minutes. */
const HOP_MS = 600_000;
const SECRET = "the-secret-body";

function atHold(seat: number, slot: number): BearerState {
  return {
    seat, slot, state: "at_hold", messageId: null, orderId: null, route: null,
    fromIndex: null, toIndex: null, departedAt: null, arrivesAt: null, pausedAt: null, waitingOutside: false, lostUntil: null,
  };
}

/** A bearer outbound on route[fromIndex] to route[fromIndex + 1]. */
function travelling(seat: number, slot: number, route: BearerState["route"], fromIndex: number): BearerState {
  return {
    seat, slot, state: "outbound", messageId: "00000000-0000-4000-8000-000000000001", orderId: null, route,
    fromIndex, toIndex: fromIndex + 1, departedAt: 0, arrivesAt: HOP_MS, pausedAt: null, waitingOutside: false, lostUntil: null,
  };
}

function message(fromSeat: number, toSeat: number, deliveredAt: number | null): MessageView {
  return { id: randomUUID(), fromSeat, toSeat, body: SECRET, sentAt: 0, deliveredAt };
}

function snapshot(bearers: BearerState[], messages: MessageView[] = [], radius = 2): WorldSnapshot {
  return {
    serverTime: 5, clockSpeed: 1, clockPaused: false, revision: 3, refreshIntervalMs: null,
    config: { ...DEFAULT_RULESET, vision_radius_hops: radius }, map: FIXTURE_WORLD,
    bearers, units: [], builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], supply: [], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null, damaged: new Set(), damagedPlaces: [], roads: [], messages, sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null },
  };
}

describe("buildView (pure fog rules)", () => {
  /** Guards the view contract: serverTime, revision, the caller's seat, the whole map and the caller's own bearers. */
  it("returns the envelope, the whole map and the caller's own bearers", () => {
    const view = buildView(snapshot([atHold(0, 0), atHold(0, 1), atHold(1, 0)]), 0);
    assert.equal(view.serverTime, 5);
    assert.equal(view.revision, 3);
    assert.equal(view.seat, 0);
    assert.equal(view.map.spaces.length, 9);
    assert.equal(view.map.edges.length, 7);
    assert.deepEqual(view.units.bearers.map((b) => b.slot), [0, 1]);
    assert.equal(view.units.bearers[0]?.travel, null);
  });

  /** Guards the clock fields: the snapshot's speed and paused flag are copied into the view, the same for every seat. */
  it("passes the clock speed and paused flag through unchanged for every seat", () => {
    for (const [clockSpeed, clockPaused] of [[1, false], [60, false], [0.5, true]] as const) {
      for (const seat of [0, 1, 2]) {
        const view = buildView({ ...snapshot([atHold(0, 0)]), clockSpeed, clockPaused }, seat);
        assert.equal(view.clockSpeed, clockSpeed);
        assert.equal(view.clockPaused, clockPaused);
      }
    }
  });

  /** Guards the refresh field: the snapshot's interval (a number or null) is copied into the view, the same for every seat, and is the only new thing in it. */
  it("passes the refresh interval through unchanged for every seat", () => {
    for (const interval of [null, 500, 60_000]) {
      for (const seat of [0, 1, 2]) {
        const view = buildView({ ...snapshot([atHold(0, 0)]), refreshIntervalMs: interval }, seat);
        assert.equal(view.refreshIntervalMs, interval);
      }
    }
  });

  /** Guards the owner's live view: own bearers carry the edge, departure, arrival and destination for animation. */
  it("shows own travelling bearers with edge, times and destination", () => {
    const route = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const view = buildView(snapshot([travelling(0, 0, route, 1)]), 0);
    assert.deepEqual(view.units.bearers[0]?.travel, {
      from: "a1", to: "a2", departedAt: 0, arrivesAt: HOP_MS, destination: "B_hold",
    });
  });

  /** Guards the bearer-count rule: other seats' bearers waiting at their holds are not in the view at all. */
  it("never reveals another seat's bearer count", () => {
    const view = buildView(snapshot([atHold(0, 0), atHold(1, 0), atHold(1, 1), atHold(2, 0)]), 0);
    assert.deepEqual(view.units.others, []);
    assert.equal(JSON.stringify(view).includes('"slot":1'), false);
  });

  /** Guards the bearer-count rule where it can actually fail: seat 1's hold is INSIDE seat 0's vision, so its waiting bearers (two of them) must still not appear in `others`, and nothing about them (seat, slot, count) leaks. Fails if bearers waiting at a hold are listed once their hold is visible. */
  it("hides another seat's waiting bearers even when that seat's hold is in vision", () => {
    const radius = 10;
    assert.ok(visionOf(snapshot([], [], radius), 0).has("B_hold"), "control: seat 1's hold must be in vision");
    const view = buildView(snapshot([atHold(0, 0), atHold(1, 0), atHold(1, 1), atHold(2, 0)], [], radius), 0);
    assert.deepEqual(view.units.others, []);
    assert.deepEqual(view.units.bearers.map((b) => b.slot), [0]);
    const text = JSON.stringify(view.units);
    assert.equal(text.includes('"slot":1'), false);
    assert.equal(text.includes('"seat":1'), false);
    assert.equal(text.includes('"seat":2'), false);
  });

  /** Guards the vision rule: another seat's bearer inside the radius is shown by position and destination only. */
  it("shows a foreign bearer inside vision with no slot, message or state", () => {
    // Seat 1's bearer going from B_hold toward A_hold: on b1>b2 is 3 hops from A's hold... use radius 4 to include it.
    const route = ["B_hold", "b1", "b2", "hub", "a2", "a1", "A_hold"] as const;
    const view = buildView(snapshot([travelling(1, 0, route, 2)], [], 4), 0);
    assert.equal(view.units.others.length, 1);
    assert.deepEqual(view.units.others[0], {
      seat: 1,
      travel: { from: "b2", to: "hub", departedAt: 0, arrivesAt: HOP_MS, destination: "A_hold" },
    });
    const text = JSON.stringify(view.units.others);
    assert.equal(text.includes("messageId"), false);
    assert.equal(text.includes("slot"), false);
  });

  /** Guards the fog: a foreign bearer outside the radius is absent. */
  it("hides a foreign bearer outside vision", () => {
    const route = ["B_hold", "b1", "b2", "hub", "a2", "a1", "A_hold"] as const;
    // The bearer is in b1, 4 hops from A_hold; radius 2 cannot see it.
    const view = buildView(snapshot([travelling(1, 0, route, 1)], [], 2), 0);
    assert.deepEqual(view.units.others, []);
  });

  /** Guards MH-03 (2026-11-07): bearers have no vision. With radius 1, hub is in vision only if the own bearer on a1>a2 extends it (the old rule), so a foreign bearer on hub>a2 must stay hidden. */
  it("does not extend vision around the caller's own travelling bearer", () => {
    const own = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const theirs = ["C_hold", "c1", "hub", "a2", "a1", "A_hold"] as const;
    const bearers = [travelling(0, 0, own, 1), travelling(2, 0, theirs, 2)];
    assert.deepEqual(buildView(snapshot(bearers, [], 1), 0).units.others, []);
    // Control: with a radius that covers hub from the hold itself, the same foreign bearer is shown.
    assert.equal(buildView(snapshot(bearers, [], 3), 0).units.others.length, 1);
  });

  /** Guards that an own bearer leaves the view once it is beyond the hold's vision, with nothing about it left, and returns when back. */
  it("hides an own bearer outside vision and shows it again when it returns", () => {
    const route = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const out = buildView(snapshot([travelling(0, 0, route, 1)], [], 2), 0);
    assert.equal(out.units.bearers.length, 1);
    // The bearer is on a2>hub and still in a2 (2 hops): visible. Once on hub>b2 it is in hub (3 hops): hidden.
    assert.equal(buildView(snapshot([travelling(0, 0, route, 2)], [], 2), 0).units.bearers.length, 1);
    const gone = buildView(snapshot([travelling(0, 0, route, 3)], [], 2), 0);
    assert.deepEqual(gone.units.bearers, []);
    const text = JSON.stringify(gone.units);
    assert.equal(text.includes("00000000-0000-4000-8000-000000000001"), false);
    assert.equal(text.includes("outbound"), false);
    assert.equal(text.includes("hub"), false);
    const returning: BearerState = {
      ...travelling(0, 0, route, 3), state: "returning", fromIndex: 3, toIndex: 2,
    };
    assert.equal(buildView(snapshot([returning], [], 2), 0).units.bearers.length, 0);
    const back: BearerState = { ...returning, fromIndex: 2, toIndex: 1 };
    const seen = buildView(snapshot([back], [], 2), 0);
    assert.equal(seen.units.bearers[0]?.state, "returning");
    assert.equal(seen.units.bearers[0].travel?.destination, "A_hold");
  });

  /** Guards that a hidden own bearer is only dropped from the bearer list; a bearer at the hold stays visible even at radius 0, and other bearers are unaffected. */
  it("keeps own bearers at the hold visible while a travelling one is hidden", () => {
    const route = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const view = buildView(snapshot([atHold(0, 0), travelling(0, 1, route, 3)], [], 2), 0);
    assert.deepEqual(view.units.bearers.map((b) => b.slot), [0]);
    assert.deepEqual(buildView(snapshot([atHold(0, 0)], [], 0), 0).units.bearers.map((b) => b.slot), [0]);
  });

  /** Guards that the other seat's view is unchanged: a bearer hidden from its owner is still shown to a seat whose hold sees it. */
  it("leaves the other seat's view unchanged", () => {
    const route = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const bearers = [travelling(0, 0, route, 4)];
    // Seat 0 bearer in b2: 4 hops from A_hold, hidden from its owner at radius 3; 2 hops from B_hold, shown to seat 1.
    assert.deepEqual(buildView(snapshot(bearers, [], 3), 0).units.bearers, []);
    const seenByB = buildView(snapshot(bearers, [], 3), 1).units.others;
    assert.equal(seenByB.length, 1);
    assert.equal(seenByB[0]?.seat, 0);
  });

  /** Guards that a bearer hidden from its owner and from seat 1 changes nothing in seat 1's view. */
  it("gives the other seat an identical view with and without a hidden bearer", () => {
    const route = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
    const hidden = travelling(0, 0, route, 2);
    const withBearer = buildView(snapshot([atHold(1, 0), hidden], [], 2), 1);
    const without = buildView(snapshot([atHold(1, 0)], [], 2), 1);
    assert.deepEqual(withBearer.units.bearers, without.units.bearers);
    assert.deepEqual(withBearer.units.others, without.units.others);
  });

  /** Guards message secrecy: an undelivered message is never in the recipient's view, and the sender sees it. */
  it("hides undelivered messages from the recipient and shows them to the sender", () => {
    const messages = [message(0, 1, null)];
    assert.equal(buildView(snapshot([], messages), 1).messages.length, 0);
    assert.equal(buildView(snapshot([], messages), 2).messages.length, 0);
    assert.equal(buildView(snapshot([], messages), 0).messages.length, 1);
  });

  /** Guards delivery: a delivered message is visible to its sender and recipient but not to a third seat. */
  it("shows a delivered message only to sender and recipient", () => {
    const messages = [message(0, 1, 100)];
    assert.equal(buildView(snapshot([], messages), 0).messages.length, 1);
    assert.equal(buildView(snapshot([], messages), 1).messages.length, 1);
    assert.equal(JSON.stringify(buildView(snapshot([], messages), 2)).includes(SECRET), false);
  });
});

describe("buildView (a bearer is shown when the space it is in is in vision)", () => {
  const out = ["A_hold", "a1", "a2", "hub", "b2", "b1", "B_hold"] as const;
  const inbound = ["B_hold", "b1", "b2", "hub", "a2", "a1", "A_hold"] as const;

  /** Guards the 2-hop example at radius 2: an own outbound bearer is seen in A_hold, a1 and a2 and hidden once it is in hub. */
  it("shows an own outbound bearer through a2 and hides it from hub", () => {
    for (const [index, shown] of [[0, true], [1, true], [2, true], [3, false]] as const) {
      const bearers = buildView(snapshot([travelling(0, 0, out, index)], [], 2), 0).units.bearers;
      assert.equal(bearers.length, shown ? 1 : 0, `outbound from index ${String(index)}`);
    }
  });

  /** Guards symmetry: an ally's inbound bearer first appears in a2, the same distance at which an outbound one disappears. */
  it("shows an ally's inbound bearer first in a2, symmetric with outbound", () => {
    // Index 3 is hub (3 hops), 4 is a2 (2 hops), 5 is a1 (1 hop).
    for (const [index, shown] of [[2, false], [3, false], [4, true], [5, true]] as const) {
      const others = buildView(snapshot([travelling(1, 0, inbound, index)], [], 2), 0).units.others;
      assert.equal(others.length, shown ? 1 : 0, `inbound from index ${String(index)}`);
    }
  });

  /** Guards that the far end is ignored in one direction: the bearer is in a2 (in vision) while its road's far end hub is outside, and it is shown with its full travel. */
  it("shows a bearer whose current space is in vision even though its far end is not", () => {
    const view = buildView(snapshot([travelling(0, 0, out, 2)], [], 2), 0);
    assert.deepEqual(view.units.bearers[0]?.travel, {
      from: "a2", to: "hub", departedAt: 0, arrivesAt: HOP_MS, destination: "B_hold",
    });
  });

  /** Guards the other direction: a bearer in hub (outside vision) heading to a2 (inside vision) is hidden, own and foreign. */
  it("hides a bearer whose current space is outside vision even though its far end is inside", () => {
    const own: BearerState = { ...travelling(0, 0, out, 3), state: "returning", fromIndex: 3, toIndex: 2 };
    const view = buildView(snapshot([own, travelling(1, 0, inbound, 3)], [], 2), 0);
    assert.deepEqual(view.units.bearers, []);
    assert.deepEqual(view.units.others, []);
  });

  /** Guards that a hidden bearer leaves nothing in the serialized view: no seat, message id, state or space names beyond the map. */
  it("leaks nothing about a hidden bearer", () => {
    const hidden = buildView(snapshot([travelling(1, 0, inbound, 3), travelling(0, 0, out, 3)], [], 2), 0);
    const plain = buildView(snapshot([], [], 2), 0);
    assert.deepEqual(hidden, plain);
  });

  /** Guards the ally-inbound direction against the old "both ends of the road" rule: seat 1's returning bearer is in a2 (inside the radius-2 vision of seat 0) heading for hub (outside), so it must be shown, with its full travel. The old rule hid it. */
  it("shows an ally's bearer in a2 even though its far end hub is outside vision", () => {
    const home: BearerState = { ...travelling(1, 0, inbound, 4), state: "returning", fromIndex: 4, toIndex: 3 };
    const others = buildView(snapshot([home], [], 2), 0).units.others;
    assert.deepEqual(others, [{
      seat: 1, travel: { from: "a2", to: "hub", departedAt: 0, arrivesAt: HOP_MS, destination: "B_hold" },
    }]);
  });

  /** Guards the rule exhaustively: for vision radius 0 to 3, every observer seat, every bearer seat, every road in both directions, outbound and returning, plus waiting at the hold, a bearer is in the view exactly when the space it is in (the space it left, or its hold while waiting) is within the radius of the observer's hold. Other seats' waiting bearers are never in the view. */
  it("shows a bearer exactly when the space it is in is within the observer's radius", () => {
    for (let radius = 0; radius <= 3; radius += 1) {
      for (let observer = 0; observer < SEAT_HOLDS.length; observer += 1) {
        const hops = hopDistances(SEAT_HOLDS[observer] as SpaceId);
        const inVision = (space: SpaceId): boolean => (hops.get(space) ?? Infinity) <= radius;
        for (let owner = 0; owner < SEAT_HOLDS.length; owner += 1) {
          const cases: { label: string; bearer: BearerState; space: SpaceId; expected: boolean }[] = [{
            label: "waiting", bearer: atHold(owner, 0), space: SEAT_HOLDS[owner] as SpaceId,
            expected: owner === observer,
          }];
          for (const edge of EDGES) {
            for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]] as const) {
              const out = travelling(owner, 0, [from, to], 0);
              const back: BearerState = { ...travelling(owner, 0, [to, from], 1), state: "returning", toIndex: 0 };
              cases.push({ label: `outbound ${from}>${to}`, bearer: out, space: from, expected: inVision(from) });
              cases.push({ label: `returning ${from}>${to}`, bearer: back, space: from, expected: inVision(from) });
            }
          }
          for (const { label, bearer, space, expected } of cases) {
            const units = buildView(snapshot([bearer], [], radius), observer).units;
            const shown = units.bearers.length + units.others.length;
            const where = `radius ${String(radius)}, observer ${String(observer)}, owner ${String(owner)}, ${label} in ${space}`;
            assert.equal(shown, expected ? 1 : 0, where);
          }
        }
      }
    }
  });
});

describe("GET /games/:id/view", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let app: FastifyInstance;
  let gameId: string;
  let world: WorldDeps;
  const tokens: string[] = [];

  async function view(
    token: string | null,
    id: string = gameId,
    query = "",
  ): Promise<{ status: number; body: SeatView }> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${id}/view${query}`,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    });
    return { status: response.statusCode, body: response.json<SeatView>() };
  }

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: { ...bearerHandlers } };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1, ruleset: FLAT_GROUND });
    tokens.length = 0;
    for (const [index, name] of ["Alice", "Bob", "Cy"].entries()) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId, index, registered.account_id,
      ]);
    }
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function send(from: number, to: number, body = SECRET): Promise<void> {
    await sendMessage(world, { gameId, fromSeat: from, toSeat: to, body, accountId: NO_PLAYER, idempotencyKey: randomUUID() });
  }

  /** Guards authentication: no token is a 401 and never a view. */
  it("requires authentication", async () => {
    assert.equal((await view(null)).status, 401);
  });

  /** Guards the order of checks: without a token, `since` (present, matching or invalid) gets the same 401 as no `since`, so it is never parsed or compared before authentication. */
  it("gives an unauthenticated call the same 401 whatever since says", async () => {
    const plain = await view(null);
    assert.equal(plain.status, 401);
    const current = (await view(tokens[0] as string)).body.revision;
    for (const query of [`?since=${String(current)}`, "?since=999", "?since=nonsense", "?since="]) {
      assert.deepEqual(await view(null, gameId, query), plain, query);
    }
  });

  /** Guards the access check: an unknown game, a malformed id and a game the caller holds no seat in give the same 404. */
  it("returns an identical 404 for unknown games and games without a seat", async () => {
    const stranger = await app.inject({ method: "POST", url: "/accounts", payload: { name: "Eve" } });
    const eve = stranger.json<{ token: string }>().token;
    const unheld = await view(eve);
    const unknown = await view(tokens[0] as string, randomUUID());
    const malformed = await view(tokens[0] as string, "not-a-uuid");
    assert.equal(unheld.status, 404);
    assert.deepEqual(unheld.body, { error: { code: "game_not_found", message: "That game does not exist." } });
    assert.deepEqual(unknown, unheld);
    assert.deepEqual(malformed, unheld);
  });

  /** Guards that an account sees only its own seat, whatever seat number it might try to claim. */
  it("returns each account its own seat's view", async () => {
    for (const seat of [0, 1, 2]) {
      const result = await view(tokens[seat] as string);
      assert.equal(result.status, 200);
      assert.equal(result.body.seat, seat);
      assert.equal(result.body.units.bearers.length, 2);
    }
  });

  /** Guards settling: a bearer that arrived while nobody looked is delivered by the time the view is built. */
  it("settles the game before building the view", async () => {
    await send(0, 1);
    wall.advance(6 * HOP_MS);
    const bob = await view(tokens[1] as string);
    assert.equal(bob.body.messages.length, 1);
    assert.equal(bob.body.messages[0]?.body, SECRET);
    assert.equal(bob.body.serverTime, 6 * HOP_MS);
  });

  /** Guards the revision: repeated views of an unchanged world keep it, and a world change raises it. */
  it("changes the revision only when the world changes", async () => {
    const first = await view(tokens[0] as string);
    wall.advance(1000);
    const second = await view(tokens[0] as string);
    assert.equal(second.body.revision, first.body.revision);
    assert.equal(second.body.serverTime, first.body.serverTime + 1000);
    await send(0, 1);
    const third = await view(tokens[0] as string);
    assert.ok(third.body.revision > second.body.revision);
  });

  /** Guards message secrecy over HTTP: the recipient sees nothing until delivery, then the body; bearer details stay hidden. */
  it("keeps an undelivered message out of the recipient's view until delivery", async () => {
    await send(0, 1);
    const sender = await view(tokens[0] as string);
    assert.equal(sender.body.messages.length, 1);
    wall.advance(6 * HOP_MS - 1);
    const early = await view(tokens[1] as string);
    assert.equal(JSON.stringify(early.body).includes(SECRET), false);
    wall.advance(1);
    assert.equal((await view(tokens[1] as string)).body.messages.length, 1);
  });

  /** Guards the third seat: A to B messages never appear in C's view at any time, and C never learns bearer counts. */
  it("never shows A-to-B messages to seat C at any time", async () => {
    await send(0, 1);
    for (let step = 0; step <= 14; step += 1) {
      const cy = await view(tokens[2] as string);
      assert.equal(cy.status, 200);
      assert.equal(JSON.stringify(cy.body).includes(SECRET), false, `step ${String(step)}`);
      assert.deepEqual(cy.body.messages, []);
      assert.equal(cy.body.units.bearers.length, 2);
      assert.ok(cy.body.units.others.every((other) => other.seat !== 2));
      wall.advance(HOP_MS / 2);
    }
  });

  /** Guards the bearer-count rule over HTTP: with every bearer at home, a seat sees no foreign bearers at all. */
  it("shows no foreign bearers when none are away", async () => {
    const alice = await view(tokens[0] as string);
    assert.deepEqual(alice.body.units.others, []);
  });

  /** Guards the fog over HTTP: once a seat's own bearer is beyond its hold's vision it is missing from the view entirely (no slot, message id, state, route or travel), and the other bearer stays. */
  it("omits a hidden own bearer from the view", async () => {
    await send(0, 1);
    const before = await view(tokens[0] as string);
    const messageId = before.body.messages[0]?.id as string;
    const flying = before.body.units.bearers.find((bearer) => bearer.messageId === messageId);
    assert.ok(flying);
    // After three hops it is on hub>b2 and in hub, 3 hops from A_hold (radius 2).
    wall.advance(3 * HOP_MS + 1000);
    const after = await view(tokens[0] as string);
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.units.bearers.map((bearer) => bearer.slot), [flying.slot === 0 ? 1 : 0]);
    assert.equal(after.body.units.bearers[0]?.state, "at_hold");
    const units = JSON.stringify(after.body.units);
    for (const hidden of [messageId, "outbound", "hub", `"slot":${String(flying.slot)}`]) {
      assert.equal(units.includes(hidden), false, hidden);
    }
  });

  /** Guards the unchanged reply: `since` equal to the current revision answers exactly revision, serverTime and unchanged, with no view data. */
  it("answers unchanged with exactly three fields when since is the current revision", async () => {
    await send(0, 1);
    const full = await view(tokens[0] as string);
    wall.advance(1000);
    const reply = await view(tokens[0] as string, gameId, `?since=${String(full.body.revision)}`);
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body, {
      unchanged: true,
      revision: full.body.revision,
      serverTime: full.body.serverTime + 1000,
    });
    assert.equal(JSON.stringify(reply.body).includes(SECRET), false);
  });

  /** Guards the full-view fallback: an older, a newer or a missing `since` sends the whole view. */
  it("sends the full view when since differs or is missing", async () => {
    await send(0, 1);
    const full = await view(tokens[0] as string);
    for (const query of ["", `?since=${String(full.body.revision - 1)}`, `?since=${String(full.body.revision + 1)}`, "?since=0000"]) {
      const result = await view(tokens[0] as string, gameId, query);
      assert.equal(result.status, 200, query);
      assert.deepEqual(result.body, full.body, query);
    }
  });

  /** Guards input checking: a `since` that is not a non-negative whole number gets the usual 400 error shape. */
  it("rejects an invalid since with a 400", async () => {
    for (const query of ["?since=", "?since=-1", "?since=1.5", "?since=abc", "?since=1e3", "?since=1&since=2", "?since=%201", "?since=99999999999999999999"]) {
      const result = await view(tokens[0] as string, gameId, query);
      assert.equal(result.status, 400, query);
      assert.deepEqual(result.body, {
        error: { code: "bad_request", message: "since must be a non-negative whole number." },
      });
    }
  });

  /** Guards that a non-member learns nothing from `since`: the same 404 as without it, for a matching, a wrong and an invalid value. */
  it("gives a non-member the same 404 whatever since says", async () => {
    const stranger = await app.inject({ method: "POST", url: "/accounts", payload: { name: "Eve" } });
    const eve = stranger.json<{ token: string }>().token;
    const current = (await view(tokens[0] as string)).body.revision;
    const plain = await view(eve);
    assert.equal(plain.status, 404);
    for (const query of [`?since=${String(current)}`, "?since=999", "?since=nonsense"]) {
      assert.deepEqual(await view(eve, gameId, query), plain, query);
    }
  });

  /** Guards that reading with `since` never moves the revision. */
  it("does not change the revision by reading with since", async () => {
    const before = await view(tokens[0] as string);
    const since = `?since=${String(before.body.revision)}`;
    await view(tokens[0] as string, gameId, since);
    await view(tokens[1] as string, gameId, since);
    const stored = await db.pool.query<{ revision: string }>("SELECT revision FROM games WHERE id = $1", [gameId]);
    assert.equal(Number(stored.rows[0]?.revision), before.body.revision);
    assert.equal((await view(tokens[0] as string)).body.revision, before.body.revision);
  });
});
