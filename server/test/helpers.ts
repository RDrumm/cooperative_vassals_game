/** Test helpers: a real Postgres in an isolated schema per test, plus a capturing log stream. */
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import pg from "pg";
import type { Config } from "../src/config.ts";
import type { Json } from "../src/world/game.ts";
import type { EventHandlers } from "../src/world/settle.ts";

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
    ...overrides,
  };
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
