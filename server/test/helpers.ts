/** Test helpers: a real Postgres in an isolated schema per test, a capturing log stream and a seat's message read. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import pg from "pg";
import type { Config } from "../src/config.ts";
import { queryVisibleMessages } from "../src/world/bearers.ts";
import type { MessageView } from "../src/world/bearers.ts";
import type { WorldMap } from "../src/world/game-map.ts";
import type { TownName } from "../src/world/town-name-store.ts";
import type { Json } from "../src/world/game.ts";
import type { EventHandlers, WorldDeps } from "../src/world/settle.ts";
import { loadView } from "../src/world/view.ts";
import { NO_PLAYER } from "../src/world/seat-access.ts";

/**
 * Ground where every hop takes its base time (600 s for a bearer), for tests of rules that are not about terrain or
 * roads. Units keep their hop on an open road (300 s).
 */
export const FLAT_GROUND = { rough_terrain_time_percent: 100, road_time_percent: 100, unit_seconds_per_hop: 300 } as const;

/** No penalty for attacking and no bonus, so the hit chances are the dice whoever attacks and wherever (#572). */
export const NO_FIGHT_MODIFIERS = {
  attack_rough_penalty_percent: 0,
  attack_town_penalty_percent: 0,
  attack_hold_penalty_percent: 0,
  shared_fight_bonus_percent: 0,
} as const;

/** A fresh invite code key per test run; no key is ever committed. */
export const TEST_INVITE_KEY = randomBytes(32);

export function testDatabaseUrl(): string {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined || url === "") {
    throw new Error("TEST_DATABASE_URL must point at a Postgres the tests may create schemas in");
  }
  return url;
}

export interface TestDatabase {
  pool: pg.Pool;
  schema: string;
  close: () => Promise<void>;
}

/** Creates a fresh schema and a pool whose search_path is that schema, so tests never share tables. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({
    connectionString: testDatabaseUrl(),
    options: `-c search_path=${schema}`,
    max: 4,
  });
  return {
    pool,
    schema,
    close: async (): Promise<void> => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

/**
 * `view` with its town names blanked, for a test that searches a whole view for words: the names are drawn at random,
 * and one can hold such a word ("Campionby").
 */
export function withoutTownNames<T extends { map: { places: { towns: { name: string }[] } } }>(view: T): T {
  const towns = view.map.places.towns.map((town) => ({ ...town, name: "" }));
  return { ...view, map: { ...view.map, places: { ...view.map.places, towns } } };
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    host: "127.0.0.1",
    listensOnNetwork: false,
    databaseUrl: testDatabaseUrl(),
    buildVersion: "test-1",
    clientIpHeader: null,
    qaEnabled: false,
    qaToken: null,
    qaRateLimit: 60,
    rateLimitEnabled: false,
    rateLimitMax: 120,
    registrationRateLimitPerHour: 10,
    accountsCap: 1000,
    accountReadRateLimit: 120,
    accountWriteRateLimit: 60,
    fcmServiceAccountFile: null,
    inviteCodeKey: TEST_INVITE_KEY,
    claimFailureLimitPerHour: 10,
    ...overrides,
  };
}

/** A name for every town on `map`, for a snapshot built by hand: `buildView` wants one for each. */
export function townNamesOf(map: WorldMap): TownName[] {
  return map.places.towns.map(({ space }) => ({ space, name: `Town ${space}` }));
}

/** A writable that keeps everything written to it, for asserting on log output. */
export class LogCapture extends Writable {
  text = "";

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.text += chunk.toString("utf8");
    callback();
  }

  lines(): Record<string, unknown>[] {
    return this.text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

/** Gives a handler table its contextual type so each handler needs no return-type annotation. */
export function defineHandlers(table: EventHandlers): EventHandlers {
  return table;
}

/** A payload as plain text for assertions: strings as they are, anything else as JSON. */
export function payloadText(payload: Json): string {
  return typeof payload === "string" ? payload : JSON.stringify(payload);
}

/**
 * The messages one seat can read, on the path the game uses: `loadView` settles the game and the view carries them.
 * `queryVisibleMessages`, the one query of message bodies, must return the same list: `buildView` filters again, so the
 * view alone would hide a broken delivery filter in the query.
 */
export async function visibleMessages(deps: WorldDeps, gameId: string, seat: number): Promise<MessageView[]> {
  const view = await loadView(deps, gameId, seat, NO_PLAYER);
  assert.ok(view !== null, "the game exists");
  assert.deepEqual(await queryVisibleMessages(deps.pool, gameId, seat), view.messages);
  return view.messages;
}
