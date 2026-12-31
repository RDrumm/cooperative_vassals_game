/** What the Builder tests share: a game on the fixture map with Builders, and the calls that damage and queue. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addRepair } from "../src/world/builders.ts";
import { FakeWallClock } from "../src/world/clock.ts";
import { createGame, scheduleEvent } from "../src/world/game.ts";
import type { CreateGameOptions } from "../src/world/game.ts";
import { worldHandlers } from "../src/world/handlers.ts";
import { qaSetIntel, qaSpawnUnit } from "../src/world/qa.ts";
import { syncRepairs } from "../src/world/repairs.ts";
import type { Ruleset } from "../src/world/ruleset.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";
import { runCommand, settle } from "../src/world/settle.ts";
import type { WorldDeps } from "../src/world/settle.ts";
import { spawnUnit } from "../src/world/units.ts";
import { loadView } from "../src/world/view.ts";
import type { BuildView, OwnBuilderView, SeatView } from "../src/world/view.ts";
import { MIGRATIONS_DIR, runMigrations } from "../src/migrate.ts";
import { FIXTURE_MAP, withTowns } from "./fixtures/map.ts";
import { FLAT_GROUND, createTestDatabase } from "./helpers.ts";
import type { TestDatabase } from "./helpers.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** A Builder's hop with `FLAT_GROUND`, as these tests set it. */
export const HOP = 5 * MIN;
export const REPAIR = 4 * HOUR;

/** One town, so one Builder, for each of the three seats. */
export const ONE_EACH = withTowns(FIXTURE_MAP, [["a1"], ["b1"], ["c1"]]);
/** Two Builders for seat 0, one for the others. */
export const TWO_FIRST = withTowns(FIXTURE_MAP, [["a1", "a2"], ["b1"], ["c1"]]);

export class BuilderWorld {
  db!: TestDatabase;
  wall!: FakeWallClock;
  world!: WorldDeps;
  private readonly rules: Partial<Ruleset>;

  /** `rules` apply to every game of this one; a test's own ruleset goes over them. */
  constructor(rules: Partial<Ruleset> = {}) {
    this.rules = rules;
  }

  async open(): Promise<void> {
    this.db = await createTestDatabase();
    await runMigrations(this.db.pool, MIGRATIONS_DIR);
    this.wall = new FakeWallClock();
    this.world = { pool: this.db.pool, wall: this.wall, handlers: worldHandlers };
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  game(ruleset: Partial<Ruleset> = {}, options: Partial<CreateGameOptions> = {}): Promise<string> {
    return createGame(this.db.pool, this.wall, {
      map: ONE_EACH, seed: 1, sandbox: true, randomRaiders: false, rulesKey: Buffer.alloc(32, 7), ...options,
      // No raids unless a test asks, and nobody hits, so a fight runs until a test ends it.
      ruleset: {
        ...FLAT_GROUND, builder_seconds_per_hop: 300, raid_interval_hours: 96, soldier_hit_percent: 0,
        raider_hit_percent: 0, ...this.rules, ...ruleset,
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

  async builder(id: string, seat = 0, slot = 0): Promise<OwnBuilderView> {
    const found = (await this.view(id, seat)).units.builders.find((one) => one.slot === slot);
    assert.ok(found);
    return found;
  }

  async jobs(id: string, seat = 0): Promise<BuildView[]> {
    return (await this.view(id, seat)).builds;
  }

  /** The queued spaces in order. */
  async queue(id: string, seat = 0): Promise<string[]> {
    return (await this.jobs(id, seat)).map((job) => job.space);
  }

  async add(id: string, space: string, seat = 0): Promise<string> {
    const added = await addRepair(this.world, {
      gameId: id, seat, accountId: NO_PLAYER, space, idempotencyKey: randomUUID(),
    });
    return added.jobId;
  }

  /** Damages spaces now, as a raid does: the damage and what follows for the Builders, in one transaction. */
  async damage(id: string, ...spaces: string[]): Promise<void> {
    await runCommand<null>(this.world, id, async ({ client, game, map, now }) => {
      for (const space of spaces) {
        await client.query("INSERT INTO space_damage (game_id, space, kind, damaged_at) VALUES ($1, $2, 'road', $3)", [
          id,
          space,
          now,
        ]);
      }
      const schedule = (kind: string, dueAt: number, payload: Record<string, string | number>): Promise<void> =>
        scheduleEvent(client, id, kind, dueAt, payload);
      await syncRepairs(client, { gameId: id, config: game.config, map, now, schedule });
      return { value: null, changed: true };
    });
  }

  async damaged(id: string): Promise<string[]> {
    const rows = await this.db.pool.query<{ space: string }>(
      "SELECT space FROM space_damage WHERE game_id = $1 ORDER BY space",
      [id],
    );
    return rows.rows.map((row) => row.space);
  }

  soldier(id: string, space: string, seat = 2): Promise<string> {
    return spawnUnit(this.world, { gameId: id, seat, kind: "soldier", space });
  }

  async raider(id: string, space: string): Promise<string> {
    return (await qaSpawnUnit(this.world, id, { kind: "enemy", space })).unitId;
  }

  /** A raider and a Soldier of seat 2 with full intel: the fight has started when this returns. */
  async fight(id: string, space: string): Promise<{ soldierId: string; raiderId: string }> {
    const soldierId = await this.soldier(id, space);
    const raiderId = await this.raider(id, space);
    await qaSetIntel(this.world, id, 2, space, 100);
    return { soldierId, raiderId };
  }
}
