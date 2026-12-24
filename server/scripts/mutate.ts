/**
 * The mutation list runner (issue #194; step 3 of the milestone close-out in docs/roadmap.md). Run it as
 * `bash tools/mutation/run.sh [--since <ref>] [--only <id,...>] [--jobs <n>] [--list]`.
 *
 * For each mutant in `tools/mutation/mutants.json` it replaces one piece of text in one file, runs the mutant's test
 * files, records CAUGHT (a test failed or timed out) or SURVIVED (all passed), and puts the file back.
 *
 * A timeout counts as CAUGHT only when the same test file then passes on the unchanged code in under half the limit,
 * and then fails or times out on the mutant once more. A slow unchanged run means the machine is too busy to tell: the
 * mutant is UNDECIDED, gets no verdict, and the run fails. If the second run on the mutant passes, its later test files
 * decide. What remains: load can still give a false CAUGHT by failing a test (not timing it out) in a run made alone,
 * or by stalling both runs of the mutant but not the unchanged run between them.
 *
 * A mutant has `id`, `area`, `file`, `find` (literal text that must occur exactly once in the file), `replace`,
 * `tests` (run in order until one fails) and optionally `equivalent` (why no test can catch it). Paths are relative
 * to the repo root. A test file is `server/test/*.test.ts` (node --test, needs TEST_DATABASE_URL),
 * `tests/*.gd` (tools/test/run.sh) or a `*.sh` script.
 *
 * A mutant's tests stop at the first failing test: `server/scripts/mutate-reporter.ts` (node) and
 * `tools/mutation/gut_stop_hook.gd` (GUT) report it from the test framework's own events, not from printed text. A
 * `*.sh` test script runs to its own end; a failure in one still skips the mutant's later test files.
 *
 * `--jobs <n>` sets how many mutants run side by side; the default is a quarter of the processors, at most 6. Only
 * mutants with a node test are run side by side: a GUT or script mutant gains nothing from it (see below). With
 * `--jobs 1`, or fewer than two such mutants selected, mutants run one at a time in the folder itself. With more, each
 * runs in a copy of the folder as it is (uncommitted and ignored files too; not `.git`, `.claude/worktrees` or build
 * output, and no key or credential file) under the system temp folder, with its own temp and Godot user folders, and the folder itself is never
 * mutated. All copies use the one TEST_DATABASE_URL server, where each test has its own schema. A copy has no git
 * repository; a test that needs one fails the baseline, so run it with `--jobs 1`.
 *
 * Parallel runs share the processors and the database server, so their results only choose what to run next: every
 * CAUGHT and SURVIVED printed comes from a run made after the parallel part, alone (nothing else of this run going).
 * - A node test that failed side by side is run again alone, by name, on the mutant; then, on the unchanged code, it
 *   must pass alone. Both make CAUGHT.
 * - Everything else (no failure side by side, a timeout, a GUT or script failure, a failure that did not repeat)
 *   runs the mutant's test files alone, exactly as `--jobs 1` does, and that result is the verdict.
 * Mutants not tried side by side are decided the same way, in the first copy.
 *
 * Every run, also on unchanged code, uses the same reporter or hook, so a broken one fails the run.
 *
 * One run at a time on the whole PC: a second run, from any folder, says which run it waits for and starts when that
 * one ends. A killed run does not block it. `--list` never waits. The lock is a local TCP port (47408).
 * Test processes, and the runner, run below normal priority; on a busy PC they are slower, which the timeout check
 * below allows for.
 *
 * `--since <ref>` keeps the mutants whose file differs between <ref> and HEAD (committed changes only). `--only` keeps
 * the named ids. `--list` prints the selection and runs nothing.
 *
 * Before mutating, every selected test file must pass on the unchanged code, and all of them are run again at the end,
 * so a broken environment cannot pass for a list of caught mutants. With copies, both checks run in the first copy.
 *
 * Copies are removed when the run ends, also when it is interrupted. `.mutation-copies` (git-ignored) names the copy
 * folder; the next run removes what a killed run left, and any copy folder in the system temp folder whose runner
 * process is gone.
 *
 * Restoring (runs in the folder itself): the original bytes are written to `.mutation-restore.json` (git-ignored) before a file is changed.
 * The file is restored after its tests, on SIGINT / SIGTERM / SIGHUP, and on any error. If the runner is killed
 * outright (on Windows, Ctrl+C may do that), the next run restores the file from that journal before doing anything
 * else; `--list` is enough. Do that before any `git stash`, commit or branch switch. A file that holds neither the
 * original nor the mutated text (someone edited it) is left alone, and the run fails. The mutated file, the restored
 * file and the journal are each written beside their target and renamed over it, so a kill cannot truncate them.
 *
 * One run per folder: `.mutation-run.lock` (git-ignored) holds the runner's process id and start time for the whole
 * run. A lock whose process is gone, or whose id now belongs to a process with another start time, is taken over.
 * Deleting the lock by hand loses nothing: the original bytes are in the journal.
 *
 * Test output goes to a `cv-mutation-*` folder in the system temp folder. It is deleted when the run exits 0 and
 * kept when it fails or is interrupted.
 *
 * Exit codes: 0 the run completed (survivors are listed, they do not fail it); 1 a stale mutant, a test failing on
 * unchanged code, an undecided mutant, or a file that could not be restored; 2 wrong usage or a bad list; 130 interrupted.
 *
 * Environment (the self-test tools/mutation/mutation_test.sh uses the first two):
 * MUTATION_ROOT (repo root), MUTATION_LIST (list file), MUTATION_BASH (bash used for test scripts),
 * MUTATION_PC_LOCK_PORT (the self-test takes a lock of its own),
 * MUTATION_TIMEOUT_SECONDS (per test file, default 600). Test processes see MUTATION_RUNNER_PID; during a mutant they
 * also see MUTATION_FAIL_MARKER, and GUT tests GUT_PRE_RUN_SCRIPT.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { availableParallelism, constants, getPriority, setPriority, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

/** A test run's result, and for a node test stopped at a failure, the failing test's names, outermost first. */
interface Outcome {
  result: TestResult;
  names: string[] | null;
}

/** Where a test runs: the folder itself, or a copy with its own temp and Godot user folders. */
interface Workspace {
  dir: string;
  env: NodeJS.ProcessEnv;
}

/** What a mutant's test files did: the first one that did not pass, or null when all passed. */
interface Trial {
  killer: { test: string; result: TestResult; names: string[] | null } | null;
}

/** A problem with the arguments or the list: exit code 2. */
class UsageError extends Error {}

const root = resolve(process.env["MUTATION_ROOT"] ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const listPath = resolve(process.env["MUTATION_LIST"] ?? join(root, "tools", "mutation", "mutants.json"));
const journalPath = join(root, ".mutation-restore.json");
const lockPath = join(root, ".mutation-run.lock");
const copiesRecordPath = join(root, ".mutation-copies");
const TMP_SUFFIX = ".mutation-tmp";
const COPIES_PREFIX = "cv-mutation-copies-";
const MAX_DEFAULT_JOBS = 6;
/** The one-run-on-this-PC lock is a port only one process can listen on, so the system frees it when a runner dies. */
const pcLockPort = Number(process.env["MUTATION_PC_LOCK_PORT"] ?? "47408");
const reporterUrl = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "mutate-reporter.ts")).href;
const RERUN_ADVICE = "run it again (--list is enough) before any git stash, commit or branch switch";
const bash = process.env["MUTATION_BASH"] ?? "bash";
const timeoutSeconds = Number(process.env["MUTATION_TIMEOUT_SECONDS"] ?? "600");

let applied: Applied | null = null;
let ownsLock = false;
const running = new Map<ChildProcess, boolean>();
let stopping = false;
const here: Workspace = { dir: root, env: {} };

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

interface Options {
  since: string | null;
  only: string[] | null;
  jobs: number;
  list: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    since: null,
    only: null,
    jobs: Math.min(MAX_DEFAULT_JOBS, Math.max(1, Math.floor(availableParallelism() / 4))),
    list: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") {
      options.list = true;
      continue;
    }
    if (arg !== "--since" && arg !== "--only" && arg !== "--jobs") throw new UsageError(`Unknown argument: ${arg ?? ""}`);
    const value = argv[i + 1];
    if (value === undefined || value === "" || value.startsWith("-")) throw new UsageError(`${arg} needs a value.`);
    i += 1;
    if (arg === "--since") {
      options.since = value;
      continue;
    }
    if (arg === "--jobs") {
      options.jobs = Number(value);
      if (!/^[0-9]+$/.test(value) || Number(value) < 1) throw new UsageError("--jobs needs a positive whole number.");
      continue;
    }
    options.only = value.split(",").filter((id) => id !== "");
    if (options.only.length === 0) throw new UsageError("--only needs at least one mutant id.");
  }
  return options;
}

function insideRoot(path: string): boolean {
  const rel = relative(root, resolve(root, path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

type TestKind = "node" | "gut" | "script";

function testKind(test: string): TestKind | null {
  if (/^server\/test\/.+\.test\.ts$/.test(test)) return "node";
  if (/^tests\/.+\.gd$/.test(test)) return "gut";
  return test.endsWith(".sh") ? "script" : null;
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
      if (typeof test !== "string" || !insideRoot(test) || testKind(test) === null) {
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
    if (unknown.length > 0) throw new UsageError(`Unknown mutant id: ${unknown.join(", ")}`);
    chosen = chosen.filter((m) => only.includes(m.id));
  }
  if (since !== null) {
    const changed = changedSince(since);
    chosen = chosen.filter((m) => changed.has(m.file));
  }
  return chosen;
}

/** The file's bytes with the mutant applied, or why the mutant is stale. */
function mutate(mutant: Mutant, dir: string): { original: Buffer; mutated: Buffer } | { stale: string } {
  const missing = mutant.tests.find((test) => !existsSync(join(dir, test)));
  if (missing !== undefined) return { stale: `test file ${missing} does not exist` };
  const path = join(dir, mutant.file);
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
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When the process started, in a form only good for comparing; null when it cannot be read. */
function processStart(pid: number): string | null {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      // Field 22, counted after the command name, which may itself hold spaces and brackets.
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
    }
    const [command, args] =
      process.platform === "win32"
        ? ["powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${String(pid)}).StartTime.ToFileTimeUtc()`]]
        : ["ps", ["-o", "lstart=", "-p", String(pid)]];
    const out = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 });
    return out.trim() || null;
  } catch {
    return null;
  }
}

/** Takes the one-run-per-folder lock, or says why not. */
function lock(): boolean {
  const mine = JSON.stringify({ pid: process.pid, started: processStart(process.pid) });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      writeFileSync(lockPath, mine, { flag: "wx" });
      ownsLock = true;
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let text: string;
    let holder: { pid: number; started: string | null };
    try {
      text = readFileSync(lockPath, "utf8");
      holder = JSON.parse(text) as { pid: number; started: string | null };
      if (!Number.isInteger(holder.pid) || holder.pid <= 0) throw new Error("no process id");
    } catch {
      process.stderr.write(
        `The lock file ${lockPath} cannot be read. If no mutation run is active in this folder, delete it and run again.\n`,
      );
      return false;
    }
    if (isAlive(holder.pid)) {
      const started = processStart(holder.pid);
      // An unreadable start time counts as the same process: refusing is the safe side.
      if (holder.started === null || started === null || started === holder.started) {
        process.stderr.write(
          `Another mutation run (process ${String(holder.pid)}) is active in ${root}; wait for it or stop it.\n` +
            `If there is no such run, delete ${lockPath} and run again; the original bytes of a mutated file stay in ` +
            `${journalPath}.\n`,
        );
        return false;
      }
    }
    // Stale. Only remove the lock that was judged, not one another run has taken since.
    if (existsSync(lockPath) && readFileSync(lockPath, "utf8") === text) rmSync(lockPath, { force: true });
  }
  process.stderr.write(`Could not take the lock ${lockPath}; is another mutation run starting?\n`);
  return false;
}

function unlock(): void {
  if (!ownsLock) return;
  ownsLock = false;
  rmSync(lockPath, { force: true });
}

/** Takes the port; false when another process has it. It stays taken until this process ends. */
function listenOnPcLock(): Promise<boolean> {
  return new Promise((done, failed) => {
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.end(JSON.stringify({ pid: process.pid, root }));
    });
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") done(false);
      else failed(error);
    });
    server.listen({ port: pcLockPort, host: "127.0.0.1", exclusive: true }, () => {
      server.unref();
      done(true);
    });
  });
}

/** Who holds the PC lock, in words; null when it does not say. */
function pcLockHolder(): Promise<string | null> {
  return new Promise((done) => {
    let text = "";
    const socket = connect({ port: pcLockPort, host: "127.0.0.1" });
    socket.setEncoding("utf8");
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("data", (chunk) => (text += String(chunk)));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      try {
        const { pid, root: folder } = JSON.parse(text) as { pid?: unknown; root?: unknown };
        if (typeof pid === "number" && typeof folder === "string") {
          done(`the mutation run of process ${String(pid)} in ${folder}`);
          return;
        }
      } catch {
        // Not a runner, or one too busy to answer.
      }
      done(null);
    });
  });
}

/**
 * Waits until no other run is going on this PC, saying for which run it waits. A run started by a test of the run that
 * holds the lock goes ahead (MUTATION_PC_LOCK_HELD names that lock).
 */
async function takePcLock(): Promise<void> {
  if (process.env["MUTATION_PC_LOCK_HELD"] === String(pcLockPort)) return;
  let said = "";
  while (!(await listenOnPcLock())) {
    const holder =
      (await pcLockHolder()) ??
      `what listens on 127.0.0.1:${String(pcLockPort)} (if that is no mutation run, set MUTATION_PC_LOCK_PORT)`;
    if (said === "" || (holder !== said && holder.startsWith("the mutation run"))) {
      say(`Waiting for ${holder} to end; this run then starts by itself.`);
      said = holder;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/**
 * Lowers this process below normal programs. Every process started from here inherits it, on Windows too (a child of a
 * below-normal process starts below normal), so test processes and theirs need nothing of their own.
 */
function lowerPriority(): void {
  if (getPriority() < constants.priority.PRIORITY_BELOW_NORMAL) {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  }
}

/** Replaces a file in one step: writes beside it, then renames over it. A kill leaves the old or the new bytes. */
function writeWhole(path: string, bytes: Buffer): void {
  const temp = `${path}${TMP_SUFFIX}`;
  writeFileSync(temp, bytes);
  if (existsSync(path)) chmodSync(temp, statSync(path).mode);
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(temp, path);
      return;
    } catch (error) {
      // Windows refuses while another program (an editor, a virus scanner) briefly holds the file open.
      if (attempt >= 40) {
        rmSync(temp, { force: true });
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/** Puts the original bytes back and drops the journal. False when the file holds something else. */
function putBack(change: Applied): boolean {
  try {
    // Left behind only by a kill in the middle of a write.
    rmSync(`${change.path}${TMP_SUFFIX}`, { force: true });
    const current = existsSync(change.path) ? readFileSync(change.path) : null;
    if (current === null || (!current.equals(change.mutated) && !current.equals(change.original))) {
      process.stderr.write(
        `RESTORE FAILED: ${change.path} was changed by something else, so it was left alone.\n` +
          `The original bytes are in ${journalPath} (base64, "original"). Restore the file, then delete the journal.\n` +
          "If you stashed or switched branch since the run was cut short, check `git stash list` and the branch.\n",
      );
      return false;
    }
    if (!current.equals(change.original)) writeWhole(change.path, change.original);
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

/** The journal an earlier run left, or null when it is damaged or names a file outside the repo. */
function readJournal(): { file: string; original: Buffer; mutated: Buffer } | null {
  try {
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as Record<string, unknown>;
    const { file, original, mutated } = journal;
    if (typeof file !== "string" || typeof original !== "string" || typeof mutated !== "string") return null;
    if (!insideRoot(file)) return null;
    return { file, original: Buffer.from(original, "base64"), mutated: Buffer.from(mutated, "base64") };
  } catch {
    return null;
  }
}

/** Restores a file an earlier, killed run left mutated. Only called while holding the lock. */
function recover(): boolean {
  if (!existsSync(journalPath)) return true;
  const journal = readJournal();
  if (journal === null) {
    process.stderr.write(
      `The restore journal ${journalPath} is damaged or names a file outside the repo, so nothing was restored.\n` +
        "Look at `git status` and `git diff`; if a file still holds a mutant, undo that change (`git checkout -- <file>` " +
        "also drops your own uncommitted edits to it). Then delete the journal and run again.\n",
    );
    return false;
  }
  const path = join(root, journal.file);
  const wasOriginal = existsSync(path) && readFileSync(path).equals(journal.original);
  if (!putBack({ path, original: journal.original, mutated: journal.mutated })) return false;
  if (wasOriginal) {
    say(
      `${journal.file} already holds its original text; dropped the journal of an earlier run. If you stashed since ` +
        "that run was cut short, check `git stash list`: a stash may hold the mutant.",
    );
  } else {
    say(`Restored ${journal.file}, left mutated by an earlier run.`);
  }
  return true;
}

function apply(mutant: Mutant, original: Buffer, mutated: Buffer): void {
  const journal = { file: mutant.file, original: original.toString("base64"), mutated: mutated.toString("base64") };
  writeWhole(journalPath, Buffer.from(JSON.stringify(journal), "utf8"));
  applied = { path: join(root, mutant.file), original, mutated };
  writeWhole(applied.path, mutated);
}

/**
 * The Windows ids of every process in the Git Bash process group of `pid`. `taskkill /T` follows parent ids, which
 * Git Bash's fork and exec break, so a script's grandchildren would outlive it.
 */
function bashGroup(pid: number): number[] {
  const listed: unknown = spawnSync(bash, ["-c", "/usr/bin/ps -e"], { encoding: "utf8", timeout: 20000 }).stdout;
  const out = typeof listed === "string" ? listed : "";
  // PID PPID PGID WINPID, with an optional status letter in front.
  const rows = [...out.matchAll(/^[A-Z]?\s*(\d+)\s+\d+\s+(\d+)\s+(\d+)\s/gm)];
  const group = rows.find((row) => Number(row[3]) === pid)?.[2];
  return group === undefined ? [] : rows.filter((row) => row[2] === group).map((row) => Number(row[3]));
}

function killTree(child: ChildProcess, isBash: boolean): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const group = isBash ? bashGroup(pid) : [];
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
    for (const member of group) spawnSync("taskkill", ["/T", "/F", "/PID", String(member)], { stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The process group has already exited.
    }
  }
}

/** Read through a function: it changes while a worker awaits. */
function isStopping(): boolean {
  return stopping;
}

function killRunning(): void {
  stopping = true;
  for (const [child, isBash] of running) killTree(child, isBash);
}

/** The names a failure marker holds; null when it has none. */
function markerNames(marker: string): string[] | null {
  try {
    const { names } = JSON.parse(readFileSync(marker, "utf8")) as { names?: unknown };
    return Array.isArray(names) && names.every((name) => typeof name === "string") ? names : null;
  } catch {
    return null;
  }
}

/**
 * Runs one test file, or with `pattern` only the node tests whose full name matches. Every run, on mutated and on
 * unchanged code, uses the same reporter or hook: a broken one then fails a check on unchanged code, instead of making
 * mutants look caught.
 */
function runTest(at: Workspace, test: string, log: string, pattern?: string): Promise<Outcome> {
  const kind = testKind(test);
  if (kind === null) throw new UsageError(`unsupported test file ${test}.`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...at.env,
    MUTATION_RUNNER_PID: String(process.pid),
    MUTATION_PC_LOCK_HELD: String(pcLockPort),
  };
  delete env["GUT_JUNIT_XML"];
  delete env["GUT_PRE_RUN_SCRIPT"];
  delete env["MUTATION_FAIL_MARKER"];
  // A script has no tests the runner knows of. It may also run these frameworks itself and expect them to fail.
  const marker = kind !== "script" ? `${log}.failed` : null;
  if (marker !== null) {
    rmSync(marker, { force: true });
    env["MUTATION_FAIL_MARKER"] = marker;
    if (kind === "gut") env["GUT_PRE_RUN_SCRIPT"] = "res://tools/mutation/gut_stop_hook.gd";
  }
  let command = bash;
  let args = kind === "gut" ? ["tools/test/run.sh", test] : [test];
  let cwd = at.dir;
  if (kind === "node") {
    command = process.execPath;
    args = ["--test"];
    args.push("--test-reporter=spec", "--test-reporter-destination=stdout");
    args.push(`--test-reporter=${reporterUrl}`, "--test-reporter-destination=stderr");
    if (pattern !== undefined) args.push(`--test-name-pattern=${pattern}`);
    args.push(test.slice("server/".length));
    cwd = join(at.dir, "server");
  }
  // Not "a": on Windows, Git Bash programs cannot write to an append-only handle, and every test would fail.
  const out = openSync(log, "w");
  return new Promise<Outcome>((done, failed) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", out, out],
      // Its own process group off Windows, so a timeout or interrupt can kill everything it started.
      detached: process.platform !== "win32",
    });
    const isBash = kind !== "node";
    running.set(child, isBash);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, isBash);
    }, timeoutSeconds * 1000);
    // A node run goes on after a failure, so it is ended here; GUT ends itself.
    const watch =
      marker !== null && kind === "node"
        ? setInterval(() => {
            if (!existsSync(marker)) return;
            clearInterval(watch);
            killTree(child, isBash);
          }, 100)
        : undefined;
    const finish = (): void => {
      clearTimeout(timer);
      clearInterval(watch);
      running.delete(child);
      closeSync(out);
    };
    // A command that cannot start is an error of this run, never a "caught" mutant.
    child.once("error", (error) => {
      finish();
      failed(error);
    });
    child.once("exit", (code) => {
      finish();
      if (marker !== null && existsSync(marker)) done({ result: "fail", names: markerNames(marker) });
      else done({ result: timedOut ? "timeout" : code === 0 ? "pass" : "fail", names: null });
    });
  });
}

function logFile(logs: string, prefix: string, test: string): string {
  return join(logs, `${prefix}-${test.replaceAll("/", "_")}.log`);
}

async function baseline(at: Workspace, tests: string[], logs: string, label: string): Promise<boolean> {
  say(`${label}: running ${String(tests.length)} test file(s) on the unchanged code...`);
  let ok = true;
  for (const test of tests) {
    const log = logFile(logs, label.toLowerCase().replaceAll(" ", "-"), test);
    const { result } = await runTest(at, test, log);
    if (result !== "pass") {
      say(`  FAIL ${test} (${result}) on unchanged code; log: ${log}`);
      ok = false;
    }
  }
  return ok;
}

/** Runs a mutant's test files in order until one does not pass. The mutant must already be applied. */
async function runTests(at: Workspace, mutant: Mutant, logs: string, prefix: string): Promise<Trial> {
  for (const test of mutant.tests) {
    const { result, names } = await runTest(at, test, logFile(logs, prefix, test));
    if (result !== "pass") return { killer: { test, result, names } };
  }
  return { killer: null };
}

/**
 * Removes the copy folders of runners that are gone, wherever they were started from: the record in a folder is lost
 * with the folder. The name holds the runner's process id; a folder whose id is in use is left alone.
 */
function removeOrphanedCopies(): void {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(COPIES_PREFIX)) continue;
    const pid = Number(/^([0-9]+)-[0-9]+$/.exec(name.slice(COPIES_PREFIX.length))?.[1] ?? "0");
    if (pid <= 0 || isAlive(pid)) continue;
    try {
      rmSync(join(tmpdir(), name), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      // Still held by a test process the killed runner left; a later run tries again.
    }
  }
}

/** Removes the copy folders an earlier or this run made. One that cannot be removed stays recorded. */
function removeCopies(): void {
  if (!ownsLock || !existsSync(copiesRecordPath)) return;
  const left = readFileSync(copiesRecordPath, "utf8")
    .split("\n")
    // Never delete anything but a folder this runner named.
    .filter((path) => isAbsolute(path) && basename(path).startsWith(COPIES_PREFIX))
    .filter((path) => {
      try {
        rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        return false;
      } catch (error) {
        process.stderr.write(`Could not remove the copies in ${path}; the next run tries again. ${String(error)}\n`);
        return true;
      }
    });
  if (left.length === 0) rmSync(copiesRecordPath, { force: true });
  else writeFileSync(copiesRecordPath, `${left.join("\n")}\n`);
}

/** Key and credential files by name, as tools/android/check_secrets.sh knows them; they stay out of copies. */
function isSecretFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith(".example")) return false;
  return (
    /\.(keystore|jks|p12|pfx|pem|key|p8)$/.test(lower) ||
    /^(google-services.*\.json|.*(service[-_]account|firebase-adminsdk).*\.json|\.env(\..*)?)$/.test(lower) ||
    ["export_credentials.cfg", "keystore.properties"].includes(lower) ||
    (!lower.includes(".") && lower.includes("keystore"))
  );
}

/** Whether a path of the folder, relative to it with "/" separators, belongs in a copy. */
function isCopied(path: string, engine: string | null): boolean {
  const parts = path.split("/");
  const top = parts[0] ?? "";
  if ([".git", "build", "android", ".local-run", "test-results"].includes(top)) return false;
  if (top === ".claude" && parts[1] === "worktrees") return false;
  if (top === ".godot-engine") return engine !== null && (parts.length === 1 || parts[1] === engine);
  return !(parts.length === 1 && (top.startsWith(".mutation-") || top.endsWith(TMP_SUFFIX)));
}

function makeCopies(count: number, tests: string[]): Workspace[] {
  say(`Copying the folder ${String(count)} times...`);
  const copiesDir = join(tmpdir(), `${COPIES_PREFIX}${String(process.pid)}-${String(Date.now())}`);
  // Recorded before anything is made, so that a kill at any point leaves the next run the name.
  const earlier = existsSync(copiesRecordPath) ? readFileSync(copiesRecordPath, "utf8") : "";
  writeFileSync(copiesRecordPath, `${earlier}${copiesDir}\n`);
  // The pinned engine only, and only when a selected test can start it.
  const version = join(root, ".godot-version");
  const engine =
    tests.some((t) => testKind(t) !== "node") && existsSync(version) ? readFileSync(version, "utf8").trim() : null;
  const made: Workspace[] = [];
  for (let n = 1; n <= count; n += 1) {
    const base = join(copiesDir, String(n));
    const dir = join(base, "repo");
    const temp = join(base, "tmp");
    const user = join(base, "user");
    for (const folder of [dir, temp, user]) mkdirSync(folder, { recursive: true });
    cpSync(root, dir, {
      recursive: true,
      // Links inside the folder (node_modules/.bin) must keep pointing inside the copy.
      verbatimSymlinks: true,
      filter: (source) =>
        source === root ||
        (isCopied(relative(root, source).split(sep).join("/"), engine) &&
          (lstatSync(source).isDirectory() || !isSecretFile(basename(source)))),
    });
    // Godot keeps user:// under APPDATA (Windows) or XDG_DATA_HOME, shared by every checkout of a project.
    made.push({ dir, env: { TMPDIR: temp, TMP: temp, TEMP: temp, APPDATA: user, XDG_DATA_HOME: user } });
  }
  return made;
}

/** Applies a mutant in a copy, runs `use`, and puts the copy's file back. */
async function inCopy<T>(at: Workspace, mutant: Mutant, use: () => Promise<T>): Promise<T | { stale: string }> {
  const change = mutate(mutant, at.dir);
  if ("stale" in change) return change;
  const path = join(at.dir, mutant.file);
  writeWhole(path, change.mutated);
  try {
    return await use();
  } finally {
    writeWhole(path, change.original);
  }
}

/** The side-by-side part: each copy takes mutants until none is left. Its results are never verdicts. */
async function tryAll(copies: Workspace[], ready: Mutant[], logs: string): Promise<Map<string, Trial>> {
  const trials = new Map<string, Trial>();
  let next = 0;
  let done = 0;
  const work = async (at: Workspace): Promise<void> => {
    for (;;) {
      const mutant = ready[next];
      next += 1;
      if (mutant === undefined || stopping) return;
      const started = Date.now();
      const trial = await inCopy(at, mutant, () => runTests(at, mutant, logs, mutant.id));
      if (isStopping()) return;
      done += 1;
      if ("stale" in trial) continue;
      trials.set(mutant.id, trial);
      const { killer } = trial;
      const how = killer?.result === "timeout" ? "timed out" : "failed";
      const what = killer === null ? "no test failed" : `${killer.test} ${how}`;
      say(`tried     [${String(done)}/${String(ready.length)}] ${mutant.id}: ${what} (${seconds(started)})`);
    }
  };
  // Wait for every worker, also after one fails, so that nothing is still running when the copies are removed.
  const ends = await Promise.allSettled(
    copies.map((copy) =>
      work(copy).catch((error: unknown) => {
        killRunning();
        throw error;
      }),
    ),
  );
  const broken = ends.find((end) => end.status === "rejected");
  if (broken !== undefined) throw broken.reason;
  return trials;
}

function namePattern(names: string[]): string {
  return `^${names.join(" ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}

/**
 * The verdict for a mutant, from runs made alone in one copy: the named test that failed side by side, if it still
 * fails on the mutant and passes on the unchanged code; otherwise the mutant's test files, as a run one at a time.
 */
async function decide(
  at: Workspace,
  mutant: Mutant,
  trial: Trial | undefined,
  logs: string,
  passesUnchanged: Map<string, boolean>,
): Promise<Trial | { stale: string }> {
  const killer = trial?.killer;
  if (killer?.names && killer.names.length > 0) {
    const pattern = namePattern(killer.names);
    const run = (log: string): Promise<Outcome> =>
      runTest(at, killer.test, logFile(logs, log, killer.test), pattern);
    const onMutant = await inCopy(at, mutant, () => run(`${mutant.id}-again`));
    if ("stale" in onMutant) return onMutant;
    if (onMutant.result === "fail") {
      const key = `${killer.test} ${pattern}`;
      let passes = passesUnchanged.get(key);
      if (passes === undefined) {
        passes = (await run(`${mutant.id}-unchanged`)).result === "pass";
        passesUnchanged.set(key, passes);
      }
      if (passes) return { killer };
    }
  }
  return inCopy(at, mutant, () => runTests(at, mutant, logs, `${mutant.id}-alone`));
}

/**
 * Whether a timeout in a run made alone is the mutant's doing: the same test file must pass on the unchanged code, run
 * right after, in under half the time limit. Otherwise the machine is too busy for the timeout to mean anything.
 * The mutant must already be undone.
 */
async function timeoutIsReal(at: Workspace, mutant: Mutant, test: string, logs: string): Promise<boolean> {
  const started = Date.now();
  const { result } = await runTest(at, test, logFile(logs, `${mutant.id}-timeout-check`, test));
  if (result === "pass" && Date.now() - started < (timeoutSeconds * 1000) / 2) return true;
  say(
    `UNDECIDED ${mutant.id}: ${test} timed out, and on the unchanged code it took ${seconds(started)} (${result}), ` +
      `not under half of the ${String(timeoutSeconds)} s limit.`,
  );
  return false;
}

/** Applies a mutant where it runs, runs `use`, and puts the file back; in the folder itself, with the journal. */
async function withMutant<T>(at: Workspace, mutant: Mutant, use: () => Promise<T>): Promise<T | { stale: string }> {
  if (at !== here) return inCopy(at, mutant, use);
  const change = mutate(mutant, root);
  if ("stale" in change) return change;
  try {
    apply(mutant, change.original, change.mutated);
    return await use();
  } finally {
    if (!restore()) process.exit(1);
  }
}

/**
 * Settles a timeout from a run made alone, which may be a stall of the machine rather than the mutant. It stands only
 * if the unchanged code is quick right after (else null: undecided) and the same test file then fails or times out on
 * the mutant a second time. If it passes, the mutant's later test files decide, a timeout there handled the same way.
 */
async function settleTimeouts(at: Workspace, mutant: Mutant, verdict: Trial, logs: string): Promise<Trial | { stale: string } | null> {
  let trial = verdict;
  while (trial.killer?.result === "timeout") {
    const { test } = trial.killer;
    if (!(await timeoutIsReal(at, mutant, test, logs))) return null;
    const again = await withMutant(at, mutant, async (): Promise<Trial> => {
      const { result, names } = await runTest(at, test, logFile(logs, `${mutant.id}-retry`, test));
      if (result !== "pass") return { killer: { test, result, names } };
      const rest = { ...mutant, tests: mutant.tests.slice(mutant.tests.indexOf(test) + 1) };
      return runTests(at, rest, logs, `${mutant.id}-retry`);
    });
    if ("stale" in again) return again;
    // The same file again: that was the second time.
    if (again.killer?.test === test) return again;
    trial = again;
  }
  return trial;
}

function seconds(started: number): string {
  return `${String(Math.round((Date.now() - started) / 1000))} s`;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new UsageError("MUTATION_TIMEOUT_SECONDS must be a positive number.");
  }
  // Port 0 would listen on any free port and so lock out nothing.
  if (!Number.isInteger(pcLockPort) || pcLockPort < 1 || pcLockPort > 65535) {
    throw new UsageError("MUTATION_PC_LOCK_PORT must be a whole number from 1 to 65535.");
  }
  if (!lock() || !recover()) return 1;
  removeCopies();
  removeOrphanedCopies();
  const all = loadList();
  const chosen = select(all, options.since, options.only);
  say(`Selected ${String(chosen.length)} of ${String(all.length)} mutants.`);

  const stale: string[] = [];
  const ready: Mutant[] = [];
  for (const mutant of chosen) {
    const result = mutate(mutant, root);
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
  await takePcLock();
  lowerPriority();
  const logs = mkdtempSync(join(tmpdir(), "cv-mutation-"));
  say(`Logs (deleted if the run succeeds): ${logs}`);
  say(`If this run is cut short, ${RERUN_ADVICE}.`);
  // Only a node test run side by side tells anything (which test to run again); a GUT or script mutant is decided by a
  // run of its own test files either way.
  const tried = ready.filter((m) => m.tests.some((t) => testKind(t) === "node"));
  const jobs = Math.max(1, Math.min(options.jobs, tried.length));
  const copies = jobs > 1 ? makeCopies(jobs, tests) : [];
  const first = copies[0] ?? here;
  if (!(await baseline(first, tests, logs, "Baseline"))) {
    say("FAIL: tests must pass before mutating; nothing was changed.");
    return 1;
  }

  let trials = new Map<string, Trial>();
  if (copies.length > 0) {
    say(`Trying ${String(tried.length)} mutants, ${String(jobs)} at a time...`);
    trials = await tryAll(copies, tried, logs);
    say("Deciding each verdict with nothing else running...");
  }

  const caught: string[] = [];
  const undecided: string[] = [];
  const survived: Mutant[] = [];
  const passesUnchanged = new Map<string, boolean>();
  for (const [index, mutant] of ready.entries()) {
    const started = Date.now();
    const run =
      copies.length > 0
        ? await decide(first, mutant, trials.get(mutant.id), logs, passesUnchanged)
        : await withMutant(here, mutant, () => runTests(here, mutant, logs, mutant.id));
    const verdict = "stale" in run ? run : await settleTimeouts(first, mutant, run, logs);
    if (verdict === null) {
      undecided.push(mutant.id);
      continue;
    }
    if ("stale" in verdict) {
      stale.push(mutant.id);
      say(`STALE     ${mutant.id}: ${verdict.stale}`);
      continue;
    }
    const where = `[${String(index + 1)}/${String(ready.length)}] ${mutant.id} [${mutant.area}] ${mutant.file}`;
    const { killer } = verdict;
    if (killer === null) {
      survived.push(mutant);
      say(`SURVIVED  ${where} (${seconds(started)})`);
    } else {
      caught.push(mutant.id);
      const by = killer.result === "timeout" ? `${killer.test}, timeout` : killer.test;
      say(`CAUGHT    ${where} by ${by} (${seconds(started)})`);
    }
  }

  const trusted = await baseline(first, tests, logs, "Final check");
  const gaps = survived.filter((m) => m.equivalent === undefined);
  const equivalent = survived.filter((m) => m.equivalent !== undefined);
  say("");
  say(
    `Summary: ${String(chosen.length)} selected, ${String(caught.length)} caught, ${String(gaps.length)} survived, ` +
      `${String(equivalent.length)} equivalent survived, ${String(stale.length)} stale, ` +
      `${String(undecided.length)} undecided.`,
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
  if (undecided.length > 0) {
    say(`FAIL: no verdict, the machine was too busy; run these again: --only ${undecided.join(",")}`);
  }
  if (stale.length > 0 || undecided.length > 0 || !trusted) {
    say(`Logs kept: ${logs}`);
    return 1;
  }
  rmSync(logs, { recursive: true, force: true });
  return 0;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
  process.on(signal, () => {
    killRunning();
    const ok = restore();
    process.stderr.write(`Interrupted (${signal}). If a file still looks mutated, ${RERUN_ADVICE}.\n`);
    process.exit(ok ? 130 : 1);
  });
}
process.on("exit", () => {
  restore();
  removeCopies();
  unlock();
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
