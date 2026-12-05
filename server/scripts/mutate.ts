/**
 * The mutation list runner (issue #194; step 3 of the milestone close-out in docs/roadmap.md). Run it as
 * `bash tools/mutation/run.sh [--since <ref>] [--only <id,...>] [--list]`.
 *
 * For each mutant in `tools/mutation/mutants.json` it replaces one piece of text in one file, runs the mutant's test
 * files, records CAUGHT (a test failed or timed out) or SURVIVED (all passed), and puts the file back.
 *
 * A mutant has `id`, `area`, `file`, `find` (literal text that must occur exactly once in the file), `replace`,
 * `tests` (run in order until one fails) and optionally `equivalent` (why no test can catch it). Paths are relative
 * to the repo root. A test file is `server/test/*.test.ts` (node --test, needs TEST_DATABASE_URL),
 * `tests/*.gd` (tools/test/run.sh) or a `*.sh` script.
 *
 * `--since <ref>` keeps the mutants whose file differs between <ref> and HEAD (committed changes only). `--only` keeps
 * the named ids. `--list` prints the selection and runs nothing.
 *
 * Before mutating, every selected test file must pass on the unchanged code, and all of them are run again at the end,
 * so a broken environment cannot pass for a list of caught mutants.
 *
 * Restoring: the original bytes are written to `.mutation-restore.json` (git-ignored) before a file is changed.
 * The file is restored after its tests, on Ctrl+C / SIGTERM / SIGHUP, and on any error. If the runner is killed
 * outright, the next run restores the file from that journal before doing anything else. A file that holds neither
 * the original nor the mutated text (someone edited it) is left alone, and the run fails.
 *
 * Exit codes: 0 the run completed (survivors are listed, they do not fail it); 1 a stale mutant, a test failing on
 * unchanged code, or a file that could not be restored; 2 wrong usage or a bad list; 130 interrupted.
 *
 * Environment (the self-test tools/mutation/mutation_test.sh uses the first two):
 * MUTATION_ROOT (repo root), MUTATION_LIST (list file), MUTATION_BASH (bash used for test scripts),
 * MUTATION_TIMEOUT_SECONDS (per test file, default 600). Test processes see MUTATION_RUNNER_PID.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Mutant {
  id: string;
  area: string;
  file: string;
  find: string;
  replace: string;
  tests: string[];
  equivalent?: string;
}

interface Applied {
  path: string;
  original: Buffer;
  mutated: Buffer;
}

type TestResult = "pass" | "fail" | "timeout";

/** A problem with the arguments or the list: exit code 2. */
class UsageError extends Error {}

const root = resolve(process.env["MUTATION_ROOT"] ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const listPath = resolve(process.env["MUTATION_LIST"] ?? join(root, "tools", "mutation", "mutants.json"));
const journalPath = join(root, ".mutation-restore.json");
const bash = process.env["MUTATION_BASH"] ?? "bash";
const timeoutSeconds = Number(process.env["MUTATION_TIMEOUT_SECONDS"] ?? "600");

let applied: Applied | null = null;
let running: ChildProcess | null = null;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function parseArgs(argv: string[]): { since: string | null; only: string[] | null; list: boolean } {
  const options: { since: string | null; only: string[] | null; list: boolean } = {
    since: null,
    only: null,
    list: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") {
      options.list = true;
      continue;
    }
    if (arg !== "--since" && arg !== "--only") throw new UsageError(`Unknown argument: ${arg ?? ""}`);
    const value = argv[i + 1];
    if (value === undefined || value === "" || value.startsWith("-")) throw new UsageError(`${arg} needs a value.`);
    i += 1;
    if (arg === "--since") options.since = value;
    else options.only = value.split(",").filter((id) => id !== "");
  }
  return options;
}

function insideRoot(path: string): boolean {
  const rel = relative(root, resolve(root, path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function testCommand(test: string): { command: string; args: string[]; cwd: string } | null {
  if (/^server\/test\/.+\.test\.ts$/.test(test)) {
    return { command: process.execPath, args: ["--test", test.slice("server/".length)], cwd: join(root, "server") };
  }
  if (/^tests\/.+\.gd$/.test(test)) return { command: bash, args: ["tools/test/run.sh", test], cwd: root };
  if (test.endsWith(".sh")) return { command: bash, args: [test], cwd: root };
  return null;
}

function loadList(): Mutant[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(listPath, "utf8"));
  } catch (error) {
    throw new UsageError(`Cannot read the mutant list ${listPath}: ${String(error)}`);
  }
  if (!Array.isArray(data)) throw new UsageError(`${listPath} must hold a JSON array.`);
  const known = ["id", "area", "file", "find", "replace", "tests", "equivalent"];
  const ids = new Set<string>();
  return data.map((entry: unknown, index) => {
    const m = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const name = typeof m["id"] === "string" ? m["id"] : `#${String(index + 1)}`;
    const bad = (why: string): UsageError => new UsageError(`Mutant ${name}: ${why}`);
    for (const key of Object.keys(m)) if (!known.includes(key)) throw bad(`unknown field "${key}".`);
    for (const key of ["id", "area", "file", "find"]) {
      if (typeof m[key] !== "string" || m[key] === "") throw bad(`"${key}" must be a non-empty string.`);
    }
    if (typeof m["replace"] !== "string") throw bad(`"replace" must be a string.`);
    if (m["replace"] === m["find"]) throw bad(`"replace" equals "find".`);
    if (m["equivalent"] !== undefined && (typeof m["equivalent"] !== "string" || m["equivalent"] === "")) {
      throw bad(`"equivalent" must be a non-empty reason.`);
    }
    const tests = m["tests"];
    if (!Array.isArray(tests) || tests.length === 0) throw bad(`"tests" must be a non-empty array.`);
    for (const test of tests as unknown[]) {
      if (typeof test !== "string" || !insideRoot(test) || testCommand(test) === null) {
        throw bad(`unsupported test file ${String(test)}.`);
      }
    }
    const mutant = m as unknown as Mutant;
    if (!insideRoot(mutant.file)) throw bad(`"file" must be inside the repo.`);
    if (ids.has(mutant.id)) throw bad("duplicate id.");
    ids.add(mutant.id);
    return mutant;
  });
}

function changedSince(ref: string): Set<string> {
  try {
    const out = execFileSync("git", ["-C", root, "diff", "--name-only", "--no-renames", "-z", ref, "HEAD", "--"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return new Set(out.split("\0").filter((name) => name !== ""));
  } catch (error) {
    throw new UsageError(`git diff against "${ref}" failed: ${String(error)}`);
  }
}

function select(all: Mutant[], since: string | null, only: string[] | null): Mutant[] {
  let chosen = all;
  if (only !== null) {
    const unknown = only.filter((id) => !all.some((m) => m.id === id));
    if (unknown.length > 0 || only.length === 0) throw new UsageError(`Unknown mutant id: ${unknown.join(", ")}`);
    chosen = chosen.filter((m) => only.includes(m.id));
  }
  if (since !== null) {
    const changed = changedSince(since);
    chosen = chosen.filter((m) => changed.has(m.file));
  }
  return chosen;
}

/** The file's bytes with the mutant applied, or why the mutant is stale. */
function mutate(mutant: Mutant): { original: Buffer; mutated: Buffer } | { stale: string } {
  const missing = mutant.tests.find((test) => !existsSync(join(root, test)));
  if (missing !== undefined) return { stale: `test file ${missing} does not exist` };
  const path = join(root, mutant.file);
  if (!existsSync(path)) return { stale: `file ${mutant.file} does not exist` };
  const original = readFileSync(path);
  const text = original.toString("utf8");
  // The list is written with LF; a file checked out with CRLF still matches.
  const eol = (s: string): string => (text.includes("\r\n") ? s.replaceAll("\n", "\r\n") : s);
  const parts = text.split(eol(mutant.find));
  if (parts.length !== 2) {
    return { stale: `pattern found ${String(parts.length - 1)} times in ${mutant.file}, expected exactly once` };
  }
  return { original, mutated: Buffer.from(parts.join(eol(mutant.replace)), "utf8") };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Puts the original bytes back and drops the journal. False when the file holds something else. */
function putBack(change: Applied): boolean {
  try {
    const current = existsSync(change.path) ? readFileSync(change.path) : null;
    if (current === null || (!current.equals(change.mutated) && !current.equals(change.original))) {
      process.stderr.write(
        `RESTORE FAILED: ${change.path} was changed by something else, so it was left alone.\n` +
          `The original bytes are in ${journalPath} (base64, "original"). Restore the file, then delete the journal.\n`,
      );
      return false;
    }
    writeFileSync(change.path, change.original);
    rmSync(journalPath, { force: true });
    return true;
  } catch (error) {
    process.stderr.write(`RESTORE FAILED: ${change.path}: ${String(error)}\nThe journal is ${journalPath}.\n`);
    return false;
  }
}

function restore(): boolean {
  if (applied === null) return true;
  const change = applied;
  applied = null;
  return putBack(change);
}

/** Restores a file an earlier, killed run left mutated. */
function recover(): boolean {
  if (!existsSync(journalPath)) return true;
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    pid: number;
    file: string;
    original: string;
    mutated: string;
  };
  if (isAlive(journal.pid)) {
    process.stderr.write(`Another mutation run (process ${String(journal.pid)}) is active in ${root}; stop it first.\n`);
    return false;
  }
  const ok = putBack({
    path: join(root, journal.file),
    original: Buffer.from(journal.original, "base64"),
    mutated: Buffer.from(journal.mutated, "base64"),
  });
  if (ok) say(`Restored ${journal.file}, left mutated by an earlier run.`);
  return ok;
}

function apply(mutant: Mutant, original: Buffer, mutated: Buffer): void {
  const journal = {
    pid: process.pid,
    file: mutant.file,
    original: original.toString("base64"),
    mutated: mutated.toString("base64"),
  };
  // "wx": fails if another run created the journal in the meantime.
  writeFileSync(journalPath, JSON.stringify(journal), { flag: "wx" });
  applied = { path: join(root, mutant.file), original, mutated };
  writeFileSync(applied.path, mutated);
}

function killRunning(): void {
  const pid = running?.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The process group has already exited.
    }
  }
}

function runTest(test: string, log: string): Promise<TestResult> {
  const spec = testCommand(test);
  if (spec === null) throw new UsageError(`unsupported test file ${test}.`);
  // Not "a": on Windows, Git Bash programs cannot write to an append-only handle, and every test would fail.
  const out = openSync(log, "w");
  const env: NodeJS.ProcessEnv = { ...process.env, MUTATION_RUNNER_PID: String(process.pid) };
  delete env["GUT_JUNIT_XML"];
  return new Promise<TestResult>((done, failed) => {
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env,
      stdio: ["ignore", out, out],
      // Its own process group off Windows, so a timeout or interrupt can kill everything it started.
      detached: process.platform !== "win32",
    });
    running = child;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killRunning();
    }, timeoutSeconds * 1000);
    const finish = (): void => {
      clearTimeout(timer);
      running = null;
      closeSync(out);
    };
    // A command that cannot start is an error of this run, never a "caught" mutant.
    child.once("error", (error) => {
      finish();
      failed(error);
    });
    child.once("exit", (code) => {
      finish();
      done(timedOut ? "timeout" : code === 0 ? "pass" : "fail");
    });
  });
}

function logFile(logs: string, prefix: string, test: string): string {
  return join(logs, `${prefix}-${test.replaceAll("/", "_")}.log`);
}

async function baseline(tests: string[], logs: string, label: string): Promise<boolean> {
  say(`${label}: running ${String(tests.length)} test file(s) on the unchanged code...`);
  let ok = true;
  for (const test of tests) {
    const log = logFile(logs, label.toLowerCase().replaceAll(" ", "-"), test);
    const result = await runTest(test, log);
    if (result !== "pass") {
      say(`  FAIL ${test} (${result}) on unchanged code; log: ${log}`);
      ok = false;
    }
  }
  return ok;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new UsageError("MUTATION_TIMEOUT_SECONDS must be a positive number.");
  }
  if (!recover()) return 1;
  const all = loadList();
  const chosen = select(all, options.since, options.only);
  say(`Selected ${String(chosen.length)} of ${String(all.length)} mutants.`);

  const stale: string[] = [];
  const ready: Mutant[] = [];
  for (const mutant of chosen) {
    const result = mutate(mutant);
    if ("stale" in result) {
      stale.push(mutant.id);
      say(`STALE     ${mutant.id}: ${result.stale}`);
      continue;
    }
    ready.push(mutant);
    if (options.list) say(`ok        ${mutant.id} [${mutant.area}] ${mutant.file}`);
  }
  if (options.list || ready.length === 0) return stale.length > 0 ? 1 : 0;

  const tests = [...new Set(ready.flatMap((m) => m.tests))];
  if (tests.some((t) => t.startsWith("server/")) && (process.env["TEST_DATABASE_URL"] ?? "") === "") {
    throw new UsageError("Server mutants are selected: set TEST_DATABASE_URL to a throwaway Postgres.");
  }
  const logs = mkdtempSync(join(tmpdir(), "cv-mutation-"));
  say(`Logs: ${logs}`);
  if (!(await baseline(tests, logs, "Baseline"))) {
    say("FAIL: tests must pass before mutating; nothing was changed.");
    return 1;
  }

  const caught: string[] = [];
  const survived: Mutant[] = [];
  for (const [index, mutant] of ready.entries()) {
    const change = mutate(mutant);
    if ("stale" in change) {
      stale.push(mutant.id);
      say(`STALE     ${mutant.id}: ${change.stale}`);
      continue;
    }
    const started = Date.now();
    let killer = "";
    try {
      apply(mutant, change.original, change.mutated);
      for (const test of mutant.tests) {
        const result = await runTest(test, logFile(logs, mutant.id, test));
        if (result !== "pass") {
          killer = result === "timeout" ? `${test}, timeout` : test;
          break;
        }
      }
    } finally {
      if (!restore()) process.exit(1);
    }
    const took = `${String(Math.round((Date.now() - started) / 1000))} s`;
    const where = `[${String(index + 1)}/${String(ready.length)}] ${mutant.id} [${mutant.area}] ${mutant.file}`;
    if (killer === "") {
      survived.push(mutant);
      say(`SURVIVED  ${where} (${took})`);
    } else {
      caught.push(mutant.id);
      say(`CAUGHT    ${where} by ${killer} (${took})`);
    }
  }

  const trusted = await baseline(tests, logs, "Final check");
  const gaps = survived.filter((m) => m.equivalent === undefined);
  const equivalent = survived.filter((m) => m.equivalent !== undefined);
  say("");
  say(
    `Summary: ${String(chosen.length)} selected, ${String(caught.length)} caught, ${String(gaps.length)} survived, ` +
      `${String(equivalent.length)} equivalent survived, ${String(stale.length)} stale.`,
  );
  if (gaps.length > 0) {
    say("Survivors (add a test for each, or mark it equivalent with the reason):");
    for (const m of gaps) say(`  ${m.id} ${m.file}`);
  }
  if (equivalent.length > 0) {
    say("Equivalent survivors (expected):");
    for (const m of equivalent) say(`  ${m.id}: ${m.equivalent ?? ""}`);
  }
  const wronglyEquivalent = ready.filter((m) => m.equivalent !== undefined && caught.includes(m.id));
  if (wronglyEquivalent.length > 0) {
    say(`Marked equivalent but caught (remove the mark): ${wronglyEquivalent.map((m) => m.id).join(", ")}`);
  }
  if (stale.length > 0) say(`FAIL: stale mutants, update tools/mutation/mutants.json: ${stale.join(", ")}`);
  if (!trusted) say("FAIL: tests fail on the unchanged code after the run, so the results above cannot be trusted.");
  return stale.length > 0 || !trusted ? 1 : 0;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
  process.on(signal, () => {
    killRunning();
    const ok = restore();
    process.stderr.write(`Interrupted (${signal}).\n`);
    process.exit(ok ? 130 : 1);
  });
}
process.on("exit", () => {
  restore();
});
// The reader of our output went away (for example `| head`): stop, restoring first, without a crash dump.
process.stdout.on("error", () => {
  killRunning();
  restore();
  process.exit(1);
});

try {
  process.exitCode = await main();
} catch (error) {
  restore();
  if (error instanceof UsageError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`FAIL: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  }
}
