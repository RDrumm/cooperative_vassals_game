/** Covers dependency pins in the server's manifests: the `@types/node` major matches the pinned Node. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("@types/node pin", () => {
  /** Guards that the type-check sees the Node major we run (#210): the declared and every locked @types/node major equals the major in .node-version, so an API from a newer Node major cannot type-check. */
  it("matches the major version in .node-version", () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
    const pinned = read("../../.node-version").trim().split(".")[0];
    const manifest = JSON.parse(read("../package.json")) as { devDependencies: Record<string, string> };
    assert.equal(/^[\^~]?(\d+)\./.exec(manifest.devDependencies["@types/node"] ?? "")?.[1], pinned, "package.json");
    const lock = JSON.parse(read("../package-lock.json")) as { packages: Record<string, { version: string }> };
    const locked = Object.entries(lock.packages).filter(([path]) => path.endsWith("node_modules/@types/node"));
    assert.ok(locked.length > 0, "no @types/node in package-lock.json");
    for (const [path, entry] of locked) assert.equal(entry.version.split(".")[0], pinned, path);
  });
});
