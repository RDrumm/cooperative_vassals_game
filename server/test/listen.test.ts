/** Covers which address the server binds to: the configured host, local-only by default, and the network warning. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { parseConfig } from "../src/config.ts";
import { startListening } from "../src/listen.ts";

const ENV = { DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" };

/** Starts a bare Fastify app with the given env, returns the bound address and the warnings logged. */
async function bind(env: Record<string, string>): Promise<{ address: AddressInfo; warnings: string[] }> {
  const config = { ...parseConfig({ ...ENV, ...env }), port: 0 };
  const app = Fastify();
  const warnings: string[] = [];
  const log = { warn: (_fields: object, message: string): void => void warnings.push(message) };
  try {
    await startListening({ listen: (options) => app.listen(options), log }, config);
    return { address: app.server.address() as AddressInfo, warnings };
  } finally {
    await app.close();
  }
}

describe("startListening", () => {
  /** Guards the security default: with no LISTEN_HOST the server binds to loopback only and does not warn. */
  it("binds to 127.0.0.1 by default", async () => {
    const { address, warnings } = await bind({});
    assert.equal(address.address, "127.0.0.1");
    assert.deepEqual(warnings, []);
  });

  /** Guards that a configured LAN address is the one actually bound, and the network warning is logged. */
  it("binds to the configured LISTEN_HOST and warns", async () => {
    const { address, warnings } = await bind({ LISTEN_HOST: "0.0.0.0" });
    assert.equal(address.address, "0.0.0.0");
    assert.equal(warnings.length, 1);
  });
});
