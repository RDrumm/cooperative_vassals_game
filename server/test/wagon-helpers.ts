/** What the tests of an own Wagon's visibility share: a game on the fixture map with towns, and Wagons and units. */
import assert from "node:assert/strict";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame } from "../src/world/game.ts";
import type { StoredMap } from "../src/world/game-map.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSendWagon, qaSpawnUnit } from "../src/world/qa.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import type { UnitKind } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { SeatView } from "../src/world/view.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
/** A Wagon's hop as these tests set it. */
export const HOP = 10 * MIN;

const TOWNS = withTowns(FIXTURE_MAP, [["a2", "b2"], ["b1"]]);

export class WagonWorld {
  db!: TestDatabase;
  wall!: FakeWallClock;
  world!: WorldDeps;

  async open(): Promise<void> {
    this.db = await createTestDatabase();
    await runMigrations(this.db.pool, MIGRATIONS_DIR);
    this.wall = new FakeWallClock();
    this.world = { pool: this.db.pool, wall: this.wall, handlers: worldHandlers };
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  /** `map` is where the seats' towns are: a town's space is always in its owner's vision (#587). */
  game(ruleset: Partial<Ruleset> = {}, map: StoredMap = TOWNS): Promise<string> {
    return createGame(this.db.pool, this.wall, {
      map, seed: 1, sandbox: true, randomRaiders: false, upkeep: true, rulesKey: Buffer.alloc(32, 7),
      // No raids unless a test asks, and nobody hits, so a fight runs until a test ends it.
      ruleset: {
        ...FLAT_GROUND, wagon_seconds_per_hop: 600, raid_interval_hours: 96, soldier_hit_percent: 0,
        raider_hit_percent: 0, ...ruleset,
      },
    });
  }

  async pass(id: string, ms: number): Promise<void> {
    this.wall.advance(ms);
    await settle(this.world, id);
  }

  async view(id: string, seat = 0): Promise<SeatView> {
    const seen = await loadView(this.world, id, seat, NO_PLAYER);
    assert.ok(seen !== null);
    return seen;
  }

  /** Sends seat `seat`'s Wagon with 7 food and answers its id. */
  async send(id: string, from: string, to: string, seat = 0): Promise<string> {
    const cargo = [{ good: "food" as const, amount: 7 }];
    return (await qaSendWagon(this.world, id, { seat, from, to, cargo })).wagonId;
  }

  unit(id: string, kind: UnitKind, space: string, seat: number): Promise<string> {
    return spawnUnit(this.world, { gameId: id, seat, kind, space });
  }

  async raider(id: string, space: string): Promise<string> {
    return (await qaSpawnUnit(this.world, id, { kind: "enemy", space })).unitId;
  }
}
