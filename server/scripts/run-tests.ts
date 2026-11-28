/**
 * `npm test` wrapper: runs `node --test` (spec output, as before) and fails when a test file runs
 * zero tests. Node counts a file that registers no tests as one passing "test" named after the file,
 * so `node --test` alone exits 0 for it. A JUnit report is written to a temp file alongside the spec
 * output, and the wrapper looks for files whose only entry is that file-level one.
 * With `--coverage` it also prints Node's coverage report and fails when the total is below the floor
 * (`COVERAGE_FLOOR`; CI runs this as `npm run test:coverage`). Only files a test loads are counted.
 * Usage: node scripts/run-tests.ts [--coverage] [glob-or-file ...]  (default: test/**\/*.test.ts)
 */
import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Minimum total coverage in percent (issue #195; set from the Milestone 1 test audit, #101). */
const COVERAGE_FLOOR = { lines: 95, branches: 90, functions: 95 };

const args = process.argv.slice(2);
const coverage = args.includes("--coverage");
const given = args.filter((a) => a !== "--coverage");
const patterns = given.length > 0 ? given : ["test/**/*.test.ts"];
const files = patterns.flatMap((p) => globSync(p)).map((f) => resolve(f));
if (files.length === 0) {
  console.error(`FAIL: no test files match ${patterns.join(" ")}.`);
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "cv-junit-"));
const report = join(dir, "report.xml");
let result;
try {
  result = spawnSync(
    process.execPath,
    [
      "--test",
      ...(coverage
        ? [
            "--experimental-test-coverage",
            `--test-coverage-lines=${String(COVERAGE_FLOOR.lines)}`,
            `--test-coverage-branches=${String(COVERAGE_FLOOR.branches)}`,
            `--test-coverage-functions=${String(COVERAGE_FLOOR.functions)}`,
          ]
        : []),
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      "--test-reporter=junit",
      `--test-reporter-destination=${report}`,
      ...files,
    ],
    { stdio: "inherit" },
  );
  const xml = readFileSync(report, "utf8");
  // Every <testcase ... file="..."> entry; a file with no tests has just one named after itself.
  const testedFiles = new Set<string>();
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<testcase\s+name="([^"]*)"[^>]*\sfile="([^"]*)"/g)) {
    const name = (m[1] ?? "").replace(/&amp;/g, "&");
    const file = resolve((m[2] ?? "").replace(/&amp;/g, "&"));
    seen.add(file);
    if (resolve(name) !== file) testedFiles.add(file);
  }
  const empty = files.filter((f) => !testedFiles.has(f));
  if (empty.length > 0) {
    console.error("FAIL: these test files ran zero tests:");
    for (const f of empty) console.error(`  ${f}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (result.status !== 0) process.exitCode = result.status ?? 1;
