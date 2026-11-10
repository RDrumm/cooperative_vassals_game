/** Covers which address the server binds to: the configured host, local-only by default, and the network warning. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { parseConfig } from "../src/config.ts";
import { startListening } from "../src/listen.ts";

const ENV = { DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" };

/** Finds a port nothing is using right now, so a test can check that exactly that port gets bound. */
async function freePort(): Promise<number> {
  const probe = Fastify();
  await probe.listen({ port: 0, host: "127.0.0.1" });
  const { port } = probe.server.address() as AddressInfo;
  await probe.close();
  return port;
}

/** Starts a bare Fastify app with the given env, returns the bound address and the warnings logged. */
async function bind(env: Record<string, string>): Promise<{ address: AddressInfo; warnings: string[]; port: number }> {
  const port = await freePort();
  const config = { ...parseConfig({ ...ENV, ...env }), port };
  const app = Fastify();
  const warnings: string[] = [];
  const log = { warn: (_fields: object, message: string): void => void warnings.push(message) };
  try {
    await startListening({ listen: (options) => app.listen(options), log }, config);
    return { address: app.server.address() as AddressInfo, warnings, port };
  } finally {
    await app.close();
  }
}

describe("startListening", () => {
  /** Guards the security default and the port: with no LISTEN_HOST the server binds to loopback only and does not warn. */
  it("binds to 127.0.0.1 on the configured port by default", async () => {
    const { address, warnings, port } = await bind({});
    assert.equal(address.address, "127.0.0.1");
    assert.equal(address.port, port);
    assert.deepEqual(warnings, []);
  });

  /** Guards that a configured LAN address and port are the one actually bound, and the network warning is logged. */
  it("binds to the configured LISTEN_HOST and port, and warns", async () => {
    const { address, warnings, port } = await bind({ LISTEN_HOST: "0.0.0.0" });
    assert.equal(address.address, "0.0.0.0");
    assert.equal(address.port, port);
    assert.equal(warnings.length, 1);
  });
});
