/** Covers the golden contract fixtures in `tests/contract/`, which the Godot client tests also load (`tests/unit/test_contract.gd`): the real `buildView` for two seats of one fixed snapshot, and, through `app.inject`, `GET /games`, the `?since=` unchanged reply, an error body, the message-send reply, the QA refresh limits, the display name rules, the push channel id and tap data, the full intel level and the unit kinds, the combat log, the registered device platform, and the map workbench's sheet (from a hand-made map, so tuning the generator does not change it; read by `tests/unit/test_map_sheet.gd`), and the real `fastestRoute` and `hopTimeMs` on small maps with the travel-time numbers of `DEFAULT_RULESET`, which the client's copy and its pathfinding are checked against (#233, `tests/unit/test_route_finder.gd`). The output must deepEqual the committed files; `UPDATE_CONTRACT=1` rewrites them (never automatic). */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildSheet, parseArgs } from "../scripts/map-workbench.ts";
import { MAX_NAME_LENGTH, validateDisplayName } from "../src/accounts.ts";
import { buildApp } from "../src/app.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { messageReceivedPush } from "../src/push/notification.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import { WorldMap } from "../src/world/game-map.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { markBuildings } from "../src/world/buildings.ts";
import { FULL_INTEL } from "../src/world/intel.ts";
import { parseSpaceId } from "../src/world/mapgen.ts";
import type { MapTerrain } from "../src/world/mapgen.ts";
import { fastestRoute, hopTimeMs, unitPace, wagonPace } from "../src/world/movement.ts";
import { MAX_REFRESH_SEC, MIN_REFRESH_SEC } from "../src/world/qa.ts";
import { DEFAULT_RULESET, PLAYER_COUNTS, defaultRuleset } from "../src/world/ruleset.ts";
import { UNIT_KINDS } from "../src/world/units.ts";
import { buildFightLog } from "../src/world/fight-log.ts";
import type { FightReportRow } from "../src/world/fight-log.ts";
import { buildView } from "../src/world/view.ts";
import type { BearerState, BuilderState, UnitState, WorldSnapshot } from "../src/world/view.ts";
import type { MessageView } from "../src/world/bearers.ts";
import { createTestDatabase, testConfig } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";
import { FIXTURE_MAP, HEX_ID_WORLD, sharesSide } from "./fixtures/map.ts";

const CONTRACT_DIR = join(import.meta.dirname, "..", "..", "tests", "contract");
const FIXED_GAME_ID = "00000000-0000-4000-8000-0000000000aa";
const FIXED_MESSAGE_ID = "00000000-0000-4000-8000-0000000000bb";
const FIXED_REMOVED_ID = "00000000-0000-4000-8000-0000000000cc";

/**
 * Compares `actual` with the committed golden file `name`. With `UPDATE_CONTRACT=1` it writes the file instead,
 * and only then. The failure says how to regenerate and that the client test must be reviewed too.
 */
function checkGolden(name: string, actual: unknown): void {
  const path = join(CONTRACT_DIR, name);
  const text = `${JSON.stringify(actual, null, 2)}\n`;
  if (process.env["UPDATE_CONTRACT"] === "1") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return;
  }
  const how =
    `The server output for tests/contract/${name} no longer matches the committed golden file. If the change is ` +
    "intended, regenerate with `cd server && UPDATE_CONTRACT=1 npm test`, then review the diff and also review " +
    "the Godot client test (tests/unit/test_contract.gd) and the client parsers, because the client reads this file.";
  let committed: unknown;
  try {
    committed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    assert.fail(`tests/contract/${name} is missing or unreadable. ${how}`);
  }
  assert.deepEqual(JSON.parse(text), committed, how);
}

function atHold(seat: number, slot: number): BearerState {
  return {
    seat, slot, state: "at_hold", messageId: null, orderId: null, route: null,
    fromIndex: null, toIndex: null, departedAt: null, arrivesAt: null, pausedAt: null, waitingOutside: false, lostUntil: null,
  };
}

const V1 = "70000000-0000-4000-8000-000000000001";
const V2 = "70000000-0000-4000-8000-000000000002";
/** One for each town of `HEX_ID_WORLD`, written out so that changing the server's list leaves the fixtures alone. */
const TOWN_NAMES_SHOWN = [
  "Marrowford", "Cinderwick", "Thistlecombe",
];
const M1 = "10000000-0000-4000-8000-000000000001";
const M2 = "10000000-0000-4000-8000-000000000002";
const M3 = "10000000-0000-4000-8000-000000000003";
const M4 = "10000000-0000-4000-8000-000000000004";
const M5 = "10000000-0000-4000-8000-000000000005";
const M6 = "10000000-0000-4000-8000-000000000006";
const M7 = "10000000-0000-4000-8000-000000000007";
const U1 = "30000000-0000-4000-8000-000000000001";
const U2 = "30000000-0000-4000-8000-000000000002";
const U3 = "30000000-0000-4000-8000-000000000003";
const U4 = "30000000-0000-4000-8000-000000000004";
const U5 = "30000000-0000-4000-8000-000000000005";
const U6 = "30000000-0000-4000-8000-000000000006";
const J1 = "a0000000-0000-4000-8000-000000000001";
const J2 = "a0000000-0000-4000-8000-000000000002";
const J3 = "a0000000-0000-4000-8000-000000000003";
const J4 = "a0000000-0000-4000-8000-000000000004";
const J5 = "a0000000-0000-4000-8000-000000000005";
const L1 = "30000000-0000-4000-8000-0000000000f1";
const L2 = "30000000-0000-4000-8000-0000000000f2";
const L3 = "30000000-0000-4000-8000-0000000000f3";
const L4 = "30000000-0000-4000-8000-0000000000f4";
const E1 = "50000000-0000-4000-8000-000000000001";
const E2 = "50000000-0000-4000-8000-000000000002";
const W1 = "90000000-0000-4000-8000-000000000001";
const W2 = "90000000-0000-4000-8000-000000000002";
const W3 = "90000000-0000-4000-8000-000000000003";
const W4 = "90000000-0000-4000-8000-000000000004";
const L8 = "30000000-0000-4000-8000-0000000000f8";
const L5 = "90000000-0000-4000-8000-0000000000f5";
const L6 = "30000000-0000-4000-8000-0000000000f6";
const L7 = "30000000-0000-4000-8000-0000000000f7";
const T1 = "b0000000-0000-4000-8000-000000000001";
const T2 = "b0000000-0000-4000-8000-000000000002";
const T3 = "b0000000-0000-4000-8000-000000000003";

function idleUnit(seat: number, id: string, kind: UnitState["kind"], space: UnitState["space"]): UnitState {
  return { seat, id, kind, space, destination: null, nextSpace: null, departedAt: null, arrivesAt: null, damage: 0, heldDestination: null };
}

/**
 * One fixed world: seat 0 and seat 1 each have a bearer on the road, seat 2's bearer is seen only by seat 1. Seat 0 has
 * an idle and a moving unit, three Builders and a queue (#530), seats 1 and 2 idle units, two spaces and one road are damaged,
 * a fight runs at "2,-2" with a wounded Soldier of seat 1, and seats 0 and 1 have lost units. Seat 0 holds one enemy's space
 * at full intel and so sees it; seat 1's intel is draining.
 * Seat 0 also has a destroyed bearer, its message marked and its loss without a place (#444), and a fight has stopped seat 2's (#419).
 * The fixture is synthetic: it is not a state the server can reach (seat 0 is frozen while also the host and the target of
 * an open kick vote), chosen so each view carries a different mix of freeze reasons.
 * Seat 0 has a Wagon on the way home and one out of its vision, and has lost one in sight and one not; seat 2 has one on the road and one a fight has stopped (#503).
 */
function builder(seat: number, slot: number, parts: Partial<BuilderState>): BuilderState {
  return {
    seat, slot, state: "at_hold", jobId: null, space: null, destination: null, nextSpace: null, departedAt: null,
    arrivesAt: null, pausedAt: null, waitingOutside: false, lostUntil: null, repair: null, ...parts,
  };
}

function fixedSnapshot(refreshIntervalMs: number | null, clockSpeed = 1, clockPaused = false): WorldSnapshot {
  const messages: MessageView[] = [
    { id: M1, fromSeat: 0, toSeat: 1, body: "undelivered from 0 to 1", sentAt: 100, deliveredAt: null },
    { id: M2, fromSeat: 1, toSeat: 0, body: "delivered from 1 to 0", sentAt: 200, deliveredAt: 900 },
    { id: M3, fromSeat: 2, toSeat: 1, body: "delivered from 2 to 1", sentAt: 250, deliveredAt: 800 },
    { id: M4, fromSeat: 0, toSeat: 2, body: "secret from 0 to 2", sentAt: 300, deliveredAt: null, bearerKilled: true },
  ];
  return {
    serverTime: 5000,
    clockSpeed,
    clockPaused,
    revision: 7,
    refreshIntervalMs,
    config: DEFAULT_RULESET,
    map: HEX_ID_WORLD,
    messages,
    // One of each reason: seat 0 sees "qa" and "inactivity", seat 1 sees "vote" and "inactivity" (a view leaves out its own seat).
    frozenSeats: [{ seat: 0, reason: "vote" }, { seat: 1, reason: "qa" }, { seat: 2, reason: "inactivity" }],
    // Seat 0 is the host: the code is in its view and not in seat 1's.
    invite: { hostSeat: 0, code: "K7QM-2XPA" },
    fights: [{ space: "2,-2", attacker: "enemies" }],
    // Seat 0 has a Builder repairing, one on its way home and one lost; seat 1 one on its way, which seat 0 sees only
    // while its space is in seat 0's vision, without its job.
    builders: [
      builder(0, 0, { state: "working", jobId: J1, space: "0,1", repair: { space: "0,1", doneAt: 3_605_000 } }),
      builder(0, 1, {
        state: "travelling", space: "-2,0", destination: "-3,0", nextSpace: "-3,0", departedAt: 4000, arrivesAt: 604_000,
      }),
      builder(0, 2, { state: "lost", lostUntil: 86_405_000 }),
      // Out of seat 0's vision (#554): its view says only that it is away.
      builder(0, 3, { state: "working", space: "3,0", repair: { space: "3,0", doneAt: 7_205_000 } }),
      builder(1, 0, {
        state: "travelling", jobId: J4, space: "-2,0", destination: "0,1", nextSpace: "-1,0", departedAt: 4000,
        arrivesAt: 604_000,
      }),
      builder(2, 0, {}),
    ],
    builds: [
      { seat: 0, id: J1, kind: "repair", building: null, space: "0,1", started: true, paused: false },
      { seat: 0, id: J2, kind: "repair", building: null, space: "-2,0", started: true, paused: true },
      { seat: 0, id: J3, kind: "repair", building: null, space: "0,2", started: false, paused: false },
      { seat: 1, id: J4, kind: "repair", building: null, space: "0,1", started: true, paused: false },
      { seat: 0, id: J5, kind: "build", building: "lumber_camp", space: "1,-1", started: false, paused: false },
    ],
    // Seat 0 has a site in its vision being built, one out of its vision whose Builder has not arrived, and a farm; of
    // seat 1's, the site on the map and the one that is not.
    buildings: [
      {
        seat: 0, space: "-2,0", kind: "quarry", access: "-2,0", built: false, revealed: true, workDoneMs: 3_600_000,
        countedAt: 2000, arrived: [{ good: "wood", amount: 9 }], nextOutputAt: null,
      },
      {
        seat: 0, space: "3,0", kind: "fishery", access: "2,0", built: false, revealed: false, workDoneMs: 0,
        countedAt: null, arrived: [], nextOutputAt: null,
      },
      {
        seat: 0, space: "-1,0", kind: "farm", access: "-1,0", built: true, revealed: true, workDoneMs: 21_600_000,
        countedAt: null, arrived: [], nextOutputAt: 9000,
      },
      {
        seat: 1, space: "2,-2", kind: "mine", access: "2,-2", built: false, revealed: true, workDoneMs: 5,
        countedAt: null, arrived: [{ good: "wood", amount: 4 }], nextOutputAt: null,
      },
      {
        seat: 1, space: "0,1", kind: "gold_mine", access: "0,1", built: false, revealed: false, workDoneMs: 0,
        countedAt: null, arrived: [], nextOutputAt: null,
      },
    ],
    // Seat 0 has a Soldier in training and a Scout waiting; seat 1's job is in no view of seat 0.
    training: [
      { seat: 0, id: T1, kind: "soldier", finishesAt: 14_405_000 },
      { seat: 0, id: T2, kind: "scout", finishesAt: null },
      { seat: 1, id: T3, kind: "scout", finishesAt: 7_205_000 },
    ],
    wagons: [
      {
        seat: 0, id: W1, space: "-1,0", destination: "-3,0", nextSpace: "-2,0", departedAt: 1000, arrivesAt: 901_000,
        pausedAt: null, waitingOutside: false, cargo: [{ good: "food", amount: 7 }, { good: "grain", amount: 40 }],
      },
      {
        seat: 2, id: W2, space: "0,0", destination: "0,2", nextSpace: "0,1", departedAt: 2000, arrivesAt: 902_000,
        pausedAt: null, waitingOutside: false, cargo: [{ good: "gold", amount: 12 }],
      },
      {
        seat: 2, id: W3, space: "0,2", destination: "0,0", nextSpace: "0,1", departedAt: 3000, arrivesAt: 903_000,
        pausedAt: 4000, waitingOutside: true, cargo: [{ good: "metal", amount: 3 }],
      },
      // Out of seat 0's vision (#586): its view says only that it is away, where to and what it carries.
      {
        seat: 0, id: W4, space: "3,0", destination: "-3,0", nextSpace: "2,0", departedAt: 1000, arrivesAt: 901_000,
        pausedAt: null, waitingOutside: false, cargo: [{ good: "food", amount: 5 }],
      },
    ],
    losses: [
      // A Builder the seat could not see die (#554): no place.
      { seat: 0, unitId: L6, kind: "builder", space: null, lostAt: 1500 },
      { seat: 0, unitId: L4, kind: "bearer", space: null, lostAt: 2500 },
      // A Wagon the seat could not see die (#586): no place.
      { seat: 0, unitId: L8, kind: "wagon", space: null, lostAt: 2600, cargo: [{ good: "stone", amount: 4 }] },
      { seat: 0, unitId: L1, kind: "soldier", space: "1,-1", lostAt: 3000 },
      { seat: 0, unitId: L2, kind: "builder", space: "0,1", lostAt: 4000 },
      { seat: 0, unitId: L5, kind: "wagon", space: "0,2", lostAt: 2000, cargo: [{ good: "wood", amount: 9 }, { good: "logs", amount: 2 }] },
      { seat: 1, unitId: L3, kind: "soldier", space: "2,-2", lostAt: 4500 },
      // Disbanded for its upkeep (#509), not destroyed.
      { seat: 0, unitId: L6, kind: "scout", space: "3,-3", lostAt: 4600, missing: ["food"] },
      // What a raid took from the seat's town (#507).
      { seat: 0, unitId: L7, kind: "raid", space: "-2,0", lostAt: 4700, robbed: "town", cargo: [{ good: "gold", amount: 1 }, { good: "food", amount: 2 }] },
    ],
    damaged: new Set(["0,1", "-2,0"]),
    damagedPlaces: [{ space: "-2,0", kind: "town", level: 1 }],
    // Different amounts for each seat, and nothing for most goods, which the view then lists at zero.
    // One town of seat 0 (#504): a line working, one with stored goods waiting, the rest empty; seat 1 has none.
    townLines: (["grain", "fish", "logs", "stone", "ore"] as const).map((good) => ({
      seat: 0,
      space: "-2,0",
      good,
      stored: good === "grain" ? 7 : good === "logs" ? 2 : 0,
      requestHours: good === "stone" ? 0 : good === "ore" ? 3 : 6,
      disabled: good === "fish",
      doneAt: good === "grain" ? 8000 : null,
    })),
    townGoods: [
      { seat: 0, space: "-2,0", good: "food", amount: 4 },
      { seat: 0, space: "-2,0", good: "gold", amount: 2 },
    ],
    townOwners: HEX_ID_WORLD.places.towns.flatMap(({ space, seat }) => (seat === null ? [] : [{ space, seat }])),
    townNames: HEX_ID_WORLD.places.towns.map(({ space }, index) => ({ space, name: TOWN_NAMES_SHOWN[index] ?? "" })),
    nextTownWagonAt: 9000,
    // Neither seat has food, so both are warned; seat 0's Wagon brings some in time.
    nextUpkeepAt: 86_400_000,
    supply: [
      { seat: 0, good: "gold", amount: 35 },
      { seat: 0, good: "wood", amount: 100 },
      { seat: 1, good: "gold", amount: 7 },
      { seat: 1, good: "cut_stone", amount: 12 },
      { seat: 2, good: "metal", amount: 99 },
    ],
    sendQueue: [
      { id: M5, seat: 0, idempotencyKey: M1, kind: "order", unitId: U2, destination: "0,2" },
      { id: M6, seat: 0, idempotencyKey: M2, kind: "message", toSeat: 1, body: "waiting from 0 to 1", place: "1,0" },
      { id: M7, seat: 1, idempotencyKey: M3, kind: "message", toSeat: 0, body: "waiting from 1 to 0" },
    ],
    kickVotes: [
      { voteId: V1, target: 1, yes: 2, needed: 3, youVoted: true },
      { voteId: V2, target: 0, yes: 0, needed: 2, youVoted: false },
    ],
    units: [
      idleUnit(0, U1, "scout", "3,-3"),
      {
        seat: 0, id: U2, kind: "soldier", space: "0,0", destination: "0,2", nextSpace: "0,1",
        departedAt: 4000, arrivesAt: 904_000, damage: 0, heldDestination: null,
      },
      idleUnit(0, U5, "scout", "0,0"),
      idleUnit(1, U3, "scout", "-3,0"),
      idleUnit(2, U4, "soldier", "0,0"),
      { ...idleUnit(1, U6, "soldier", "2,-2"), damage: 1 },
    ],
    roads: [{ from: "-2,0", to: "-1,0", condition: 40 }],
    enemies: [
      { id: E1, space: "2,-2", damage: 0 },
      { id: E2, space: "0,2", damage: 0 },
    ],
    intel: [
      { seat: 0, space: "2,-2", level: FULL_INTEL, since: 2000, rising: true },
      { seat: 0, space: "1,-1", level: 0, since: 4100, rising: true },
      { seat: 1, space: "0,2", level: FULL_INTEL, since: 1400, rising: false },
    ],
    bearers: [
      atHold(0, 0),
      {
        seat: 0, slot: 1, state: "outbound", messageId: M1, orderId: null,
        route: ["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3"],
        fromIndex: 0, toIndex: 1, departedAt: 1000, arrivesAt: 3000, pausedAt: null, waitingOutside: false, lostUntil: null,
      },
      { ...atHold(0, 2), state: "lost", lostUntil: 86_405_000 },
      atHold(1, 0),
      {
        seat: 1, slot: 1, state: "returning", messageId: M2, orderId: null,
        route: ["3,-3", "2,-2", "1,-1", "0,0", "-1,0", "-2,0", "-3,0"],
        fromIndex: 4, toIndex: 5, departedAt: 2000, arrivesAt: 4000, pausedAt: null, waitingOutside: false, lostUntil: null,
      },
      {
        seat: 2, slot: 0, state: "outbound", messageId: M3, orderId: null,
        route: ["0,2", "0,1", "0,0", "1,-1", "2,-2", "3,-3"],
        fromIndex: 3, toIndex: 4, departedAt: 3000, arrivesAt: 6000, pausedAt: 4000, waitingOutside: false, lostUntil: null,
      },
    ],
  };
}

/** Every code point whose character matches `test`, as inclusive [first, last] ranges. */
function codeRanges(test: (char: string) => boolean): [number, number][] {
  const ranges: [number, number][] = [];
  for (let code = 0; code <= 0x10ffff; code += 1) {
    if (!test(String.fromCodePoint(code))) {
      continue;
    }
    const last = ranges.at(-1);
    if (last?.[1] === code - 1) {
      last[1] = code;
    } else {
      ranges.push([code, code]);
    }
  }
  return ranges;
}

/** A map for the path cases: its spaces in the order that settles ties, their terrain and its roads. */
interface PathMap {
  spaces: string[];
  terrain: Record<string, MapTerrain>;
  roads: { from: string; to: string; condition: number }[];
}

/** A map from `q,r terrain` pairs, in the order given, with roads as `[from, to, condition]`. */
function pathMap(spaces: [string, MapTerrain][], roads: [string, string, number][] = []): PathMap {
  return {
    spaces: spaces.map(([space]) => space),
    terrain: Object.fromEntries(spaces),
    roads: roads.map(([from, to, condition]) => ({ from, to, condition })),
  };
}

/** Numbers from 0 to below `bound`, the same every run. */
function sequence(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * bound);
  };
}

/** A hexagon of mixed terrain and roads, with its spaces shuffled so ties are not settled by position. */
function mixedMap(seed: number, radius: number): PathMap {
  const next = sequence(seed);
  const ids: string[] = [];
  for (let q = -radius; q <= radius; q += 1) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r += 1) {
      ids.push(`${String(q)},${String(r)}`);
    }
  }
  for (let index = ids.length - 1; index > 0; index -= 1) {
    const other = next(index + 1);
    [ids[index], ids[other]] = [ids[other] as string, ids[index] as string];
  }
  const kinds: MapTerrain[] = ["open", "open", "open", "open", "forest", "hills", "mountains", "river", "lake"];
  const spaces = ids.map((id): [string, MapTerrain] => [id, kinds[next(kinds.length)] as MapTerrain]);
  const roads: [string, string, number][] = [];
  for (const [index, from] of ids.entries()) {
    for (const to of ids.slice(index + 1)) {
      if (sharesSide(parseSpaceId(from), parseSpaceId(to)) && next(5) === 0) {
        roads.push([from, to, [100, 100, 37, 0][next(4)] as number]);
      }
    }
  }
  return pathMap(spaces, roads);
}

function worldMapOf(map: PathMap): WorldMap {
  const stored: StoredMap = {
    generatorVersion: 1,
    players: 4,
    radius: 1,
    market: map.spaces[0] as string,
    capital: [],
    spaces: map.spaces,
    terrain: map.terrain,
    roads: map.roads,
    roadExits: [],
    deposits: {},
    domains: [],
  };
  return new WorldMap(stored);
}

/** Every case's map, ends and the path the server takes (empty when there is no hop to make). */
function pathCases(): {
  hopTimes: unknown[];
  maps: Record<string, PathMap>;
  cases: { name: string; map: string; from: string; destination: string; path: string[] }[];
} {
  const open = (...ids: string[]): [string, MapTerrain][] => ids.map((id) => [id, "open"]);
  const row = (terrain: MapTerrain): [string, MapTerrain][] => [["0,0", "open"], ["1,0", terrain], ["2,0", "open"]];
  // Two equally fast ways from "0,0" to "1,1", through "1,0" or through "0,1".
  const maps: Record<string, PathMap> = {
    tie: pathMap(open("0,0", "1,0", "0,1", "1,1")),
    tieReordered: pathMap(open("0,0", "0,1", "1,0", "1,1")),
    roughMiddle: pathMap([["0,0", "open"], ["1,0", "forest"], ["0,1", "open"], ["1,1", "open"]]),
    road: pathMap(open("0,0", "1,0", "0,1", "1,1"), [["0,0", "0,1", 100], ["0,1", "1,1", 100]]),
    brokenRoad: pathMap(open("0,0", "1,0", "0,1", "1,1"), [["0,0", "0,1", 0], ["0,1", "1,1", 0]]),
    // The way through "1,0" is listed first, so only the damaged road's speed-up takes the other one.
    damagedRoad: pathMap(open("0,0", "1,0", "0,1", "1,1"), [["0,0", "0,1", 10], ["0,1", "1,1", 10]]),
    lake: pathMap(row("lake")),
    mountainsWithoutRoad: pathMap([...row("mountains"), ["1,-1", "forest"], ["2,-1", "hills"]]),
    mountainRoad: pathMap(row("mountains"), [["0,0", "1,0", 100], ["1,0", "2,0", 100]]),
    riverHalfRoad: pathMap(row("river"), [["0,0", "1,0", 40]]),
    island: pathMap(open("0,0", "1,0", "3,0")),
    mixedA: mixedMap(11, 4),
    mixedB: mixedMap(29, 4),
  };
  const cases: [string, string, string, string][] = [
    ["a tie goes to the space listed first", "tie", "0,0", "1,1"],
    ["the same tie with the order swapped", "tieReordered", "0,0", "1,1"],
    ["rough ground is avoided", "roughMiddle", "0,0", "1,1"],
    ["a road is preferred", "road", "0,0", "1,1"],
    ["a road at condition 0 gives nothing", "brokenRoad", "0,0", "1,1"],
    ["a damaged road is kept to where the ways are otherwise equal", "damagedRoad", "0,0", "1,1"],
    ["no way across a lake", "lake", "0,0", "2,0"],
    ["mountains are gone around", "mountainsWithoutRoad", "0,0", "2,0"],
    ["mountains are crossed by road", "mountainRoad", "0,0", "2,0"],
    ["a road into a river does not lead out of it", "riverHalfRoad", "0,0", "2,0"],
    ["a road into a river can end there", "riverHalfRoad", "0,0", "1,0"],
    ["an unreachable destination", "island", "0,0", "3,0"],
    ["the unit's own space", "tie", "0,0", "0,0"],
  ];
  for (const [name, seed] of [["mixedA", 3], ["mixedB", 7]] as const) {
    const next = sequence(seed);
    const { spaces } = maps[name] as PathMap;
    for (let index = 0; index < 30; index += 1) {
      const from = spaces[next(spaces.length)] as string;
      const to = spaces[next(spaces.length)] as string;
      cases.push([`${name} ${String(index)}`, name, from, to]);
    }
  }
  const pace = unitPace(DEFAULT_RULESET);
  return {
    hopTimes: [false, true].flatMap((rough) =>
      [null, 0, 1, 10, 33, 37, 50, 99, 100].map((condition) => ({
        rough,
        condition,
        ms: hopTimeMs(pace, rough ? "rough" : "open", condition === null ? null : { condition }),
      })),
    ),
    maps,
    cases: cases.map(([name, map, from, destination]) => ({
      name,
      map,
      from,
      destination,
      path: fastestRoute(pace, worldMapOf(maps[map] as PathMap), [], from, destination)?.path ?? [],
    })),
  };
}

describe("golden contract fixtures", () => {
  /** Guards the travel-time numbers the client copies to plan a unit's route: the same in every size of game. */
  it("matches the golden travel numbers", () => {
    for (const players of PLAYER_COUNTS) {
      assert.deepEqual(unitPace(defaultRuleset(players)), unitPace(DEFAULT_RULESET));
    }
    checkGolden("travel_numbers.json", unitPace(DEFAULT_RULESET));
  });

  /** Guards the client's pathfinding: hop times and whole paths, ties and impassable ground included, as the server has them. */
  it("matches the golden path cases", () => {
    checkGolden("path_cases.json", pathCases());
  });

  /**
   * Guards the client drawing a Wagon's path with the unit's pace (#549): on every whole road condition a Wagon's hop
   * takes exactly the unit's time scaled by the seconds per hop, so both take the same paths, ties included.
   */
  it("gives a Wagon the unit's paths", () => {
    const unit = unitPace(DEFAULT_RULESET);
    const wagon = wagonPace(DEFAULT_RULESET);
    for (const ground of ["open", "rough"] as const) {
      for (const condition of [null, ...Array.from({ length: 101 }, (_, value) => value)]) {
        const road = condition === null ? null : { condition };
        assert.equal(
          hopTimeMs(wagon, ground, road) * unit.seconds_per_hop,
          hopTimeMs(unit, ground, road) * wagon.seconds_per_hop,
          `${ground} ${String(condition)}`,
        );
      }
    }
    const { maps, cases } = pathCases();
    for (const { name, map, from, destination, path } of cases) {
      const found = fastestRoute(wagon, worldMapOf(maps[map] as PathMap), [], from, destination);
      assert.deepEqual(found?.path ?? [], path, name);
    }
  });

  /** Guards the per-seat view: seat 0 (refreshIntervalMs null) as the real `buildView` produces it. */
  it("matches the golden view for seat 0", () => {
    checkGolden("view_seat0.json", buildView(fixedSnapshot(null), 0));
  });

  /** Guards the per-seat view: seat 1 (refreshIntervalMs a number, clock at speed 60 and paused) as the real `buildView` produces it. */
  it("matches the golden view for seat 1", () => {
    checkGolden("view_seat1.json", buildView(fixedSnapshot(1500, 60, true), 1));
  });

  /** Guards the combat log the client parses (#417): two fights of seat 0, one with another seat's Soldier struck. */
  it("matches the golden fight log", () => {
    const row = (fight: number, at: number, ended: number, struck: Partial<FightReportRow> = {}): FightReportRow => ({
      fight_id: `60000000-0000-4000-8000-00000000000${String(fight)}`,
      space: fight === 1 ? "2,-2" : "0,1",
      round_at: String(at),
      soldiers: 2,
      hits: 1,
      struck_seat: null,
      struck_unit: null,
      struck_destroyed: null,
      raider_destroyed: false,
      // Fight 1: the raider attacked in a town and two players' Soldiers took part.
      applied:
        fight === 1
          ? { attacker: "enemies", penalties: [{ kind: "town", points: 1 }], bonus: 2 }
          : { attacker: "soldiers", penalties: [], bonus: 0 },
      ended_at: String(ended),
      ...struck,
    });
    const rows = [
      row(1, 3_600_000, 10_800_000, { struck_seat: 0, struck_unit: U2, struck_destroyed: false, hits: 0 }),
      row(1, 7_200_000, 10_800_000, { struck_seat: 2, struck_destroyed: true, hits: 0 }),
      row(1, 10_800_000, 10_800_000, { struck_seat: 0, struck_unit: U2, struck_destroyed: true, raider_destroyed: true }),
      row(2, 14_400_000, 14_400_000),
    ];
    checkGolden("fights.json", buildFightLog(20_000_000, 0, rows));
  });

  /** Guards the refresh limits the client duplicates: the QA range the server accepts, in seconds. */
  it("matches the golden refresh limits", () => {
    checkGolden("limits.json", { minRefreshSec: MIN_REFRESH_SEC, maxRefreshSec: MAX_REFRESH_SEC });
  });

  /** Guards the world constants the client duplicates: full intel, the unit kinds and the building on each mark. */
  it("matches the golden world constants", () => {
    checkGolden("world_constants.json", { fullIntel: FULL_INTEL, unitKinds: UNIT_KINDS, markBuildings: markBuildings() });
  });

  /** Guards the name rules the client duplicates: the length limit, refused control characters and trimmed characters. */
  it("matches the golden name rules", () => {
    checkGolden("name_rules.json", {
      maxLength: MAX_NAME_LENGTH,
      refusedInside: codeRanges((char) => validateDisplayName(`a${char}a`) === null),
      trimmed: codeRanges((char) => validateDisplayName(`${char}a${char}`) === "a"),
    });
  });

  /** Guards the channel id and tap data the client duplicates, as the real `messageReceivedPush` builds them. */
  it("matches the golden push notification", () => {
    const { channelId, data } = messageReceivedPush(FIXED_GAME_ID);
    checkGolden("push.json", { channelId, data });
  });

  describe("through the routes", () => {
    let db: TestDatabase;
    let app: FastifyInstance;
    let wall: FakeWallClock;
    let gameId: string;
    let token = "";

    /** Replaces the random ids a real run produces with fixed ones, so the output can be compared. */
    function fixIds(value: unknown): unknown {
      return JSON.parse(JSON.stringify(value).replaceAll(gameId, FIXED_GAME_ID)) as unknown;
    }

    beforeEach(async () => {
      db = await createTestDatabase();
      await runMigrations(db.pool, MIGRATIONS_DIR);
      wall = new FakeWallClock();
      app = await buildApp({ config: testConfig(), pool: db.pool, wall });
      gameId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 1 });
      const registered = (await app.inject({ method: "POST", url: "/accounts", payload: { name: "Alice" } }))
        .json<{ account_id: string; token: string }>();
      token = registered.token;
      await db.pool.query("UPDATE seats SET account_id = $3 WHERE game_id = $1 AND index = $2", [
        gameId, 0, registered.account_id,
      ]);
    });
    afterEach(async () => {
      await app.close();
      await db.close();
    });

    const get = async (url: string): Promise<unknown> =>
      (await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } })).json();

    const send = (body: string, idempotencyKey: string): Promise<LightMyRequestResponse> =>
      app.inject({
        method: "POST",
        url: `/games/${gameId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        payload: { toSeat: 1, body, idempotencyKey },
      });

    /** Guards the device platform the client sends: `POST /devices` accepts it and the server stores it. */
    it("matches the golden device platform", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/devices",
        headers: { authorization: `Bearer ${token}` },
        payload: { token: "contract-device-token", platform: "android" },
      });
      assert.equal(response.statusCode, 204);
      const stored = await db.pool.query<{ platform: string }>("SELECT platform FROM device_tokens");
      checkGolden("device.json", stored.rows[0]);
    });

    /** Guards `GET /games`: both lists of the body the client's `GameEntry` parsers read. */
    it("matches the golden game list", async () => {
      const removedId = await createGame(db.pool, wall, { map: FIXTURE_MAP, seed: 2 });
      await db.pool.query(
        "INSERT INTO kicked_accounts (game_id, account_id, kicked_at) SELECT $1, account_id, 0 FROM seats WHERE game_id = $2 AND index = 0",
        [removedId, gameId],
      );
      const body = JSON.stringify(await get("/games")).replaceAll(removedId, FIXED_REMOVED_ID);
      checkGolden("games.json", fixIds(JSON.parse(body)));
    });

    /** Guards the `?since=<current revision>` reply the poller treats as "unchanged". */
    it("matches the golden unchanged reply", async () => {
      // A sent message moves the revision and the clock moves on, so neither number is zero.
      await send("a message to move the revision on", "20000000-0000-4000-8000-000000000002");
      wall.advance(12_345);
      const view = (await get(`/games/${gameId}/view`)) as { revision: number };
      checkGolden("view_unchanged.json", await get(`/games/${gameId}/view?since=${String(view.revision)}`));
    });

    /** Guards the reply the client reads when it taps an outer town reserved for it (#505): cost, route and Wagon. */
    it("matches the golden claim preview", async () => {
      const map = {
        ...FIXTURE_MAP,
        domains: FIXTURE_MAP.domains.map((domain) => (domain.seat === 0 ? { ...domain, outerTowns: ["c1"] } : domain)),
      };
      const account = await db.pool.query<{ account_id: string }>("SELECT account_id FROM seats WHERE game_id = $1 AND index = 0", [gameId]);
      const claiming = await createGame(db.pool, wall, {
        map, seed: 1, accountIds: [(account.rows[0] as { account_id: string }).account_id],
      });
      checkGolden("claim_preview.json", await get(`/games/${claiming}/towns/c1/claim`));
    });

    /** Guards the HTTP status and the single error body shape `{ error: { code, message } }`, here the identical 404 for an unknown game. */
    it("matches the golden error reply", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/games/${FIXED_GAME_ID}/view`,
        headers: { authorization: `Bearer ${token}` },
      });
      checkGolden("error_not_found.json", { status: response.statusCode, body: response.json<unknown>() });
    });

    /** Guards the message-send reply and the message list shape: a sent message appears in the sender's view. */
    it("matches the golden message-send reply and message list", async () => {
      wall.advance(4_321);
      const sent = await send("hello", "20000000-0000-4000-8000-000000000001");
      const reply = sent.json<{ messageId: string; sentAt: number }>();
      const view = (await get(`/games/${gameId}/view`)) as { messages: MessageView[] };
      const swap = (value: unknown): unknown =>
        JSON.parse(JSON.stringify(value).replaceAll(reply.messageId, FIXED_MESSAGE_ID)) as unknown;
      checkGolden("message_sent.json", swap(reply));
      checkGolden("messages_seat0.json", swap(view.messages));
    });

    /** Guards the message shape of a letter carrying a place (#577): `place` is the space id beside the body. */
    it("matches the golden message list of a letter with a place", async () => {
      wall.advance(4_321);
      const sent = await app.inject({
        method: "POST",
        url: `/games/${gameId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        payload: { toSeat: 1, body: "look there", place: "c1", idempotencyKey: "20000000-0000-4000-8000-000000000003" },
      });
      const view = (await get(`/games/${gameId}/view`)) as { messages: MessageView[] };
      const text = JSON.stringify(view.messages).replaceAll(sent.json<{ messageId: string }>().messageId, FIXED_MESSAGE_ID);
      checkGolden("messages_place_seat0.json", JSON.parse(text));
    });
  });

  /** The sheet the map workbench hands to Godot (#344), with one drawn map and one refused one. */
  it("map_sheet.json", () => {
    const map = {
      generatorVersion: 1,
      players: 4,
      radius: 1,
      market: "0,0",
      capital: ["0,0"],
      spaces: ["-1,0", "-1,1", "0,-1", "0,0", "0,1", "1,-1", "1,0", "2,-1"],
      terrain: {
        "-1,0": "open", "-1,1": "forest", "0,-1": "hills", "0,0": "open", "0,1": "mountains", "1,-1": "river", "1,0": "open",
        "2,-1": "lake",
      } as const,
      roads: [{ from: "-1,0", to: "0,0", condition: 100 }],
      roadExits: [{ space: "-1,0", from: "0,0" }],
      deposits: { "0,-1": "stone" as const, "1,0": "ore" as const, "0,0": "gold" as const },
      domains: [{ seat: 0, hold: "-1,0", towns: ["1,0"], outerTowns: ["2,-1"], units: [{ kind: "scout" as const, space: "0,0" }] }],
    };
    const options = parseArgs(["--players", "4", "--seeds", "5"]);
    const variants = [
      { name: "default", savedFor: null, overrides: {} },
      { name: "map_hold_spacing_hexes=99", savedFor: null, overrides: { map_hold_spacing_hexes: 99 } },
    ];
    checkGolden("map_sheet.json", buildSheet(options, variants, () => map));
  });
});
