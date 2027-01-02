/**
 * One test per row of the information-model table (`docs/design.md` section 6, issue #201), then a seeded property test
 * over many generated worlds. Each rule test checks the secret is absent from the seat that may not know it, and (as a
 * control) present where the table says it is shown, so a filter that hides everything fails too.
 *
 * Table row -> test (in the "information-model table" suite):
 *   1. Terrain, all infrastructure (including damage): everyone, always -> "row 1: ..."
 *   2. Own units, stockpiles, hold food, training queue: the owner, live -> "row 2: ..." (units; the rest is row 6)
 *   3. Allied units and their destinations: only inside vision, intel never reveals them -> "row 3: ..."
 *   4. Raiders and enemy warriors: vision and full intel -> "row 4: ..."
 *   5. Intel levels: each player sees only their own -> "row 5: ..."
 *   6. Others' stockpiles, hold food, unit counts, training queues: nobody but the owner -> "row 6: ..." (the supply, #502,
 *      is also in `supply.test.ts`; hold food and queues do not exist yet, so the test pins that no field outside the
 *      known list is in any view, and that unit counts are hidden)
 *   7. Market offers: everyone, live -> no test: the market is not built and no view carries offers. Add the test with it.
 *   8. A bearer in flight: anyone whose vision covers it; others get its next space as destination -> "row 8: ..."
 *   9. Message content: sender and recipient only -> "row 9: ..."
 *  10. Whether a message was delivered: the recipient at delivery; the sender once they see or the bearer is home
 *      -> "row 10: ..."
 *  11. Enemy pool size: nobody -> "row 11: ..."
 *  12. Siege timing, target and size: nobody until warriors are seen -> "row 12: ..." (no siege exists yet, so the test
 *      pins the field list and that unseen enemies change nothing)
 *  13. Final battle time: everyone, from the start -> no test: not built, no view field. Add the test with it.
 *  14. Whether a player is online or inactive: deferred in the table -> no test.
 *  15. Which towns are claimed, and by whom: everyone, at once, whatever their vision -> the property suite over generated
 *      worlds (and `town-claim.test.ts`); a town's goods stay its owner's (there too).
 *
 * The property suite (Must 2) checks the same rules over seeded worlds: pure `buildView` over many random snapshots
 * and the real HTTP view over a few random games. No view may hold a foreign slot, message id or body, a hidden unit,
 * an unseen enemy or another seat's intel.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { AppError } from "../src/errors.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import type { QueuedSend } from "../src/world/send-queue-store.ts";
import { sendMessage } from "../src/world/bearers.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { GOODS } from "../src/world/goods.ts";
import { BUILDING_KINDS } from "../src/world/buildings.ts";
import { RAW_GOODS } from "../src/world/town-store.ts";
import { FULL_INTEL } from "../src/world/intel.ts";
import { EDGES, SEAT_HOLDS, SPACES, cheapestPath, hopDistances, FIXTURE_WORLD, FIXTURE_MAP } from "./fixtures/map.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { createSandboxGame, qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { Rng } from "../src/world/rng.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { WorldMap } from "../src/world/game-map.ts";
import { setRoadCondition, setUnitDestination, spawnUnit, UNIT_KINDS } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { buildView } from "../src/world/view.ts";
import type { BearerState, BuilderState, BuildingState, JobState, FrozenSeat, SeatView, UnitState, WorldSnapshot } from "../src/world/view.ts";
import type { MessageView } from "../src/world/bearers.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { createTestDatabase, testConfig, visibleMessages, townNamesOf } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

/** The default bearer base hop time; terrain and roads then scale each real hop. */
const BEARER_HOP_MS = 600_000;
const SECRET = "the-hidden-body";
/** The outer town reserved for each seat of the generated worlds. */
const TOWN_SPACES = ["a2", "b1", "c1"] as const;
const TOWNS_WORLD = new WorldMap({
  ...FIXTURE_MAP,
  domains: FIXTURE_MAP.domains.map((domain, seat) => ({ ...domain, outerTowns: [TOWN_SPACES[seat] as SpaceId] })),
});
/** Every field a view may carry. A new field fails the tests until the designer's table says who may see it. */
const VIEW_KEYS = ["buildings", "builds", "clockPaused", "clockSpeed", "fights", "frozenSeats", "intel", "inviteCode", "isHost", "kickVotes", "losses", "map", "messages", "refreshIntervalMs", "requestChoices", "revision", "seat", "sendQueue", "serverTime", "supply", "towns", "training", "units", "upkeep", "vision", "wagons"];
const UNITS_KEYS = ["allies", "bearers", "builders", "enemies", "otherBuilders", "others", "own"];
const MAP_KEYS = ["buildAreas", "damaged", "damagedPlaces", "deposits", "edges", "places", "spaces", "terrain", "version"];
const UNIT_KEYS = ["id", "kind", "space", "travel"];
/** A Soldier's entry also says how it is (#416): the table gives this to its owner and to everyone who sees it. */
const SOLDIER_KEYS = [...UNIT_KEYS, "fighting", "health", "heldDestination", "maxHealth"].sort();
const unitKeys = (unit: { kind: string }): string[] => (unit.kind === "soldier" ? SOLDIER_KEYS : UNIT_KEYS);

/** What the world holds, for a check that no view says more than the table allows. */
interface Truth {
  /** `senderKnows`: whether the sender may be shown the delivery time (it saw the delivery, or the bearer is home). */
  messages: { id: string; body: string; from: number; to: number; delivered: boolean; senderKnows: boolean }[];
  /** Every bearer; `space` is the one space it is in (its hold while waiting, the space it left while travelling). */
  bearers: { seat: number; slot: number; away: boolean; space: SpaceId; lost: boolean }[];
  units: { id: string; seat: number; space: SpaceId }[];
  /** Every Wagon under way, in the space it left. */
  wagons: { id: string; seat: number; space: SpaceId }[];
  enemies: { id: string; space: SpaceId }[];
  /** Every Builder; `space` is null at its hold and while lost, `moving` while it is between spaces. */
  builders: { seat: number; slot: number; state: string; space: SpaceId | null; moving: boolean; repairing: SpaceId | null }[];
  /** Every order and message waiting for a bearer (#496); `secret` is a message's body or an order's unit id. */
  queued: { seat: number; id: string; secret: string }[];
  /** Every queued job and the seat whose queue it is in. */
  builds: { seat: number; id: string }[];
  /** Every site and building (#506); `onMap` once every seat may see it. */
  buildings: { seat: number; space: SpaceId; built: boolean; onMap: boolean }[];
  /** The owned towns. */
  towns: readonly { seat: number; space: string }[];
  /** The spaces with a running fight. */
  fights: Set<SpaceId>;
  /** Every damaged space. */
  damaged: Set<SpaceId>;
  /** Every destroyed unit and the seat that lost it. */
  losses: { seat: number; unitId: string }[];
  /** Every space each seat has an intel row on. */
  intelSpaces: Map<number, Set<SpaceId>>;
}

/**
 * The spaces seat `seat` sees: from its hold, its own units, its towns and its finished buildings. Written from the rule,
 * not from the server's helper.
 */
function oracleVision(seat: number, { units, towns, buildings }: Pick<Truth, "units" | "towns" | "buildings">): Set<SpaceId> {
  const seen = new Set<SpaceId>();
  const add = (from: SpaceId, radius: number): void => {
    for (const [space, hops] of hopDistances(from)) {
      if (hops <= radius) {
        seen.add(space);
      }
    }
  };
  add(SEAT_HOLDS[seat] as SpaceId, DEFAULT_RULESET.vision_radius_hops);
  for (const unit of units) {
    if (unit.seat === seat) {
      add(unit.space, DEFAULT_RULESET.unit_vision_radius_hops);
    }
  }
  for (const own of [...towns, ...buildings.filter((building) => building.built)]) {
    if (own.seat === seat) {
      seen.add(own.space as SpaceId);
    }
  }
  return seen;
}

/** How many of each kind of hidden or shown thing a check met, so a test can show its worlds were not empty. */
interface Tally {
  hiddenMessages: number;
  hiddenUnits: number;
  unseenEnemies: number;
  foreignIntel: number;
  hiddenBearers: number; lostBearers: number;
  shownBearers: number;
  hiddenDeliveries: number;
  shownFrozen: number;
  /** Raiders a seat may see only because they are fighting, and fighting ones it may not see. */
  fightShown: number;
  fightHidden: number;
  hiddenLosses: number;
  hiddenWagons: number;
  shownWagons: number;
  awayWagons: number;
  liveWagons: number;
  hiddenBuilders: number;
  shownBuilders: number;
  hiddenSites: number;
  shownSites: number;
  /** The seat's own sites out of its vision, and in it: whether it is told how far they are. */
  farSites: number;
  nearSites: number;
  hiddenJobs: number;
  /** Other seats' waiting orders and messages. */
  hiddenQueued: number;
  /** The seat's own Builders out of the hold and alive: out of its vision, and in it. */
  awayBuilders: number;
  liveBuilders: number;
}

function emptyTally(): Tally {
  return { hiddenMessages: 0, hiddenUnits: 0, unseenEnemies: 0, foreignIntel: 0, hiddenBearers: 0, lostBearers: 0, shownBearers: 0, hiddenDeliveries: 0, shownFrozen: 0, fightShown: 0, fightHidden: 0, hiddenLosses: 0, hiddenWagons: 0, shownWagons: 0, awayWagons: 0, liveWagons: 0, hiddenBuilders: 0, shownBuilders: 0, hiddenJobs: 0, hiddenQueued: 0, awayBuilders: 0, liveBuilders: 0, hiddenSites: 0, shownSites: 0, farSites: 0, nearSites: 0 };
}

function addTally(into: Tally, more: Tally): void {
  for (const key of Object.keys(into) as (keyof Tally)[]) {
    into[key] += more[key];
  }
}

/** Fails if `view` says anything the table does not let `seat` know. `label` names the world in the failure. */
function assertNoLeak(view: SeatView, seat: number, truth: Truth, label: string): Tally {
  const tally = emptyTally();
  const text = JSON.stringify(view);
  const vision = oracleVision(seat, truth);
  assert.deepEqual(Object.keys(view).sort(), VIEW_KEYS, `${label}: view fields`);
  assert.deepEqual(Object.keys(view.units).sort(), UNITS_KEYS, `${label}: unit lists`);
  assert.deepEqual(Object.keys(view.map).sort(), MAP_KEYS, `${label}: map fields`);
  // What applies to a fight goes to whoever can see its space, and no one else (#572).
  assert.deepEqual(
    view.fights.map((fight) => fight.space).sort(),
    [...truth.fights].filter((space) => vision.has(space)).sort(),
    `${label}: fights`,
  );
  for (const fight of view.fights) {
    assert.deepEqual(Object.keys(fight).sort(), ["attacker", "bonus", "penalties", "space"], `${label}: fight fields`);
  }
  // Damage is public (#421): every seat gets the same spaces, and only their ids.
  assert.deepEqual([...view.map.damaged].sort(), [...truth.damaged].sort(), `${label}: damaged spaces`);
  for (const enemy of view.units.enemies) {
    const keys = truth.fights.has(enemy.space as SpaceId) ? ["fighting", "health", "id", "maxHealth", "space"] : ["id", "space"];
    assert.deepEqual(Object.keys(enemy).sort(), keys, `${label}: enemy fields`);
  }
  tally.shownFrozen += view.frozenSeats.length;
  for (const frozen of view.frozenSeats) {
    assert.deepEqual(Object.keys(frozen).sort(), ["reason", "seat"], `${label}: a frozen seat is only seat and reason`);
  }
  // A waiting order or message is its sender's alone, and listed in no other way.
  assert.deepEqual(
    view.sendQueue.items.map((item) => item.id),
    truth.queued.filter((item) => item.seat === seat).map((item) => item.id),
    `${label}: the waiting list is the seat's own`,
  );
  for (const item of truth.queued.filter((one) => one.seat !== seat)) {
    tally.hiddenQueued += 1;
    assert.equal(text.includes(item.id), false, `${label}: waiting item of ${String(item.seat)}`);
    // A unit is in this seat's view if it can see it; only the waiting order about it is hidden.
    assert.equal(item.secret.startsWith("body-") && text.includes(item.secret), false, `${label}: waiting message body`);
  }
  for (const message of truth.messages) {
    const mayRead = message.from === seat || (message.to === seat && message.delivered);
    if (message.from === seat && message.delivered) {
      const mine = view.messages.find((entry) => entry.id === message.id);
      assert.ok(mine !== undefined, `${label}: the sender's own message is in its view`);
      assert.equal(mine.deliveredAt !== null, message.senderKnows, `${label}: the sender's delivery time is shown only once learned`);
      tally.hiddenDeliveries += message.senderKnows ? 0 : 1;
    }
    if (!mayRead) {
      tally.hiddenMessages += 1;
      assert.equal(text.includes(message.id), false, `${label}: message id of ${String(message.from)} to ${String(message.to)}`);
      assert.equal(text.includes(message.body), false, `${label}: message body of ${String(message.from)} to ${String(message.to)}`);
    }
  }
  for (const unit of truth.units) {
    if (unit.seat !== seat && !vision.has(unit.space)) {
      tally.hiddenUnits += 1;
      assert.equal(text.includes(unit.id), false, `${label}: hidden unit in ${unit.space}`);
    }
  }
  const ownFull = new Set(view.intel.filter((entry) => entry.level === FULL_INTEL).map((entry) => entry.space));
  for (const enemy of truth.enemies) {
    const fighting = truth.fights.has(enemy.space);
    if (!vision.has(enemy.space) || !(ownFull.has(enemy.space) || fighting)) {
      tally.unseenEnemies += 1;
      tally.fightHidden += fighting ? 1 : 0;
      assert.equal(text.includes(enemy.id), false, `${label}: unseen enemy in ${enemy.space}`);
    } else {
      assert.ok(view.units.enemies.some((shown) => shown.id === enemy.id), `${label}: the enemy in ${enemy.space} is shown`);
      tally.fightShown += ownFull.has(enemy.space) ? 0 : 1;
    }
  }
  // Wagons (#503): a seat's own live only in its vision and otherwise only "away" (#586), another's only in its vision,
  // and none other in any form.
  assert.deepEqual(Object.keys(view.wagons).sort(), ["others", "own"], `${label}: wagon lists`);
  const ownWagons = truth.wagons.filter((wagon) => wagon.seat === seat).map((wagon) => wagon.id);
  assert.deepEqual(view.wagons.own.map((wagon) => wagon.id).sort(), ownWagons.sort(), `${label}: own wagons`);
  const seenWagons = truth.wagons.filter((wagon) => wagon.seat !== seat && vision.has(wagon.space)).map((wagon) => wagon.id);
  assert.deepEqual(view.wagons.others.map((wagon) => wagon.id).sort(), seenWagons.sort(), `${label}: foreign wagons`);
  for (const wagon of truth.wagons) {
    if (wagon.seat !== seat && !vision.has(wagon.space)) {
      tally.hiddenWagons += 1;
      assert.equal(text.includes(wagon.id), false, `${label}: hidden wagon in ${wagon.space}`);
    }
  }
  tally.shownWagons += seenWagons.length;
  for (const own of view.wagons.own) {
    const real = truth.wagons.find((wagon) => wagon.id === own.id);
    const seen = real !== undefined && vision.has(real.space);
    const fields = seen ? ["arrivesAt", "cargo", "id", "travel"] : ["away", "cargo", "destination", "id"];
    assert.deepEqual(Object.keys(own).sort(), fields, `${label}: own wagon fields`);
    tally.awayWagons += seen ? 0 : 1;
    tally.liveWagons += seen ? 1 : 0;
  }
  for (const other of view.wagons.others) {
    assert.deepEqual(Object.keys(other).sort(), ["cargo", "id", "seat", "travel"], `${label}: foreign wagon fields`);
  }
  // Builders and their queue (#530): a seat's own live only in its vision and otherwise only "away" (#554), another's
  // Builder only in vision as a bearer would be, with no job; another seat's queue in no form.
  assert.deepEqual(
    view.units.builders.map((own) => own.slot).sort(),
    truth.builders.filter((builder) => builder.seat === seat).map((builder) => builder.slot).sort(),
    `${label}: own Builders`,
  );
  for (const builder of truth.builders.filter((one) => one.seat === seat)) {
    const own = view.units.builders.find((one) => one.slot === builder.slot);
    assert.ok(own !== undefined);
    const atHold = builder.state === "at_hold";
    const out = !atHold && builder.state !== "lost";
    const seen = out && builder.space !== null && vision.has(builder.space);
    const expected = seen
      ? { state: builder.state, space: builder.space, moving: builder.moving, repairing: builder.repairing }
      : { state: out ? "away" : builder.state, space: atHold ? SEAT_HOLDS[seat] : null, moving: false, repairing: null };
    assert.deepEqual(
      { state: own.state, space: own.space, moving: own.travel !== null, repairing: own.repair?.space ?? null },
      expected,
      `${label}: own Builder ${String(builder.slot)}`,
    );
    tally.liveBuilders += seen ? 1 : 0;
    tally.awayBuilders += out && !seen ? 1 : 0;
  }
  const shownBuilders = truth.builders.filter((builder) => builder.seat !== seat && builder.space !== null && vision.has(builder.space)
    && (builder.moving || builder.space !== SEAT_HOLDS[builder.seat]));
  assert.deepEqual(
    view.units.otherBuilders.map((other) => `${String(other.seat)} ${other.space}`).sort(),
    shownBuilders.map((builder) => `${String(builder.seat)} ${String(builder.space)}`).sort(),
    `${label}: foreign Builders`,
  );
  for (const other of view.units.otherBuilders) {
    assert.deepEqual(Object.keys(other).sort(), ["seat", "space", "travel"], `${label}: foreign Builder fields`);
  }
  tally.shownBuilders += shownBuilders.length;
  tally.hiddenBuilders += truth.builders.filter((builder) => builder.seat !== seat).length - shownBuilders.length;
  assert.deepEqual(
    view.builds.map((job) => job.id).sort(),
    truth.builds.filter((job) => job.seat === seat).map((job) => job.id).sort(),
    `${label}: own queue`,
  );
  for (const job of truth.builds) {
    if (job.seat !== seat) {
      tally.hiddenJobs += 1;
      assert.equal(text.includes(job.id), false, `${label}: seat ${String(job.seat)}'s job`);
    }
  }
  // Sites and buildings (#506): another seat's only once on the map, with nothing of what it stores or how far it is; an
  // own site's progress only in vision.
  assert.deepEqual(Object.keys(view.buildings).sort(), ["others", "own"], `${label}: building lists`);
  const ownBuildings = truth.buildings.filter((building) => building.seat === seat);
  assert.deepEqual(view.buildings.own.map((one) => one.space).sort(), ownBuildings.map((one) => one.space).sort(), `${label}: own buildings`);
  for (const one of view.buildings.own.filter((each) => !each.built)) {
    const seen = vision.has(one.space as SpaceId);
    assert.equal(one.progress === null, !seen, `${label}: progress of the own site on ${one.space}`);
    tally.nearSites += seen ? 1 : 0;
    tally.farSites += seen ? 0 : 1;
  }
  const shownSites = truth.buildings.filter((building) => building.seat !== seat && building.onMap);
  assert.deepEqual(
    view.buildings.others.map((one) => `${String(one.seat)} ${one.space}`).sort(),
    shownSites.map((one) => `${String(one.seat)} ${one.space}`).sort(),
    `${label}: foreign buildings`,
  );
  for (const other of view.buildings.others) {
    assert.deepEqual(Object.keys(other).sort(), ["built", "kind", "seat", "space"], `${label}: foreign building fields`);
  }
  tally.shownSites += shownSites.length;
  tally.hiddenSites += truth.buildings.filter((building) => building.seat !== seat && !building.onMap).length;
  for (const loss of truth.losses) {
    if (loss.seat !== seat) {
      tally.hiddenLosses += 1;
      assert.equal(text.includes(loss.unitId), false, `${label}: seat ${String(loss.seat)}'s loss`);
    }
  }
  assert.deepEqual(
    view.losses.map((loss) => loss.unitId).sort(),
    truth.losses.filter((loss) => loss.seat === seat).map((loss) => loss.unitId).sort(),
    `${label}: own losses`,
  );
  for (const unit of [...view.units.own, ...view.units.allies]) {
    if (unit.kind === "soldier") {
      assert.equal(unit.fighting, truth.fights.has(unit.space as SpaceId), `${label}: fighting in ${unit.space}`);
    }
  }
  const ownIntel = truth.intelSpaces.get(seat) ?? new Set<SpaceId>();
  for (const entry of view.intel) {
    assert.ok(ownIntel.has(entry.space as SpaceId), `${label}: intel on ${entry.space} is not this seat's`);
  }
  // One entry per space: another seat's row on a shared space would add a second entry with its own level.
  assert.equal(new Set(view.intel.map((entry) => entry.space)).size, view.intel.length, `${label}: one intel entry per space`);
  for (const [other, spaces] of truth.intelSpaces) {
    tally.foreignIntel += other === seat ? 0 : spaces.size;
  }
  // Bearers: the viewer's own list is its own bearers in its vision, and the others' list is foreign bearers away from
  // their holds in its vision, nothing else.
  // A destroyed bearer is its owner's alone, wherever it died (#419).
  const mayShow = (bearer: Truth["bearers"][number]): boolean =>
    bearer.lost ? bearer.seat === seat : vision.has(bearer.space);
  const ownShown = truth.bearers.filter((bearer) => bearer.seat === seat && mayShow(bearer)).map((bearer) => bearer.slot);
  assert.deepEqual(view.units.bearers.map((bearer) => bearer.slot).sort(), ownShown.sort(), `${label}: own bearers`);
  const foreignShown = truth.bearers.filter((bearer) => bearer.seat !== seat && bearer.away && mayShow(bearer));
  assert.deepEqual(
    view.units.others.map((bearer) => bearer.seat).sort(),
    foreignShown.map((bearer) => bearer.seat).sort(),
    `${label}: foreign bearers`,
  );
  tally.shownBearers += foreignShown.length;
  tally.hiddenBearers += truth.bearers.filter((bearer) => bearer.seat !== seat && !(bearer.away && mayShow(bearer))).length;
  for (const own of view.units.bearers.filter((bearer) => bearer.state === "lost")) {
    assert.deepEqual(Object.keys(own).sort(), ["messageId", "returnsAt", "slot", "state", "travel"], `${label}: lost fields`);
    assert.deepEqual([own.messageId, own.travel], [null, null], `${label}: a lost bearer carries nothing`);
    tally.lostBearers += 1;
  }
  for (const other of view.units.others) {
    assert.deepEqual(Object.keys(other).sort(), ["seat", "travel"], `${label}: a foreign bearer carries only seat and travel`);
    assert.notEqual(other.seat, seat);
  }
  for (const own of view.units.own) {
    assert.deepEqual(Object.keys(own).sort(), unitKeys(own), `${label}: own unit fields`);
  }
  for (const ally of view.units.allies) {
    assert.deepEqual(Object.keys(ally).sort(), [...unitKeys(ally), "seat"].sort(), `${label}: ally fields`);
  }
  return tally;
}

describe("information-model table", () => {
  let db: TestDatabase;
  let wall: FakeWallClock;
  let world: WorldDeps;
  let app: FastifyInstance;
  let gameId: string;
  const tokens: string[] = [];

  beforeEach(async () => {
    db = await createTestDatabase();
    await runMigrations(db.pool, MIGRATIONS_DIR);
    wall = new FakeWallClock();
    world = { pool: db.pool, wall, handlers: worldHandlers };
    app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    tokens.length = 0;
    const accountIds: string[] = [];
    for (const name of ["Alice", "Bob", "Cy"]) {
      const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
      const registered = response.json<{ account_id: string; token: string }>();
      tokens.push(registered.token);
      accountIds.push(registered.account_id);
    }
    gameId = (await createSandboxGame(world, accountIds, 3, 1, FIXTURE_MAP)).id;
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function view(seat: number): Promise<SeatView> {
    const response = await app.inject({
      method: "GET",
      url: `/games/${gameId}/view`,
      headers: { authorization: `Bearer ${tokens[seat] as string}` },
    });
    assert.equal(response.statusCode, 200);
    return response.json<SeatView>();
  }

  const spawn = (space: SpaceId, seat: number, kind: UnitKind = "soldier"): Promise<string> =>
    spawnUnit(world, { gameId, seat, kind, space });

  const send = (fromSeat: number, toSeat: number): Promise<{ messageId: string }> =>
    sendMessage(world, { gameId, fromSeat, toSeat, body: SECRET, accountId: NO_PLAYER, idempotencyKey: randomUUID() });

  /** A raider in `space`, and seat `seat`'s intel on that space at 100%. */
  async function enemyAt(space: SpaceId, scoutedBy: number | null): Promise<string> {
    const { unitId } = await qaSpawnUnit(world, gameId, { kind: "enemy", space });
    if (scoutedBy !== null) {
      await qaSetIntel(world, gameId, scoutedBy, space, 100);
    }
    return unitId;
  }

  /** Guards row 1: terrain and a damaged road are the same in every seat's view, wherever that seat's vision is. */
  it("row 1: terrain and road damage are in every seat's view", async () => {
    await setRoadCondition(world, { gameId, between: ["B_hold", "b1"], condition: 20 });
    const views = [await view(0), await view(1), await view(2)];
    for (const seen of views) {
      assert.deepEqual(seen.map, views[0]?.map);
      assert.deepEqual(seen.map.spaces, SPACES);
      assert.deepEqual(seen.map.terrain, FIXTURE_MAP.terrain);
      assert.deepEqual(seen.map.deposits, FIXTURE_MAP.deposits);
      const damaged = seen.map.edges.find((edge) => edge.from === "b1" && edge.to === "B_hold");
      assert.equal(damaged?.road?.condition, 20, "the damage is in the view of a seat that cannot see the road");
    }
    assert.ok(EDGES.length > 0);
  });

  /** Guards row 2: a seat's units are in its own view wherever they are, and in no other seat's view while outside that seat's vision. */
  it("row 2: own units are the owner's, live", async () => {
    const far = await spawn("C_hold", 2);
    const moving = await spawn("B_hold", 1, "scout");
    await setUnitDestination(world, { gameId, unitId: moving, destination: "b2" });
    wall.advance(BEARER_HOP_MS / 2);
    assert.ok((await view(2)).units.own.some((unit) => unit.id === far), "control: the owner sees it");
    const mine = (await view(1)).units.own.find((unit) => unit.id === moving);
    assert.ok(mine?.travel !== null && mine?.travel !== undefined, "the owner sees it live, moving");
    for (const seat of [0, 1]) {
      assert.equal(JSON.stringify(await view(seat)).includes(far), false);
    }
    assert.equal(JSON.stringify(await view(0)).includes(moving), false);
    assert.equal(JSON.stringify(await view(2)).includes(moving), false);
  });

  /** Guards row 3: another seat's unit is shown with its destination while its space is in the viewer's vision, hidden outside it, and not shown by the viewer's intel on its space. */
  it("row 3: allied units show inside vision only, and intel never reveals them", async () => {
    const near = await spawn("a2", 1);
    await setUnitDestination(world, { gameId, unitId: near, destination: "hub" });
    const faraway = await spawn("hub", 2);
    await qaSetIntel(world, gameId, 0, "hub", 100);
    const seen = await view(0);
    const ally = seen.units.allies.find((unit) => unit.id === near);
    assert.ok(ally !== undefined, "control: a unit in vision is shown");
    assert.equal(ally.seat, 1);
    assert.equal(ally.travel?.destination, "hub", "with its whole destination");
    assert.equal(JSON.stringify(seen).includes(faraway), false, "full intel on its space does not show it");
  });

  /** Guards row 4: an enemy is in the view only on a space both in the viewer's vision and at the viewer's full intel; hidden ones leave no id. */
  it("row 4: enemies need vision and full intel", async () => {
    const seenEnemy = await enemyAt("a2", 0);
    const noIntel = await enemyAt("a1", null);
    const farFull = await enemyAt("b2", 0);
    const otherSeatsIntel = await enemyAt("c1", 1);
    const mine = await view(0);
    assert.deepEqual(mine.units.enemies, [{ id: seenEnemy, space: "a2" }], "control: vision and full intel show it");
    const text = JSON.stringify(mine);
    for (const hidden of [noIntel, farFull, otherSeatsIntel]) {
      assert.equal(text.includes(hidden), false);
    }
  });

  /** Guards row 5: a seat's intel levels are in its view and in nobody else's. */
  it("row 5: intel is shown to its own seat only", async () => {
    await qaSetIntel(world, gameId, 0, "a2", 100);
    await qaSetIntel(world, gameId, 1, "b1", 60);
    assert.deepEqual((await view(0)).intel.map((entry) => entry.space), ["a2"], "control");
    assert.deepEqual((await view(1)).intel.map((entry) => entry.space), ["b1"], "control");
    assert.deepEqual((await view(2)).intel, []);
  });

  /** Guards row 6: no view has a field beyond the known list (so no stockpile, food or queue field ever reaches a seat unreviewed), and another seat's unit counts are not readable from it. */
  it("row 6: other seats' stock, food, counts and queues are in no view", async () => {
    const before = await view(0);
    for (const kind of UNIT_KINDS) {
      await spawn("C_hold", 2, kind);
      await spawn("B_hold", 1, kind);
    }
    const after = await view(0);
    for (const seen of [before, after, await view(1), await view(2)]) {
      assert.deepEqual(Object.keys(seen).sort(), VIEW_KEYS);
      assert.deepEqual(Object.keys(seen.units).sort(), UNITS_KEYS);
    }
    assert.deepEqual(after.units, before.units, "unit counts of other seats cannot be read");
    assert.deepEqual(after.units.bearers.map((bearer) => bearer.slot), [0, 1]);
  });

  /** Guards row 8: a bearer is in a view only while its space is in that seat's vision, foreign ones as seat and travel only. */
  it("row 8: a bearer in flight shows only inside vision, foreign ones by travel alone", async () => {
    await send(1, 2);
    assert.deepEqual((await view(0)).units.others, [], "outside vision");
    await spawn("b2", 0, "scout");
    let seenForeign: SeatView["units"]["others"] = [];
    for (let hop = 0; hop < 8 && seenForeign.length === 0; hop += 1) {
      wall.advance(BEARER_HOP_MS);
      seenForeign = (await view(0)).units.others;
    }
    assert.equal(seenForeign.length, 1, "control: it is shown once in vision");
    assert.deepEqual(Object.keys(seenForeign[0] ?? {}).sort(), ["seat", "travel"]);
    assert.ok((await view(1)).units.bearers.some((own) => own.messageId !== null), "control: the owner's bearer carries its message");
  });

  /** Guards the order half of row 8: while an order's bearer is outbound, other seats are given its next space as the destination and its owner the real one. */
  it("row 8: an outbound order bearer's destination is masked from other seats", () => {
    const bearer: BearerState = {
      seat: 1, slot: 0, state: "outbound", messageId: null, orderId: "order-1", route: ["a2", "hub", "c1"],
      fromIndex: 0, toIndex: 1, departedAt: 0, arrivesAt: 10, pausedAt: null, waitingOutside: false, lostUntil: null,
    };
    const snapshot: WorldSnapshot = {
      serverTime: 5, clockSpeed: 1, clockPaused: false, revision: 1, refreshIntervalMs: null, config: DEFAULT_RULESET, map: FIXTURE_WORLD, bearers: [bearer],
      units: [{ seat: 0, id: "u0", kind: "scout", space: "a2", destination: null, nextSpace: null, departedAt: null, arrivesAt: null, damage: 0, heldDestination: null },
        { seat: 1, id: "u1", kind: "scout", space: "a2", destination: null, nextSpace: null, departedAt: null, arrivesAt: null, damage: 0, heldDestination: null }],
      builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], supply: [], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null, damaged: new Set(), damagedPlaces: [], roads: [], messages: [], sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null },
    };
    assert.equal(buildView(snapshot, 0).units.others[0]?.travel.destination, "hub");
    assert.equal(buildView(snapshot, 1).units.bearers[0]?.travel?.destination, "c1");
  });

  /** Guards the second filter of `bearerKilled` (#444): of the messages handed to `buildView`, only the sender's own undelivered one keeps it. */
  it("row 9: only an undelivered message's sender is told its bearer was killed", () => {
    const killed = (id: string, deliveredAt: number | null): MessageView =>
      ({ id, fromSeat: 0, toSeat: 1, body: "b", sentAt: 1, deliveredAt, bearerKilled: true });
    const snapshot: WorldSnapshot = {
      serverTime: 5, clockSpeed: 1, clockPaused: false, revision: 1, refreshIntervalMs: null, config: DEFAULT_RULESET, map: FIXTURE_WORLD, bearers: [],
      units: [], builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], supply: [], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null, damaged: new Set(), damagedPlaces: [], roads: [], messages: [killed("m1", null), killed("m2", 3)], sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null },
    };
    assert.deepEqual(buildView(snapshot, 0).messages.map((one) => [one.id, one.bearerKilled]), [["m1", true], ["m2", undefined]]);
    assert.deepEqual(buildView(snapshot, 1).messages.map((one) => [one.id, "bearerKilled" in one]), [["m2", false]]);
  });

  /** Guards row 9: over a message's whole trip from seat 1 to seat 2, the third seat never has its id or body, and the recipient has neither until delivery. */
  it("row 9: a message's content reaches sender and recipient only", async () => {
    const { messageId } = await send(1, 2);
    for (let hop = 0; hop <= 10; hop += 1) {
      // `visibleMessages` also requires the message query itself to agree with the view, so each filter layer is tested.
      for (const seat of [0, 1, 2]) {
        await visibleMessages(world, gameId, seat);
      }
      const third = JSON.stringify(await view(0));
      assert.equal(third.includes(messageId) || third.includes(SECRET), false, `seat 0 at hop ${String(hop)}`);
      const recipient = await view(2);
      if (recipient.messages.length === 0) {
        const text = JSON.stringify(recipient);
        assert.equal(text.includes(messageId) || text.includes(SECRET), false, `seat 2 before delivery, hop ${String(hop)}`);
      }
      wall.advance(BEARER_HOP_MS);
    }
    assert.equal((await view(1)).messages[0]?.body, SECRET, "control: the sender has it");
    assert.equal((await view(2)).messages[0]?.body, SECRET, "control: the recipient has it after delivery");
  });

  /** Guards row 10: the recipient has the message at delivery, but the sender's copy says nothing of delivery until the sender sees the returning bearer or it is home. */
  it("row 10: the sender learns of a delivery only by seeing it or when the bearer is home", async () => {
    await send(1, 2);
    let delivered = false;
    for (let hop = 0; hop < 12 && !delivered; hop += 1) {
      wall.advance(BEARER_HOP_MS);
      delivered = (await view(2)).messages.length === 1;
      for (const seat of [0, 1, 2]) {
        await visibleMessages(world, gameId, seat);
      }
    }
    assert.ok(delivered, "control: the recipient has it");
    const sender = (await view(1)).messages[0];
    assert.equal(sender?.deliveredAt, null, "the delivery at a far hold is not shown to the sender");
    wall.advance(10 * BEARER_HOP_MS);
    assert.notEqual((await view(1)).messages[0]?.deliveredAt, null, "once the bearer is home, it is");
    assert.deepEqual((await view(0)).messages, [], "a third seat never learns of it");
  });

  /** Guards row 11: how many enemies there are is not readable: any number of enemies the seat cannot see leaves its view exactly as it was. */
  it("row 11: unseen enemies change nothing in a view", async () => {
    const strip = (seen: SeatView): Partial<SeatView> => {
      const rest: Partial<SeatView> = { ...seen };
      delete rest.revision;
      delete rest.serverTime;
      return rest;
    };
    const before = strip(await view(0));
    for (const space of ["a2", "b2", "b1"] as const) {
      await enemyAt(space, null);
    }
    await enemyAt("a1", null);
    assert.deepEqual(strip(await view(0)), before);
    const withIntel = (await view(0)).units;
    await enemyAt("c1", 0);
    assert.deepEqual((await view(0)).units, withIntel, "own full intel outside vision still shows no enemy");
    assert.equal((await view(2)).units.enemies.length, 0);
  });

  /** Guards row 12: no siege field exists in a view, and nothing about unseen enemies (the only warriors) reaches a seat, so nothing of a siege's timing, target or size can. */
  it("row 12: no siege information is in a view", async () => {
    await enemyAt("b1", 1);
    for (const seat of [0, 1, 2]) {
      const seen = await view(seat);
      assert.deepEqual(Object.keys(seen).sort(), VIEW_KEYS);
      assert.equal(/siege|raid|warrior|pool|battle/i.test(JSON.stringify(Object.keys(seen))), false);
    }
    assert.equal((await view(0)).units.enemies.length, 0);
  });
});

describe("property: no view holds what the table hides", () => {
  const UNIT_SPACES: readonly SpaceId[] = SPACES;

  /** A seeded random snapshot: units (some moving), bearers (some on orders, some carrying messages), enemies, intel and messages for three seats. */
  function generate(seed: number): { snapshot: WorldSnapshot; truth: Truth } {
    const rng = new Rng(seed);
    const pick = <T,>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;
    const token = (kind: string, index: number): string => `${kind}-${String(seed)}-${String(index)}-${randomUUID()}`;
    const units: UnitState[] = [];
    // Fights in a few spaces; a Soldier there is held, and some Soldiers anywhere are wounded.
    const fights = SPACES.filter(() => rng.nextInt(4) === 0);
    for (let index = 0, count = rng.nextInt(10); index < count; index += 1) {
      const space = pick(UNIT_SPACES);
      const neighbours = EDGES.filter((edge) => edge.from === space || edge.to === space);
      const kind = pick(UNIT_KINDS);
      const held = kind === "soldier" && fights.includes(space);
      const edge = held || neighbours.length === 0 || rng.nextInt(3) > 0 ? undefined : pick(neighbours);
      const next = edge === undefined ? null : edge.from === space ? edge.to : edge.from;
      units.push({
        seat: rng.nextInt(3), id: token("unit", index), kind, space,
        destination: next, nextSpace: next, departedAt: next === null ? null : 0, arrivesAt: next === null ? null : 100,
        damage: kind === "soldier" ? rng.nextInt(2) : 0,
        heldDestination: held && rng.nextInt(2) === 0 ? pick(UNIT_SPACES.filter((other) => other !== space)) : null,
      });
    }
    const messages: MessageView[] = [];
    for (let index = 0, count = rng.nextInt(7); index < count; index += 1) {
      const from = rng.nextInt(3);
      messages.push({
        id: token("msg", index), fromSeat: from, toSeat: (from + 1 + rng.nextInt(2)) % 3, body: token("body", index),
        sentAt: 0, deliveredAt: rng.nextInt(2) === 0 ? null : 50,
      });
    }
    const bearers: BearerState[] = [];
    for (let seat = 0; seat < 3; seat += 1) {
      for (let slot = 0; slot < 2; slot += 1) {
        const route = cheapestPath({ spaces: SPACES, edges: EDGES }, pick(UNIT_SPACES), pick(UNIT_SPACES), () => 1) ?? [pick(UNIT_SPACES)];
        const lost = rng.nextInt(5) === 0;
        const away = !lost && route.length > 1 && rng.nextInt(3) > 0;
        const carried = messages.find((message) => message.fromSeat === seat);
        bearers.push({
          seat, slot, state: lost ? "lost" : away ? (rng.nextInt(2) === 0 ? "outbound" : "returning") : "at_hold",
          messageId: away && carried !== undefined && rng.nextInt(2) === 0 ? carried.id : null,
          orderId: away && rng.nextInt(3) === 0 ? token("order", slot) : null,
          route: away ? route : null, fromIndex: away ? 0 : null, toIndex: away ? 1 : null,
          departedAt: away ? 0 : null, arrivesAt: away ? 100 : null, pausedAt: null, waitingOutside: false, lostUntil: lost ? 90 : null,
        });
      }
    }
    const enemies = Array.from({ length: rng.nextInt(6) }, (_, index) => ({ id: token("enemy", index), space: pick(UNIT_SPACES), damage: 0 }));
    const losses = Array.from({ length: rng.nextInt(4) }, (_, index) => ({
      seat: rng.nextInt(3), unitId: token("lost", index), space: pick(UNIT_SPACES), lostAt: 10,
      ...pick([
        { kind: "soldier" as const },
        { kind: "wagon" as const, cargo: [{ good: "gold" as const, amount: 1 }] },
        { kind: "raid" as const, robbed: "town" as const, cargo: [{ good: "gold" as const, amount: 2 }] },
      ]),
    }));
    const wagons = Array.from({ length: rng.nextInt(5) }, (_, index) => {
      const route = cheapestPath({ spaces: SPACES, edges: EDGES }, pick(UNIT_SPACES), pick(UNIT_SPACES), () => 1) ?? [];
      const [space, nextSpace] = route.length > 1 ? [route[0] as SpaceId, route[1] as SpaceId] : (["hub", "a2"] as const);
      return {
        seat: rng.nextInt(3), id: token("wagon", index), space, nextSpace,
        destination: route.length > 1 ? (route.at(-1) as SpaceId) : "a2", departedAt: 0, arrivesAt: 100, pausedAt: null,
        waitingOutside: false, cargo: [{ good: pick(GOODS), amount: 1 + rng.nextInt(9) }],
      };
    });
    // Every seat's own amounts, no two seats' alike, so a view that shows another's fails.
    const supply = [0, 1, 2].flatMap((seat) => GOODS.map((good) => ({ seat, good, amount: seat * 30 + rng.nextInt(30) })));
    const drawn = Array.from({ length: rng.nextInt(10) }, () => ({
      seat: rng.nextInt(3), space: pick(UNIT_SPACES), level: rng.nextInt(2) === 0 ? FULL_INTEL : 100_000 * (1 + rng.nextInt(5)),
      since: 0, rising: true,
    }));
    // One row per seat and space, as the table's key allows.
    const intel = drawn.filter((row, index) => drawn.findIndex((other) => other.seat === row.seat && other.space === row.space) === index);
    // Any seats, the viewer's own among them; seat (seed % 3) always, so no run sees only empty lists.
    const frozenSeats: FrozenSeat[] = [0, 1, 2]
      .filter((seat) => seat === seed % 3 || rng.nextInt(3) === 0)
      .map((seat) => ({ seat, reason: pick(["inactivity", "vote", "qa"] as const) }));
    const damaged = new Set(SPACES.filter(() => rng.nextInt(5) === 0));
    // A town of each of two seats, or none, with every amount telling whose it is.
    const townSpaces = TOWN_SPACES;
    const owners = [0, 1, 2].filter(() => rng.nextInt(3) > 0);
    const townOwners = owners.map((seat) => ({ space: townSpaces[seat] as SpaceId, seat }));
    const townLines = owners.flatMap((seat) => RAW_GOODS.map((good) => ({
      seat, space: townSpaces[seat] as SpaceId, good, stored: 7000 + seat, requestHours: 6, disabled: false, doneAt: null,
    })));
    // And a row of another seat at each town's space, which no real town has: the view goes by the seat too.
    const townGoods = [0, 1, 2].filter(() => rng.nextInt(3) > 0).flatMap((seat) =>
      [seat, (seat + 1) % 3].map((holder) => ({
        seat: holder, space: townSpaces[seat] as SpaceId, good: pick(GOODS), amount: 8000 + holder,
      })),
    );
    const builds: JobState[] = [0, 1, 2].flatMap((seat) => Array.from({ length: rng.nextInt(3) }, (_, index) => ({
      seat, id: token(`job${String(seat)}`, index), kind: "repair" as const, space: pick(UNIT_SPACES), started: rng.nextInt(2) === 0,
      building: null, paused: false,
    })));
    // Each seat's on spaces no other has, as the rules keep them; a building's store is empty.
    const buildings: BuildingState[] = [0, 1, 2].flatMap((seat) => Array.from({ length: rng.nextInt(3) }, (_, index) => {
      const space = SPACES[seat * 3 + index] as SpaceId;
      const built = rng.nextInt(2) === 0;
      return {
        seat, space, kind: pick(BUILDING_KINDS), access: space, built, revealed: built || rng.nextInt(2) === 0,
        workDoneMs: 1, countedAt: null, arrived: built ? [] : [{ good: "wood" as const, amount: 9000 + seat }],
        nextOutputAt: built ? 1_000_000 + seat : null,
      };
    }));
    const training = [0, 1, 2].flatMap((seat) => Array.from({ length: rng.nextInt(3) }, (_, index) => ({
      seat, id: token(`training${String(seat)}`, index), kind: pick(UNIT_KINDS), finishesAt: index === 0 ? 100 : null,
    })));
    const builders: BuilderState[] = [0, 1, 2].flatMap((seat) => [0, 1].map((slot) => {
      const state = pick(["at_hold", "travelling", "working", "lost"] as const);
      const from = pick(UNIT_SPACES);
      const edge = EDGES.find((one) => one.from === from || one.to === from);
      const to = edge === undefined ? from : edge.from === from ? edge.to : edge.from;
      const moving = state === "travelling";
      const job = builds.find((one) => one.seat === seat && one.started);
      return {
        seat, slot, state, jobId: state === "travelling" || state === "working" ? (job?.id ?? null) : null,
        space: state === "travelling" || state === "working" ? from : null, destination: moving ? to : null,
        nextSpace: moving ? to : null, departedAt: moving ? 0 : null, arrivesAt: moving ? 100 : null, pausedAt: null,
        waitingOutside: false, lostUntil: state === "lost" ? 90 : null,
        repair: state === "working" ? { space: from, doneAt: 100 } : null,
      };
    }));
    const sendQueue = Array.from({ length: rng.nextInt(6) }, (_, index): QueuedSend => {
      const common = { seat: rng.nextInt(3), id: token("queued", index), idempotencyKey: token("key", index) };
      return rng.nextInt(2) === 0
        ? { ...common, kind: "order", unitId: token("queuedunit", index), destination: pick(UNIT_SPACES) }
        : { ...common, kind: "message", toSeat: (common.seat + 1) % 3, body: `body-${token("queuedbody", index)}` };
    });
    const snapshot: WorldSnapshot = {
      serverTime: 60, clockSpeed: 1, clockPaused: false, revision: 1, refreshIntervalMs: null, config: DEFAULT_RULESET, map: TOWNS_WORLD,
      bearers, units, builders, builds, buildings, training, wagons, enemies, intel, fights: fights.map((space) => ({ space, attacker: "soldiers" })), losses, supply, townLines, townGoods, townOwners, townNames: townNamesOf(TOWNS_WORLD), nextTownWagonAt: 90, nextUpkeepAt: null, damaged, damagedPlaces: [], roads: [], messages, frozenSeats, kickVotes: [], sendQueue,
      // Any seat as host, or none; with a host, a code or (no server key) none.
      invite: pick([null, 0, 1, 2].map((hostSeat) => ({
        hostSeat,
        code: hostSeat === null || rng.nextInt(4) === 0 ? null : token("code", hostSeat),
      }))),
    };
    const intelSpaces = new Map<number, Set<SpaceId>>();
    for (const row of intel) {
      intelSpaces.set(row.seat, (intelSpaces.get(row.seat) ?? new Set<SpaceId>()).add(row.space));
    }
    return {
      snapshot,
      truth: {
        queued: sendQueue.map((item) => ({ seat: item.seat, id: item.id, secret: item.kind === "message" ? item.body : item.unitId })),
        towns: townOwners,
        messages: messages.map((message) => ({
          id: message.id, body: message.body, from: message.fromSeat, to: message.toSeat,
          delivered: message.deliveredAt !== null, senderKnows: message.deliveredAt !== null,
        })),
        bearers: bearers.map((bearer) => ({
          seat: bearer.seat, slot: bearer.slot, away: bearer.route !== null, lost: bearer.state === "lost",
          space: bearer.route === null || bearer.fromIndex === null ? SEAT_HOLDS[bearer.seat] as SpaceId : bearer.route[bearer.fromIndex] as SpaceId,
        })),
        units: units.map((unit) => ({ id: unit.id, seat: unit.seat, space: unit.space as SpaceId })),
        wagons: wagons.map((wagon) => ({ id: wagon.id, seat: wagon.seat, space: wagon.space })),
        builders: builders.map((builder) => ({
          seat: builder.seat, slot: builder.slot, state: builder.state, space: builder.space as SpaceId | null,
          moving: builder.state === "travelling", repairing: (builder.repair?.space ?? null) as SpaceId | null,
        })),
        builds: builds.map((job) => ({ seat: job.seat, id: job.id })),
        buildings: buildings.map(({ seat, space, built, revealed }) => ({ seat, space: space as SpaceId, built, onMap: revealed })),
        enemies, fights: new Set(fights), damaged, losses, intelSpaces,
      },
    };
  }

  /** Guards every hidden-information rule at once over seeded random worlds, with a bearer slot, a message id or body, a unit, an enemy or an intel row of another seat failing it. */
  it("holds over many generated worlds", () => {
    const tally = emptyTally();
    let shownCodes = 0;
    let hiddenCodes = 0;
    let shownTowns = 0;
    let claimed = 0;
    let unclaimed = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const { snapshot, truth } = generate(seed);
      for (let seat = 0; seat < 3; seat += 1) {
        const seen = buildView(snapshot, seat);
        const { hostSeat, code } = snapshot.invite;
        assert.equal(seen.isHost, hostSeat === seat, `world ${String(seed)}, seat ${String(seat)}: isHost`);
        assert.equal(seen.inviteCode, hostSeat === seat ? code : null, `world ${String(seed)}, seat ${String(seat)}: code`);
        if (code !== null) {
          assert.equal(JSON.stringify(seen).includes(code), hostSeat === seat, `world ${String(seed)}, seat ${String(seat)}`);
          shownCodes += hostSeat === seat ? 1 : 0;
          hiddenCodes += hostSeat === seat ? 0 : 1;
        }
        addTally(tally, assertNoLeak(seen, seat, truth, `world ${String(seed)}, seat ${String(seat)}`));
        assert.deepEqual(
          seen.supply.map((entry) => [entry.good, entry.amount]),
          snapshot.supply.filter((entry) => entry.seat === seat).map((entry) => [entry.good, entry.amount]),
          `world ${String(seed)}, seat ${String(seat)}: the supply is the seat's own`,
        );
        const label = `world ${String(seed)}, seat ${String(seat)}`;
        assert.deepEqual(
          seen.training.queue.map((job) => job.id),
          snapshot.training.filter((job) => job.seat === seat).map((job) => job.id),
          `${label}: the training queue is the seat's own`,
        );
        const sent = JSON.stringify(seen);
        for (const job of snapshot.training.filter((one) => one.seat !== seat)) {
          assert.equal(sent.includes(job.id), false, `${label}: another seat's training job`);
        }
        const ownsTown = snapshot.townLines.some((line) => line.seat === seat);
        assert.equal(seen.towns.length, ownsTown ? 1 : 0, `${label}: only the seat's own town`);
        for (const town of seen.towns) {
          assert.ok(town.lines.every((line) => line.stored === 7000 + seat), `${label}: the lines are the seat's own`);
          assert.ok(town.leaving.every((held) => held.amount === 8000 + seat), `${label}: what leaves is the seat's own`);
        }
        for (const other of [0, 1, 2].filter((one) => one !== seat)) {
          for (const secret of [`"stored":${String(7000 + other)}`, `"amount":${String(8000 + other)}`, `"amount":${String(9000 + other)}`]) {
            assert.equal(JSON.stringify(seen).includes(secret), false, `${label}: seat ${String(other)}'s town`);
          }
        }
        shownTowns += seen.towns.length;
        // Every seat is told the same owners, its vision aside, and of a town nothing but owner, space, reservation and name.
        const owners = new Map(snapshot.townOwners.map((town) => [town.space, town.seat]));
        assert.deepEqual(
          seen.map.places.towns,
          TOWN_SPACES.map((space, reservedFor) => ({ space, seat: owners.get(space) ?? null, reservedFor, name: `Town ${space}` })),
          `${label}: who has claimed which town`,
        );
        claimed += owners.size;
        unclaimed += TOWN_SPACES.length - owners.size;
        // Another seat's intel rows, levels included, change nothing in this seat's intel.
        const alone = buildView({ ...snapshot, intel: snapshot.intel.filter((row) => row.seat === seat) }, seat);
        assert.deepEqual(seen.intel, alone.intel, `world ${String(seed)}, seat ${String(seat)}: intel levels are the seat's own`);
      }
    }
    assert.ok(shownCodes > 0 && hiddenCodes > 0, "control: codes were both shown and hidden");
    assert.ok(shownTowns > 20, "control: towns were shown");
    assert.ok(claimed > 20 && unclaimed > 20, "control: towns were both claimed and not");
    for (const key of ["hiddenMessages", "hiddenUnits", "unseenEnemies", "foreignIntel", "hiddenBearers", "shownBearers", "lostBearers", "shownFrozen", "fightShown", "fightHidden", "hiddenLosses", "hiddenWagons", "shownWagons", "awayWagons", "liveWagons", "hiddenBuilders", "shownBuilders", "hiddenJobs", "hiddenQueued", "awayBuilders", "liveBuilders", "hiddenSites", "shownSites", "farSites", "nearSites"] as const) {
      assert.ok(tally[key] > 20, `control: the worlds hide and show every kind of thing (${key} is ${String(tally[key])})`);
    }
  });

  describe("on the real server", () => {
    let db: TestDatabase;
    let wall: FakeWallClock;
    let world: WorldDeps;
    let app: FastifyInstance;

    beforeEach(async () => {
      db = await createTestDatabase();
      await runMigrations(db.pool, MIGRATIONS_DIR);
      wall = new FakeWallClock();
      world = { pool: db.pool, wall, handlers: worldHandlers };
      app = await buildApp({ config: testConfig(), pool: db.pool, wall });
    });
    afterEach(async () => {
      await app.close();
      await db.close();
    });

    async function truthOf(gameId: string): Promise<Truth> {
      const messages = await db.pool.query<{
        id: string; body: string; sender_seat: number; recipient_seat: number; delivered_at: string | null;
        sender_saw_delivery: boolean; bearer_returned_at: string | null;
      }>(
        `SELECT id, body, sender_seat, recipient_seat, delivered_at, sender_saw_delivery, bearer_returned_at
         FROM messages WHERE game_id = $1`, [gameId]);
      const bearerRows = await db.pool.query<{
        seat: number; slot: number; state: string; route: SpaceId[] | null; from_index: number | null;
      }>("SELECT seat, slot, state, route, from_index FROM bearers WHERE game_id = $1", [gameId]);
      const units = await db.pool.query<{ id: string; seat: number; space: SpaceId }>(
        "SELECT id, seat, space FROM units WHERE game_id = $1", [gameId]);
      const enemies = await db.pool.query<{ id: string; space: SpaceId }>(
        "SELECT id, space FROM enemies WHERE game_id = $1", [gameId]);
      const intel = await db.pool.query<{ seat: number; space: SpaceId }>(
        "SELECT seat, space FROM intel WHERE game_id = $1", [gameId]);
      const fights = await db.pool.query<{ space: SpaceId }>("SELECT space FROM fights WHERE game_id = $1", [gameId]);
      const damaged = await db.pool.query<{ space: SpaceId }>("SELECT space FROM space_damage WHERE game_id = $1", [gameId]);
      const losses = await db.pool.query<{ seat: number; unitId: string }>(
        'SELECT seat, unit_id AS "unitId" FROM losses WHERE game_id = $1', [gameId]);
      const intelSpaces = new Map<number, Set<SpaceId>>();
      for (const row of intel.rows) {
        intelSpaces.set(row.seat, (intelSpaces.get(row.seat) ?? new Set<SpaceId>()).add(row.space));
      }
      const wagons = await db.pool.query<{ id: string; seat: number; space: SpaceId }>(
        "SELECT id, seat, space FROM wagons WHERE game_id = $1", [gameId]);
      const queued = await db.pool.query<{ seat: number; id: string; secret: string }>(
        "SELECT seat, id, COALESCE(body, unit_id::text) AS secret FROM queued_sends WHERE game_id = $1 ORDER BY seat, position",
        [gameId]);
      return {
        queued: queued.rows,
        wagons: wagons.rows,
        messages: messages.rows.map((row) => ({
          id: row.id, body: row.body, from: row.sender_seat, to: row.recipient_seat, delivered: row.delivered_at !== null,
          senderKnows: row.sender_saw_delivery || row.bearer_returned_at !== null,
        })),
        bearers: bearerRows.rows.map((row) => ({
          seat: row.seat, slot: row.slot, away: row.route !== null, lost: row.state === "lost",
          space: row.route === null || row.from_index === null ? SEAT_HOLDS[row.seat] as SpaceId : row.route[row.from_index] as SpaceId,
        })),
        builders: (await db.pool.query<Truth["builders"][number]>(
          "SELECT seat, slot, state, space, state = 'travelling' AS moving, repairing FROM builders WHERE game_id = $1",
          [gameId])).rows,
        builds: (await db.pool.query<{ seat: number; id: string }>(
          "SELECT seat, id FROM build_jobs WHERE game_id = $1", [gameId])).rows,
        buildings: (await db.pool.query<Truth["buildings"][number]>(
          'SELECT seat, space, built, revealed AS "onMap" FROM buildings WHERE game_id = $1', [gameId])).rows,
        units: units.rows, enemies: enemies.rows, fights: new Set(fights.rows.map((row) => row.space)), losses: losses.rows,
        towns: (await db.pool.query<{ seat: number; space: string }>("SELECT seat, space FROM towns WHERE game_id = $1", [gameId])).rows,
        damaged: new Set(damaged.rows.map((row) => row.space)),
        intelSpaces,
      };
    }

    /** Guards the same rules on the real HTTP view: seeded random games where units spawn and move, messages fly, enemies appear and intel is set, and after every step no seat's view holds a foreign message, hidden unit, unseen enemy or other intel. */
    it("holds in random games, step by step", async () => {
      const tokens: string[] = [];
      const accountIds: string[] = [];
      for (const name of ["Alice", "Bob", "Cy"]) {
        const response = await app.inject({ method: "POST", url: "/accounts", payload: { name } });
        const registered = response.json<{ account_id: string; token: string }>();
        tokens.push(registered.token);
        accountIds.push(registered.account_id);
      }
      let checks = 0;
      const tally = emptyTally();
      for (let seed = 1; seed <= 5; seed += 1) {
        const rng = new Rng(seed);
        const gameId = (await createSandboxGame(world, accountIds, 3, seed, FIXTURE_MAP)).id;
        for (let step = 0; step < 14; step += 1) {
          const seat = rng.nextInt(3);
          const space = SPACES[rng.nextInt(SPACES.length)] as SpaceId;
          switch (rng.nextInt(5)) {
            case 0: {
              const kind = UNIT_KINDS[rng.nextInt(2)] as UnitKind;
              const id = await spawnUnit(world, { gameId, seat, kind, space });
              if (rng.nextInt(2) === 0) {
                const destination = SPACES[rng.nextInt(SPACES.length)] as SpaceId;
                await setUnitDestination(world, { gameId, unitId: id, destination });
              }
              break;
            }
            case 1:
              // With its bearers away the message waits (#496), and a full list refuses it: a rule, not a leak.
              await sendMessage(world, {
                gameId, fromSeat: seat, toSeat: (seat + 1 + rng.nextInt(2)) % 3, body: `body-${randomUUID()}`, accountId: NO_PLAYER, idempotencyKey: randomUUID(),
              }).catch((error: unknown) => {
                assert.ok(error instanceof AppError && error.code === "send_queue_full");
              });
              break;
            case 2:
              // A raider cannot be in the King's land or share a space; that refusal is a rule, not a leak.
              await qaSpawnUnit(world, gameId, { kind: "enemy", space }).catch((error: unknown) => {
                assert.ok(error instanceof AppError && (error.code === "kings_land" || error.code === "hold" || error.code === "space_has_raider"));
              });
              break;
            case 3:
              await qaSetIntel(world, gameId, seat, space, rng.nextInt(2) === 0 ? 100 : 40);
              break;
            default:
              wall.advance((1 + rng.nextInt(4)) * BEARER_HOP_MS);
          }
          // Views first: a view settles the game, which can move units; the world is read after that, at the same time.
          const seen: SeatView[] = [];
          for (let viewer = 0; viewer < 3; viewer += 1) {
            const response = await app.inject({
              method: "GET", url: `/games/${gameId}/view`, headers: { authorization: `Bearer ${tokens[viewer] as string}` },
            });
            assert.equal(response.statusCode, 200);
            seen.push(response.json<SeatView>());
          }
          const truth = await truthOf(gameId);
          for (const [viewer, one] of seen.entries()) {
            addTally(tally, assertNoLeak(one, viewer, truth, `game ${String(seed)}, step ${String(step)}, seat ${String(viewer)}`));
            checks += 1;
          }
        }
      }
      assert.equal(checks, 5 * 14 * 3);
      for (const key of ["hiddenMessages", "hiddenUnits", "unseenEnemies", "foreignIntel", "hiddenBearers"] as const) {
        assert.ok(tally[key] > 0, `control: the games hide every kind of thing (${key} is ${String(tally[key])})`);
      }
    });
  });
});
