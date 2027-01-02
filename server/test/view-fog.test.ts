/**
 * Covers the fog rules of unit vision and intel in the pure `buildView` (issue #199, design MH-03, decided
 * 2026-11-29): vision from the hold and the seat's own units; allies and bearers shown by vision alone; enemies only
 * where a space is both in vision and at the seat's full intel; each seat's own intel and nobody else's.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FULL_INTEL } from "../src/world/intel.ts";
import { SEAT_HOLDS, SPACES, hopDistances, FIXTURE_WORLD } from "./fixtures/map.ts";
import type { SpaceId } from "./fixtures/map.ts";
import { DEFAULT_RULESET } from "../src/world/ruleset.ts";
import { buildView } from "../src/world/view.ts";
import { visionOf } from "../src/world/vision.ts";
import type {
  BearerState, EnemyState, SeatIntelState, UnitState, ViewConfig, WorldSnapshot,
} from "../src/world/view.ts";

import { townNamesOf } from "./helpers.ts";

const NOW = 50_000_000;
const HOUR = 3_600_000;

const fightsAt = (...spaces: SpaceId[]): WorldSnapshot["fights"] => spaces.map((space) => ({ space, attacker: "soldiers" }));

function snapshot(parts: Partial<WorldSnapshot> = {}, config: Partial<ViewConfig> = {}): WorldSnapshot {
  return {
    serverTime: NOW, clockSpeed: 1, clockPaused: false, revision: 1, refreshIntervalMs: null, config: { ...DEFAULT_RULESET, ...config }, map: FIXTURE_WORLD,
    bearers: [], units: [], builders: [], builds: [], buildings: [], training: [], wagons: [], enemies: [], intel: [], fights: [], losses: [], supply: [], townLines: [], townGoods: [], townOwners: [], townNames: townNamesOf(parts.map ?? FIXTURE_WORLD), nextTownWagonAt: null, nextUpkeepAt: null, damaged: new Set(), damagedPlaces: [], roads: [], messages: [], sendQueue: [], frozenSeats: [], kickVotes: [], invite: { hostSeat: null, code: null }, ...parts,
  };
}

function unit(seat: number, id: string, space: SpaceId, kind: UnitState["kind"] = "soldier"): UnitState {
  return { seat, id, kind, space, destination: null, nextSpace: null, departedAt: null, arrivesAt: null, damage: 0, heldDestination: null };
}

function moving(seat: number, id: string, space: SpaceId, nextSpace: SpaceId, destination: SpaceId): UnitState {
  return { seat, id, kind: "soldier", space, destination, nextSpace, departedAt: NOW - 10, arrivesAt: NOW + 10, damage: 0, heldDestination: null };
}

/** A bearer outbound from `from` to `to`. */
function bearer(seat: number, from: SpaceId, to: SpaceId): BearerState {
  return {
    seat, slot: 1, state: "outbound", messageId: "secret-message", orderId: null, route: [from, to],
    fromIndex: 0, toIndex: 1, departedAt: NOW - 10, arrivesAt: NOW + 10, pausedAt: null, waitingOutside: false, lostUntil: null,
  };
}

/** Intel a Scout is holding full. */
function held(seat: number, space: SpaceId): SeatIntelState {
  return { seat, space, level: FULL_INTEL, since: NOW - 1000, rising: true };
}

const within = (from: SpaceId, radius: number, space: SpaceId): boolean =>
  (hopDistances(from).get(space) ?? Infinity) <= radius;

describe("unit vision", () => {
  /** Guards the vision rule exhaustively: for every seat, every space its one unit can stand in and radius 1 and 2, vision is exactly the hold's radius plus the unit's own radius. */
  it("is the hold's vision plus each own unit's", () => {
    for (const radius of [1, 2]) {
      for (const [seat, hold] of SEAT_HOLDS.entries()) {
        for (const at of SPACES) {
          const vision = visionOf(snapshot({ units: [unit(seat, "mine", at)] }, { unit_vision_radius_hops: radius }), seat);
          const expected = SPACES.filter((space) => within(hold, 2, space) || within(at, radius, space));
          assert.deepEqual([...vision].sort(), [...expected].sort(), `seat ${String(seat)}, ${at}, ${String(radius)}`);
        }
      }
    }
  });

  /** Guards the location rule: a travelling unit sees from the space it left, not from the one it is heading to. */
  it("is centred on the space a travelling unit left", () => {
    const vision = visionOf(snapshot({ units: [moving(0, "mine", "hub", "b2", "B_hold")] }), 0);
    assert.ok(vision.has("c1"));
    assert.equal(vision.has("b1"), false);
  });

  /** Guards "only your own units": other seats' units, enemies and any bearer, however near, add no vision. */
  it("gets nothing from other seats' units, enemies or bearers", () => {
    const world = snapshot({
      units: [unit(1, "ally", "a2", "scout")],
      enemies: [{ id: "enemy", space: "a2", damage: 0 }],
      bearers: [bearer(0, "a2", "hub"), bearer(1, "a2", "hub")],
    });
    assert.deepEqual([...visionOf(world, 0)].sort(), ["A_hold", "a1", "a2"]);
  });
});

/** What the entry of an unwounded Soldier that is not fighting adds (#416). */
const WELL = { health: 2, maxHealth: 2, fighting: false, heldDestination: null };

describe("allied units", () => {
  /** Guards allied visibility exhaustively: with the viewer's unit in any space, another seat's unit is listed exactly when the space it is in is in vision, for every unit kind. */
  it("shows another seat's unit exactly when its space is in vision", () => {
    for (const mine of SPACES) {
      for (const theirs of SPACES) {
        for (const kind of ["soldier", "scout"] as const) {
          const view = buildView(snapshot({ units: [unit(0, "mine", mine), unit(1, "theirs", theirs, kind)] }), 0);
          const expected = within("A_hold", 2, theirs) || within(mine, 1, theirs);
          assert.deepEqual(
            view.units.allies,
            expected ? [{ seat: 1, id: "theirs", kind, space: theirs, travel: null, ...(kind === "soldier" ? WELL : {}) }] : [],
            `mine ${mine}, theirs ${theirs}`,
          );
          assert.equal(JSON.stringify(view).includes('"theirs"'), expected);
          assert.deepEqual(view.units.own.map((own) => own.id), ["mine"]);
        }
      }
    }
  });

  /** Guards the roadmap rule that an ally in vision shows its full destination, even one far outside vision, judged by the space it left. */
  it("gives a moving ally's edge, times and full destination", () => {
    const view = buildView(snapshot({ units: [moving(2, "theirs", "a2", "hub", "B_hold")] }), 0);
    assert.deepEqual(view.units.allies, [{
      seat: 2, id: "theirs", kind: "soldier", space: "a2", ...WELL,
      travel: { from: "a2", to: "hub", departedAt: NOW - 10, arrivesAt: NOW + 10, destination: "B_hold" },
    }]);
    assert.deepEqual(buildView(snapshot({ units: [moving(2, "theirs", "hub", "a2", "A_hold")] }), 0).units.allies, []);
  });

  /** Guards that extra stored fields never reach another seat: an ally entry holds only the view fields. */
  it("sends only the view fields of an ally", () => {
    const stored = { ...unit(1, "theirs", "a1"), orderSeq: 12345 } as UnitState;
    const [ally] = buildView(snapshot({ units: [stored] }), 0).units.allies;
    assert.deepEqual(Object.keys(ally ?? {}).sort(), ["fighting", "health", "heldDestination", "id", "kind", "maxHealth", "seat", "space", "travel"]);
  });

  /** Guards "vision is the only way to see a friendly unit": full intel on a space outside vision shows neither the unit nor a bearer there. */
  it("is never revealed by intel", () => {
    const view = buildView(snapshot({
      units: [unit(1, "theirs", "b1")], bearers: [bearer(1, "b1", "b2")], intel: [held(0, "b1")],
    }), 0);
    assert.deepEqual(view.units.allies, []);
    assert.deepEqual(view.units.others, []);
  });
});

describe("the view's vision list", () => {
  /** Guards the `vision` field the client draws fog from (#202): for every seat and every space its unit can stand in, it is exactly the seat's own vision, in map order. */
  it("is the viewer's vision in map order", () => {
    for (const [seat, hold] of SEAT_HOLDS.entries()) {
      for (const at of SPACES) {
        const view = buildView(snapshot({ units: [unit(seat, "mine", at)] }), seat);
        const expected = SPACES.filter((space) => within(hold, 2, space) || within(at, 1, space));
        assert.deepEqual(view.vision, expected, `seat ${String(seat)}, ${at}`);
      }
    }
  });

  /** Guards that the field leaks nothing: other seats' units, enemies, bearers and the seat's own intel leave it exactly as for an empty world. */
  it("does not change with anything but the seat's hold and own units", () => {
    const empty = buildView(snapshot(), 0).vision;
    const busy = buildView(snapshot({
      units: [unit(1, "ally", "b1", "scout"), unit(2, "other", "c1")],
      enemies: [{ id: "enemy", space: "b2", damage: 0 }],
      bearers: [bearer(0, "b1", "B_hold"), bearer(1, "b2", "b1")],
      intel: [held(0, "b1"), held(1, "C_hold")],
    }), 0).vision;
    assert.deepEqual(busy, empty);
    assert.deepEqual(empty, ["A_hold", "a1", "a2"]);
  });
});

describe("bearers under unit vision", () => {
  /** Guards the combined vision (Q6): a unit's vision shows the viewer's own travelling bearer and another seat's, the latter still without slot, state or message. */
  it("shows bearers near a unit, foreign ones by travel only", () => {
    const bearers = [bearer(0, "b1", "B_hold"), bearer(1, "b2", "b1")];
    assert.deepEqual(buildView(snapshot({ bearers }), 0).units.bearers, [], "control: unseen without the unit");
    assert.deepEqual(buildView(snapshot({ bearers }), 0).units.others, []);
    const view = buildView(snapshot({ bearers, units: [unit(0, "mine", "b2", "scout")] }), 0);
    assert.deepEqual(view.units.bearers.map((own) => own.slot), [1]);
    assert.deepEqual(view.units.others.map((other) => Object.keys(other).sort()), [["seat", "travel"]]);
    assert.equal(JSON.stringify(view.units.others).includes("secret-message"), false);
  });

  /** Guards #198's mask under the wider vision: another seat's outbound order bearer, seen only because a unit is near it, gets its next space as its destination and no order id; its owner gets the real destination. */
  it("masks a foreign order bearer's destination", () => {
    const errand: BearerState = {
      ...bearer(1, "b2", "b1"), messageId: null, orderId: "secret-order", route: ["b2", "b1", "B_hold"],
    };
    const world = snapshot({ bearers: [errand], units: [unit(0, "mine", "b2"), unit(1, "theirs", "b2")] });
    assert.deepEqual(buildView(world, 0).units.others.map((other) => other.travel.destination), ["b1"]);
    assert.equal(JSON.stringify(buildView(world, 0)).includes("secret-order"), false);
    assert.deepEqual(buildView(world, 1).units.bearers.map((own) => own.travel?.destination), ["B_hold"]);
  });

  /** Guards the end of #198's mask: another seat's order bearer heading home is given its real destination, its sender's hold, not its next space. */
  it("does not mask a foreign order bearer heading home", () => {
    const errand: BearerState = {
      ...bearer(1, "b2", "b1"), state: "returning", messageId: null, orderId: "secret-order",
      route: ["B_hold", "b1", "b2"], fromIndex: 2, toIndex: 1,
    };
    const view = buildView(snapshot({ bearers: [errand], units: [unit(0, "mine", "b2")] }), 0);
    assert.deepEqual(view.units.others.map((other) => [other.travel.to, other.travel.destination]), [["b1", "B_hold"]]);
  });

  /** Guards the bearer-count secret under the wider vision: a bearer waiting at its hold is never listed to another seat, even with a unit standing in that hold. */
  it("never shows another seat's waiting bearers", () => {
    const waiting: BearerState = {
      seat: 1, slot: 0, state: "at_hold", messageId: null, orderId: null, route: null,
      fromIndex: null, toIndex: null, departedAt: null, arrivesAt: null, pausedAt: null, waitingOutside: false, lostUntil: null,
    };
    const view = buildView(snapshot({ bearers: [waiting], units: [unit(0, "mine", "B_hold")] }), 0);
    assert.deepEqual(view.units.others, []);
    assert.deepEqual(view.units.bearers, []);
  });
});

describe("enemies", () => {
  const enemy: EnemyState = { id: "enemy-id", space: "b1", damage: 0 };
  const watcher = unit(0, "mine", "b2");
  const drain = DEFAULT_RULESET.intel_drain_seconds * 1000;
  const intelCases: { label: string; intel: SeatIntelState[]; full: boolean }[] = [
    { label: "no intel", intel: [], full: false },
    { label: "just short of full", intel: [{ ...held(0, "b1"), level: FULL_INTEL - 1, since: NOW }], full: false },
    { label: "held full", intel: [held(0, "b1")], full: true },
    {
      label: "rise just complete",
      intel: [{ ...held(0, "b1"), level: 0, since: NOW - DEFAULT_RULESET.intel_rise_seconds * 1000 }],
      full: true,
    },
    {
      label: "rise 1 ms short",
      intel: [{ ...held(0, "b1"), level: 0, since: NOW + 1 - DEFAULT_RULESET.intel_rise_seconds * 1000 }],
      full: false,
    },
    { label: "drain starting now", intel: [{ ...held(0, "b1"), since: NOW, rising: false }], full: true },
    { label: "drained 1 ms", intel: [{ ...held(0, "b1"), since: NOW - 1, rising: false }], full: false },
    { label: "drained away", intel: [{ ...held(0, "b1"), since: NOW - drain, rising: false }], full: false },
    { label: "full on another space", intel: [held(0, "b2")], full: false },
    { label: "another seat's full intel", intel: [held(1, "b1"), held(2, "b1")], full: false },
  ];

  /** Guards the two-part enemy rule: over every mix of in or out of vision and each state of intel, an enemy is listed only with both vision and the viewer's own full intel, and otherwise nothing about it is in the view. */
  it("needs both vision and full intel", () => {
    for (const { label, intel, full } of intelCases) {
      for (const seen of [true, false]) {
        const view = buildView(snapshot({ enemies: [enemy], intel, units: seen ? [watcher] : [] }), 0);
        const shown = seen && full;
        assert.deepEqual(view.units.enemies, shown ? [{ id: enemy.id, space: enemy.space }] : [], `${label}, in vision ${String(seen)}`);
        assert.equal(JSON.stringify(view).includes("enemy-id"), shown);
      }
    }
  });

  /** Guards the count secret: enemies outside vision or without full intel leave the whole view exactly as if they were not there. */
  it("leaves no trace when hidden", () => {
    const hidden: EnemyState[] = [
      { id: "e1", space: "c1", damage: 0 }, { id: "e2", space: "b2", damage: 0 }, { id: "e3", space: "C_hold", damage: 0 },
    ];
    const base = { units: [watcher], intel: [held(0, "C_hold")] };
    assert.deepEqual(buildView(snapshot({ ...base, enemies: hidden }), 0), buildView(snapshot(base), 0));
  });

  /** Guards that extra stored fields never reach a seat: an enemy entry holds only its id and space. */
  it("sends only the id and space", () => {
    const stored = { ...enemy, lifetime: 99 } as EnemyState;
    const view = buildView(snapshot({ enemies: [stored], intel: [held(0, "b1")], units: [watcher] }), 0);
    assert.deepEqual(view.units.enemies, [{ id: enemy.id, space: enemy.space }]);
  });
});

describe("fights and losses", () => {
  /** Guards the second filter on losses: a snapshot that holds another seat's loss still shows the viewer only its own, field by field. */
  it("lists only the viewer's own losses", () => {
    const losses = [
      { seat: 0, unitId: "mine", kind: "soldier" as const, space: "a2", lostAt: 5 },
      { seat: 1, unitId: "theirs", kind: "soldier" as const, space: "b2", lostAt: 6 },
    ];
    const view = buildView(snapshot({ losses }), 0);
    assert.deepEqual(view.losses, [{ unitId: "mine", kind: "soldier", space: "a2", lostAt: 5 }]);
  });

  /** Guards the upkeep warning's sources: other seats' units, supply and Wagons, and a raider on the way, change nothing in it. */
  it("works the upkeep out from the viewer's own alone", () => {
    const wagon = (seat: number, id: string): WorldSnapshot["wagons"][number] => ({
      seat, id, space: "a2", destination: "A_hold", nextSpace: "a1", departedAt: NOW - 10, arrivesAt: NOW + 10,
      pausedAt: null, waitingOutside: false, cargo: [{ good: "food" as const, amount: 3 }],
    });
    const own = {
      units: [unit(0, "mine", "a1")], supply: [{ seat: 0, good: "gold" as const, amount: 9 }],
      wagons: [wagon(0, "w0")], nextUpkeepAt: NOW + HOUR,
    };
    const crowded = {
      ...own,
      units: [...own.units, unit(1, "ally", "a1")],
      supply: [...own.supply, { seat: 1, good: "food" as const, amount: 50 }],
      wagons: [...own.wagons, wagon(1, "w1")],
      enemies: [{ id: "raider", space: "a1", damage: 0 }],
    };
    const expected = {
      nextAt: NOW + HOUR,
      cost: [{ good: "gold", amount: 1 }, { good: "food", amount: 2 }],
      short: [{ good: "food", amount: 2 }],
      arriving: [{ good: "food", amount: 3 }],
    };
    assert.deepEqual(buildView(snapshot(own), 0).upkeep, expected);
    assert.deepEqual(buildView(snapshot(crowded), 0).upkeep, expected);
  });

  /** Guards that a fight shows the raider of its own space only: a raider elsewhere in the viewer's vision stays hidden. */
  it("shows no other raider because a fight runs", () => {
    const enemies = [{ id: "fought", space: "a2", damage: 0 }, { id: "hidden", space: "a1", damage: 0 }];
    const view = buildView(snapshot({ enemies, fights: fightsAt("a2"), units: [unit(0, "mine", "a1")] }), 0);
    assert.deepEqual(view.units.enemies.map((enemy) => enemy.id), ["fought"]);
    assert.equal(JSON.stringify(view).includes("hidden"), false);
  });

  /** Guards a running fight's two-sided rule: its raider is listed with its health to a seat that can see the space, without intel, and not at all to one that cannot. */
  it("shows a fighting raider by vision alone", () => {
    const near = buildView(snapshot({ enemies: [{ id: "e1", space: "a2", damage: 0 }], fights: fightsAt("a2"), units: [unit(0, "mine", "a1")] }), 0);
    assert.deepEqual(near.units.enemies, [{ id: "e1", space: "a2", health: 1, maxHealth: 1, fighting: true }]);
    const far = buildView(snapshot({ enemies: [{ id: "e1", space: "b1", damage: 0 }], fights: fightsAt("b1") }), 0);
    assert.deepEqual(far.units.enemies, []);
    assert.deepEqual(far, buildView(snapshot({ fights: fightsAt("b1") }), 0));
  });
});

describe("intel in the view", () => {
  /** Guards the intel entry shape: the level at the server time and when it will next reach its end, which a level still rising has (even one still at 0, which is listed) and a level held full does not, with drained levels left out. */
  it("lists the seat's own levels at the server time", () => {
    const view = buildView(snapshot({ intel: [
      { seat: 0, space: "hub", level: 0, since: NOW - 900_000, rising: true },
      { seat: 0, space: "b2", level: 0, since: NOW, rising: true },
      held(0, "a1"),
      { seat: 0, space: "c1", level: FULL_INTEL, since: NOW - 1_800_000, rising: false },
      { seat: 0, space: "b1", level: 100, since: NOW - 720, rising: false },
    ] }), 0);
    assert.deepEqual(view.intel, [
      { space: "hub", level: 250_000, rising: true, changesAt: NOW + 2_700_000 },
      { space: "b2", level: 0, rising: true, changesAt: NOW + 3_600_000 },
      { space: "a1", level: FULL_INTEL, rising: true, changesAt: null },
      { space: "c1", level: 750_000, rising: false, changesAt: NOW + 5_400_000 - 7 },
    ]);
  });

  /** Guards the intel secret: another seat's intel is nowhere in a view and changes nothing in it. */
  it("never includes another seat's intel", () => {
    const theirs = [held(1, "hub"), held(2, "c1")];
    for (const space of SPACES) {
      const world = snapshot({ intel: [...theirs, held(1, space)] });
      assert.deepEqual(buildView(world, 0), buildView(snapshot(), 0), space);
    }
    assert.equal(buildView(snapshot({ intel: theirs }), 1).intel.length, 1, "control: the owner sees it");
  });
});

describe("what the app is told to draw fights and damage (#421)", () => {
  /** Guards the damaged list: every damaged space, in the map's order, the same for every seat and in vision or not, and ids only. */
  it("lists every damaged space to every seat", () => {
    const damaged = new Set<SpaceId>([...SPACES].reverse().filter((_, index) => index % 2 === 0));
    const expected = SPACES.filter((space) => damaged.has(space));
    const world = snapshot({ damaged });
    for (const seat of [0, 1, 2]) {
      const view = buildView(world, seat);
      assert.deepEqual(view.map.damaged, expected, `seat ${String(seat)}`);
      assert.ok(expected.some((space) => !view.vision.includes(space)), "control: some are outside vision");
      // The list is the only thing the damage changes, road conditions aside.
      assert.deepEqual({ ...view, map: { ...view.map, damaged: [] } }, buildView(snapshot(), seat));
    }
  });

  /** Guards the full health beside each health sent: the game's rule, on own and other seats' Soldiers and a fighting raider, and on nothing else. */
  it("sends the full health beside each health", () => {
    const world = snapshot(
      {
        units: [unit(0, "mine", "a1"), unit(1, "ally", "a1"), unit(0, "sct", "a1", "scout")],
        enemies: [{ id: "raider", space: "a1", damage: 1 }],
        fights: fightsAt("a1"),
      },
      { soldier_health: 7, raider_health: 4 },
    );
    const view = buildView(world, 0);
    assert.deepEqual(view.units.own.map((entry) => [entry.id, entry.health, entry.maxHealth]), [["mine", 7, 7], ["sct", undefined, undefined]]);
    assert.deepEqual(view.units.allies.map((entry) => [entry.id, entry.health, entry.maxHealth]), [["ally", 7, 7]]);
    assert.deepEqual(view.units.enemies, [{ id: "raider", space: "a1", health: 3, maxHealth: 4, fighting: true }]);
  });
});
