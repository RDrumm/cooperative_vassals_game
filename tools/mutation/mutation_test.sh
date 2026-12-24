#!/usr/bin/env bash
# Self-test for tools/mutation/run.sh, on a tiny fake target in a temporary git repo: a caught
# mutant, a survivor, stale and equivalent mutants, the selection flags, the final check, the
# one-run lock, damaged journals, and that the file is restored after a timeout, an interrupt and a
# killed runner, without ever being written in place. Side by side (--jobs): copies do not see each
# other's mutant and hold the folder as it is, a node test run stops at the first failing test, a
# failure that only happens under load is not a catch, a broken stop reporter fails the run, and a
# killed run's copies are cleaned up. One run at a time on the PC (with a lock of this test's own, so
# it neither waits for a real run nor blocks one) and the lower priority of test processes.
# tools/mutation/gut_stop_hook_test.sh covers the GUT hook.
# Needs only Node and git.
# On Windows the interrupt (SIGINT / SIGTERM) cases are skipped, because Git Bash cannot signal a
# native Node process; CI runs them on Linux.
# Usage: bash tools/mutation/mutation_test.sh
set -euo pipefail
# TEMPORARY (#422 Must 4): break the mutation part to show that `server` goes red. Reverted in the next commit.
exit 1

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
sleeper=""
trap '[[ -z "$sleeper" ]] || kill "$sleeper" 2> /dev/null || true; rm -rf "$work"' EXIT
export SELFTEST_RUN="$here/run.sh"
# A lock of this test's own for the one-run-on-this-PC rule.
MUTATION_PC_LOCK_PORT="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port)); s.close(); })')"
export MUTATION_PC_LOCK_PORT

windows=0
case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) windows=1 ;;
esac

repo="$work/repo"
mkdir -p "$repo"
printf 'limit=5\ncolor=red\n' > "$repo/target.txt"
printf 'size=1\r\nshape=round\r\n' > "$repo/crlf.txt"
printf 'name=a\n' > "$repo/other.txt"

# It writes through `tee`, as tools/test/run.sh does: that fails if the runner hands it a bad log handle.
cat > "$repo/check.sh" << 'EOF'
set -euo pipefail
echo checking | tee /dev/null
grep -qx 'limit=5' target.txt
EOF
cat > "$repo/check_crlf.sh" << 'EOF'
grep -q '^size=1' crlf.txt && grep -q '^shape=round' crlf.txt
EOF
cat > "$repo/broken.sh" << 'EOF'
exit 1
EOF
# Each of these passes on the unchanged target and misbehaves only while it is mutated.
cat > "$repo/hang.sh" << 'EOF'
grep -qx 'limit=5' target.txt || sleep 30
EOF
cat > "$repo/kill.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
cp target.txt seen.txt
if command -v taskkill > /dev/null 2>&1; then
	taskkill //F //PID "$MUTATION_RUNNER_PID" > /dev/null
else
	kill -KILL "$MUTATION_RUNNER_PID"
fi
EOF
cat > "$repo/signal.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
cp target.txt seen.txt
kill "-$(cat signal.txt)" "$MUTATION_RUNNER_PID"
sleep 30
EOF
cat > "$repo/edit.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
echo 'someone else' > target.txt
EOF

# Passes once on the unchanged target, so the baseline is green and the final check is not.
cat > "$repo/once.sh" << 'EOF'
grep -qx 'limit=5' target.txt || exit 1
[ ! -e ran.txt ] || exit 1
touch ran.txt
EOF
# Starts a second run from inside the first: during the baseline, and again while mutated.
cat > "$repo/nested.sh" << 'EOF'
phase=mutated
grep -qx 'limit=5' target.txt && phase=baseline
if [ ! -e "$phase.out" ]; then
	status=0
	bash "$SELFTEST_RUN" --list > "$phase.out" 2>&1 || status=$?
	echo "$status" > "$phase.status"
	cp target.txt "$phase.target"
fi
[ "$phase" = baseline ]
EOF
# While mutated, a hard link to the target must still hold the old bytes: the target was replaced,
# not rewritten, so a kill during the write could not have truncated it.
cat > "$repo/linked.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
grep -qx 'limit=5' target.link && touch replaced.txt
exit 1
EOF
cat > "$repo/env.sh" << 'EOF'
[ -z "${GUT_JUNIT_XML:-}" ]
EOF

# mutant <id> <file> <find> <replace> <test> [<equivalent reason>]: one JSON entry.
mutant() {
	local extra=""
	[[ $# -ge 6 ]] && extra=", \"equivalent\": \"$6\""
	printf '{"id": "%s", "area": "fake", "file": "%s", "find": "%s", "replace": "%s", "tests": ["%s"]%s}' \
		"$1" "$2" "$3" "$4" "$5" "$extra"
}
# list <entry>...: writes the list file the next run uses.
list() {
	local IFS=,
	printf '[%s]\n' "$*" > "$work/list.json"
}

git -C "$repo" init -q -b main
git -C "$repo" config user.email test@example.invalid
git -C "$repo" config user.name test
git -C "$repo" config core.autocrlf false
git -C "$repo" add -A
git -C "$repo" commit -qm base
git -C "$repo" tag base
printf 'name=b\n' > "$repo/other.txt"
git -C "$repo" commit -qam change
cp "$repo/target.txt" "$work/target.orig"
cp "$repo/crlf.txt" "$work/crlf.orig"

failures=0
output=""
status=0

fail() {
	echo "FAIL: $1" >&2
	sed 's/^/  | /' <<< "$output" >&2
	failures=$((failures + 1))
}

# run <args>...: runs the tool against the fake repo; sets $output and $status.
run() {
	status=0
	# Output goes to a file: a killed runner can leave a child holding a pipe open.
	MUTATION_ROOT="$repo" MUTATION_LIST="$work/list.json" bash "$here/run.sh" "$@" > "$work/out" 2>&1 || status=$?
	output="$(tr -d '\r' < "$work/out")"
}

expect_status() {
	[[ "$status" -eq "$1" ]] || fail "$2: exit $status, expected $1"
}
expect() {
	grep -qE -- "$1" <<< "$output" || fail "$2: no line matching '$1'"
}
refuse() {
	if grep -qE -- "$1" <<< "$output"; then fail "$2: unexpected line matching '$1'"; fi
}
expect_restored() {
	cmp -s "$repo/target.txt" "$work/target.orig" || fail "$1: target.txt was not restored"
	cmp -s "$repo/crlf.txt" "$work/crlf.orig" || fail "$1: crlf.txt was not restored"
	[[ ! -e "$repo/.mutation-restore.json" ]] || fail "$1: the restore journal was left behind"
}

caught="$(mutant caught target.txt 'limit=5' 'limit=6' check.sh)"
survivor="$(mutant survivor target.txt 'color=red' 'color=blue' check.sh)"
crlf="$(mutant crlf crlf.txt 'size=1\nshape=round' 'size=1\nshape=square' check_crlf.sh)"
same="$(mutant same other.txt 'name=b' 'name=c' check.sh 'nothing reads the name')"

list "$caught" "$survivor" "$crlf" "$same"
run
expect_status 0 "caught and survivor"
expect '^CAUGHT +\[1/4\] caught ' "caught mutant"
expect '^SURVIVED +\[2/4\] survivor ' "surviving mutant"
expect '^CAUGHT +\[3/4\] crlf ' "multi-line pattern on a CRLF file"
expect '^Summary: 4 selected, 2 caught, 1 survived, 1 equivalent survived, 0 stale, 0 undecided\.' "summary"
expect '^  survivor target.txt' "survivor listed"
expect '^  same: nothing reads the name' "equivalent survivor listed with its reason"
expect_restored "caught and survivor"

run --only survivor,crlf
expect_status 0 "--only"
expect '^Selected 2 of 4 mutants' "--only selection"
refuse ' caught \[' "--only leaves the others out"

run --since base
expect_status 0 "--since"
expect '^Selected 1 of 4 mutants' "--since keeps only mutants of changed files"
expect '^SURVIVED +\[1/1\] same ' "--since runs the changed file's mutant"

run --since HEAD
expect_status 0 "--since with no change"
expect '^Selected 0 of 4 mutants' "--since with no change selects nothing"

run --list
expect_status 0 "--list"
expect '^ok +caught \[fake\] target.txt' "--list prints the selection"
refuse '^(CAUGHT|SURVIVED|Baseline)' "--list runs nothing"

# A reader that goes away ends the run quietly.
MUTATION_ROOT="$repo" MUTATION_LIST="$work/list.json" bash "$here/run.sh" --list 2> "$work/err" | true || true
output="$(cat "$work/err")"
refuse 'EPIPE' "closed output pipe"

run --only nope
expect_status 2 "unknown id"
run --only ,,,
expect_status 2 "empty --only"
expect '^--only needs at least one mutant id' "empty --only: clear message"
run --since no-such-ref
expect_status 2 "unknown ref"
run --wrong
expect_status 2 "unknown flag"

list "$(mutant gone target.txt 'not there' 'x' check.sh)" \
	"$(mutant twice target.txt '=' ':' check.sh)" \
	"$(mutant nofile missing.txt 'a' 'b' check.sh)" "$caught"
run
expect_status 1 "stale mutants"
expect '^STALE +gone: pattern found 0 times' "stale: pattern gone"
expect '^STALE +twice: pattern found 2 times' "stale: pattern not unique"
expect '^STALE +nofile: file missing.txt does not exist' "stale: file gone"
expect '^CAUGHT .* caught ' "the other mutants still run"
expect_restored "stale mutants"
run --list
expect_status 1 "--list with stale mutants"

list "$(mutant redbase target.txt 'limit=5' 'limit=6' broken.sh)"
run
expect_status 1 "failing baseline"
expect 'nothing was changed' "failing baseline stops the run"
refuse '^(CAUGHT|SURVIVED)' "failing baseline mutates nothing"
expect_restored "failing baseline"

list "$(mutant hang target.txt 'limit=5' 'limit=6' hang.sh)"
MUTATION_TIMEOUT_SECONDS=5 run
expect_status 0 "timeout"
expect '^CAUGHT .* hang .* by hang.sh, timeout' "a hanging test counts as caught"
expect_restored "timeout"

# A timeout while the unchanged code is slow too is load, not a catch: no verdict.
cat > "$repo/busy.sh" << 'EOF'
if ! grep -qx 'limit=5' target.txt; then touch busy.txt; sleep 30; fi
[ ! -e busy.txt ] || [ -e waited.txt ] || { touch waited.txt; sleep 30; }
EOF
list "$(mutant busy target.txt 'limit=5' 'limit=6' busy.sh)"
rm -f "$repo/busy.txt" "$repo/waited.txt"
MUTATION_TIMEOUT_SECONDS=5 run
expect_status 1 "timeout under load"
expect '^UNDECIDED busy: busy.sh timed out' "timeout under load"
expect '^FAIL: no verdict.*--only busy' "timeout under load: says what to run again"
expect '^Summary: 1 selected, .* 0 stale, 1 undecided\.' "timeout under load: counted in the summary"
refuse '^(CAUGHT|SURVIVED)' "a timeout under load is not a catch"
expect_restored "timeout under load"
rm -f "$repo/busy.txt" "$repo/waited.txt"

# A stall that happens once is not a catch: the timed-out file is run on the mutant a second time.
cat > "$repo/stall.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
[ -e stalled.txt ] || { touch stalled.txt; sleep 30; }
EOF
list "$(mutant stall target.txt 'limit=5' 'limit=6' stall.sh)"
rm -f "$repo/stalled.txt"
MUTATION_TIMEOUT_SECONDS=5 run
expect_status 0 "stall once"
expect '^SURVIVED +\[1/1\] stall ' "a timeout that does not repeat is not a catch"
expect_restored "stall once"
# The test files after the stalled one still decide.
printf '[%s]\n' "$(mutant stall target.txt 'limit=5' 'limit=6' stall.sh | sed 's/"stall.sh"/"stall.sh", "check.sh"/')" \
	> "$work/list.json"
rm -f "$repo/stalled.txt"
MUTATION_TIMEOUT_SECONDS=5 run
expect_status 0 "stall once, a later file"
expect '^CAUGHT .* stall .* by check.sh \(' "a later test file still catches after a stall"
expect_restored "stall once, a later file"
rm -f "$repo/stalled.txt"

# Restore on failure: the runner is killed while the target is mutated, so no handler can run.
list "$(mutant killed target.txt 'limit=5' 'limit=6' kill.sh)"
rm -f "$repo/seen.txt"
run
[[ "$status" -ne 0 ]] || fail "killed runner: exit 0"
grep -qx 'limit=6' "$repo/seen.txt" 2> /dev/null || fail "killed runner: the mutant was never applied"
grep -qx 'limit=6' "$repo/target.txt" || fail "killed runner: expected the target still mutated"
run --list
expect_status 0 "run after a kill"
expect '^Restored target.txt, left mutated by an earlier run' "next run restores the file"
expect_restored "run after a kill"

list "$(mutant edited target.txt 'limit=5' 'limit=6' edit.sh)"
run
expect_status 1 "file edited during the run"
expect '^RESTORE FAILED' "an edited file is reported"
grep -qx 'someone else' "$repo/target.txt" || fail "file edited during the run: the edit was overwritten"
[[ -e "$repo/.mutation-restore.json" ]] || fail "file edited during the run: the journal was dropped"
run --list
expect_status 1 "run after a failed restore"
cp "$work/target.orig" "$repo/target.txt"
rm -f "$repo/.mutation-restore.json"

# A run that fails its final check cannot be trusted, whatever it reported.
list "$(mutant flaky target.txt 'limit=5' 'limit=6' once.sh)"
rm -f "$repo/ran.txt"
run
expect_status 1 "failing final check"
expect '^CAUGHT .* flaky ' "failing final check: the mutant was run"
expect '^FAIL: tests fail on the unchanged code after the run' "failing final check is reported"
expect_restored "failing final check"

# One run per folder, from the first moment to the last.
list "$(mutant nested target.txt 'limit=5' 'limit=6' nested.sh)"
rm -f "$repo"/baseline.* "$repo"/mutated.*
run
expect_status 0 "second run"
for phase in baseline mutated; do
	grep -qx 1 "$repo/$phase.status" 2> /dev/null || fail "second run during the $phase: not refused"
	grep -q '^Another mutation run' "$repo/$phase.out" 2> /dev/null || fail "second run during the $phase: no message"
done
grep -qx 'limit=6' "$repo/mutated.target" || fail "second run: it restored the first run's mutant"
[[ ! -e "$repo/.mutation-run.lock" ]] || fail "second run: the lock was left behind"
expect_restored "second run"

# A lock naming a live process: refused, unless that id now belongs to another process.
node -e 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000)' \
	"$work/pid" &
sleeper=$!
for _ in $(seq 100); do
	[[ -s "$work/pid" ]] && break
	sleep 0.1
done
list "$caught"
printf '{"pid": %s, "started": null}' "$(cat "$work/pid")" > "$repo/.mutation-run.lock"
run --list
expect_status 1 "lock of a live process"
expect '^Another mutation run' "lock of a live process is refused"
expect 'delete .*\.mutation-run\.lock' "the refusal says how to get out"
[[ -e "$repo/.mutation-run.lock" ]] || fail "lock of a live process: it was removed"
printf '{"pid": %s, "started": "1"}' "$(cat "$work/pid")" > "$repo/.mutation-run.lock"
run --list
expect_status 0 "reused process id"
[[ ! -e "$repo/.mutation-run.lock" ]] || fail "reused process id: the lock was left behind"
kill "$sleeper" 2> /dev/null || true
sleeper=""
printf '{"pid":' > "$repo/.mutation-run.lock"
run --list
expect_status 1 "damaged lock"
expect 'cannot be read.*delete it' "damaged lock: clear message"
rm -f "$repo/.mutation-run.lock"

# A journal that cannot be used: a clear message, nothing touched, no stack trace.
for journal in '{"pid":' '{"file": "../outside.txt", "original": "", "mutated": ""}'; do
	printf '%s' "$journal" > "$repo/.mutation-restore.json"
	run --list
	expect_status 1 "damaged journal $journal"
	expect 'restore journal .* is damaged' "damaged journal: clear message"
	refuse 'SyntaxError|^ +at ' "damaged journal: no stack trace"
	[[ -e "$repo/.mutation-restore.json" ]] || fail "damaged journal: it was deleted"
	rm -f "$repo/.mutation-restore.json"
done

# journal <mutated text>: the journal a killed run leaves for target.txt.
journal() {
	printf '{"file": "target.txt", "original": "%s", "mutated": "%s"}' \
		"$(base64 < "$work/target.orig" | tr -d '\n')" "$(printf '%s' "$1" | base64 | tr -d '\n')" \
		> "$repo/.mutation-restore.json"
}
journal 'mutant'
printf 'mutant' > "$repo/target.txt"
printf 'half a fi' > "$repo/target.txt.mutation-tmp"
run --list
expect_status 0 "kill during a write"
expect '^Restored target.txt' "kill during a write: restored"
[[ ! -e "$repo/target.txt.mutation-tmp" ]] || fail "kill during a write: the half-written file was left"
expect_restored "kill during a write"
journal 'mutant'
run --list
expect_status 0 "journal with the file already original"
expect 'already holds its original text.*git stash list' "already original: points at the stash"
expect_restored "journal with the file already original"

list "$(mutant linked target.txt 'limit=5' 'limit=6' linked.sh)"
rm -f "$repo/replaced.txt" "$repo/target.link"
ln "$repo/target.txt" "$repo/target.link"
run
expect_status 0 "replaced file"
[[ -e "$repo/replaced.txt" ]] || fail "replaced file: the target was written in place"
expect 'cut short.*before any git stash' "the run says what to do if it is cut short"
expect_restored "replaced file"
rm -f "$repo/target.link"
if [[ "$windows" -eq 0 ]]; then
	chmod 755 "$repo/target.txt"
	run
	[[ -x "$repo/target.txt" ]] || fail "replaced file: the executable bit was lost"
	chmod 644 "$repo/target.txt"
fi

list "$(mutant environment target.txt 'limit=5' 'limit=6' env.sh)"
GUT_JUNIT_XML="$work/junit.xml" run
expect_status 0 "GUT_JUNIT_XML is not passed on"

# Log folders: deleted after a successful run, kept after a failed one.
mkdir -p "$work/logs"
list "$caught"
TMPDIR="$work/logs" TMP="$work/logs" TEMP="$work/logs" run
expect_status 0 "logs of a good run"
[[ -z "$(ls "$work/logs" | grep cv-mutation || true)" ]] || fail "logs of a good run were kept"
list "$(mutant redbase target.txt 'limit=5' 'limit=6' broken.sh)"
TMPDIR="$work/logs" TMP="$work/logs" TEMP="$work/logs" run
expect_status 1 "logs of a failed run"
[[ -n "$(ls "$work/logs" | grep cv-mutation || true)" ]] || fail "logs of a failed run were deleted"

# Side by side. SHARED is where the fake tests leave notes; it is outside the folder and its copies.
export SHARED="$work/shared"
# The test files under server/ need it to be set; nothing here connects to it.
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-postgres://unused}"
copies_tmp="$work/copies-tmp"
mkdir -p "$copies_tmp"
# run_in_tmp <args>...: like run, with the copies made under a folder the test can look into.
run_in_tmp() {
	TMPDIR="$copies_tmp" TMP="$copies_tmp" TEMP="$copies_tmp" run "$@"
}
fresh_shared() {
	rm -rf "$SHARED"
	mkdir -p "$SHARED"
}
expect_no_copies() {
	[[ -z "$(ls "$copies_tmp" | grep cv-mutation-copies || true)" ]] || fail "$1: copies were left behind"
	[[ ! -e "$repo/.mutation-copies" ]] || fail "$1: the record of copies was left behind"
}

# Waits until both mutants' tests are running, then notes what each copy and the folder hold.
mkdir -p "$repo/server/test"
printf '{"type": "module"}\n' > "$repo/server/package.json"
cat > "$repo/server/test/isolated.test.ts" << 'EOF'
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { it } from "node:test";

const shared = process.env["SHARED"] ?? "";
const text = readFileSync("../target.txt", "utf8");
const read = (path: string): string => readFileSync(path, "utf8");

it("is alone in its copy", async () => {
  if (text.includes("limit=5") && text.includes("color=red")) return;
  if (!existsSync(`${shared}/together`)) {
    writeFileSync(`${shared}/in.${String(process.pid)}`, "");
    for (let i = 0; i < 100; i += 1) {
      if (readdirSync(shared).filter((name) => name.startsWith("in.")).length >= 2) {
        writeFileSync(`${shared}/together`, "");
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  writeFileSync(`${shared}/seen.${String(process.pid)}`, `${text.replaceAll("\n", " ")}\n`);
  if (existsSync("../untracked.txt") && read("../other.txt").includes("name=uncommitted")) {
    writeFileSync(`${shared}/as-is`, "");
  }
  if (existsSync("../google-services.json") || existsSync("fcm-service-account.json") || existsSync("../.env")) {
    writeFileSync(`${shared}/secret`, "");
  }
  if (read(`${process.env["ORIGINAL_DIR"] ?? ""}/target.txt`) !== read(process.env["ORIGINAL_COPY"] ?? "")) {
    writeFileSync(`${shared}/folder-mutated`, "");
  }
  assert.fail("mutated");
});
EOF
export ORIGINAL_DIR="$repo" ORIGINAL_COPY="$work/target.orig"
printf 'name=uncommitted\n' > "$repo/other.txt"
printf 'new\n' > "$repo/untracked.txt"
printf 'x\n' > "$repo/google-services.json"
printf 'x\n' > "$repo/server/fcm-service-account.json"
printf 'x\n' > "$repo/.env"
list "$(mutant first target.txt 'limit=5' 'limit=6' server/test/isolated.test.ts)" \
	"$(mutant second target.txt 'color=red' 'color=blue' server/test/isolated.test.ts)" \
	"$(mutant scripted target.txt 'limit=5' 'limit=7' check.sh)"
fresh_shared
run_in_tmp --jobs 2
expect_status 0 "side by side"
expect '^Trying 2 mutants, 2 at a time' "side by side"
expect '^CAUGHT +\[1/3\] first ' "side by side: first"
expect '^CAUGHT +\[2/3\] second ' "side by side: second"
expect '^CAUGHT +\[3/3\] scripted ' "a script mutant beside node mutants: decided"
refuse '^tried .* scripted' "a script mutant is not run side by side"
[[ -e "$SHARED/together" ]] || fail "side by side: the two mutants never ran at the same time"
[[ -e "$SHARED/as-is" ]] || fail "side by side: the copy lacks uncommitted or untracked files"
[[ ! -e "$SHARED/secret" ]] || fail "side by side: a key or credential file was copied"
[[ ! -e "$SHARED/folder-mutated" ]] || fail "side by side: the folder itself was mutated"
seen="$(cat "$SHARED"/seen.*)"
if grep -q 'limit=6 color=blue' <<< "$seen"; then fail "side by side: a copy saw both mutants"; fi
grep -q 'limit=6 color=red' <<< "$seen" || fail "side by side: the first mutant was never seen"
grep -q 'limit=5 color=blue' <<< "$seen" || fail "side by side: the second mutant was never seen"
expect_restored "side by side"
expect_no_copies "side by side"
git -C "$repo" checkout -q -- other.txt
rm -f "$repo/untracked.txt" "$repo/google-services.json" "$repo/server/fcm-service-account.json" "$repo/.env"

# Only mutants with a node test go side by side.
list "$caught" "$survivor"
run_in_tmp --jobs 2
expect_status 0 "no node test"
refuse '^(Copying|Trying|tried)' "no node test: nothing runs side by side"

# Stop at the first failing test, read from node's events. Each test notes that it ran.
cat > "$repo/server/test/stop.test.ts" << 'EOF'
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const text = readFileSync("../target.txt", "utf8");
const note = (name: string): void => appendFileSync(`${process.env["SHARED"] ?? ""}/ran`, `${name}\n`);

describe("outer (1)", () => {
  /** Printing what looks like a failure, and a failing todo, are not failures. */
  it("not ok ✖ failed", () => {
    console.log("not ok 1 - outer\n✖ failing tests:");
  });
  it("later", { todo: true }, () => assert.fail("todo"));
  it("sees the limit [a|b]", () => {
    note("limit");
    assert.match(text, /limit=5/);
  });
  it("is slow once the limit is wrong", async () => {
    if (text.includes("limit=5")) return;
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    note("late");
  });
});
EOF
list "$(mutant early target.txt 'limit=5' 'limit=6' server/test/stop.test.ts)" \
	"$(mutant quiet target.txt 'color=red' 'color=blue' server/test/stop.test.ts)"
for jobs in 1 2; do
	fresh_shared
	run_in_tmp --jobs "$jobs"
	expect_status 0 "stop early, $jobs at a time"
	expect '^CAUGHT +\[1/2\] early .* by server/test/stop.test.ts \(' "stop early, $jobs at a time"
	expect '^SURVIVED +\[2/2\] quiet ' "todo and look-alike output, $jobs at a time"
	if grep -qx late "$SHARED/ran"; then fail "stop early, $jobs at a time: the run went on after the failure"; fi
	expect_restored "stop early, $jobs at a time"
	expect_no_copies "stop early, $jobs at a time"
done

# Fails only while another mutant's test runs beside it, as an overloaded machine would make it.
cat > "$repo/server/test/load.test.ts" << 'EOF'
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { it } from "node:test";

const shared = process.env["SHARED"] ?? "";
const text = readFileSync("../target.txt", "utf8");

it("is too slow on a busy machine", async () => {
  if (text.includes("limit=5") && text.includes("color=red")) return;
  const mine = `${shared}/busy.${String(process.pid)}`;
  writeFileSync(mine, "");
  const crowded = `${shared}/crowded`;
  for (let i = 0; i < 100 && !existsSync(crowded); i += 1) {
    if (readdirSync(shared).filter((name) => name.startsWith("busy.")).length > 1) writeFileSync(crowded, "");
    else await new Promise((resolve) => setTimeout(resolve, 50));
    // Alone, there is nothing to wait for after a moment.
    if (existsSync(`${shared}/alone-now`)) break;
  }
  // Only the first run of each mutant is beside another.
  const first = `${shared}/first.${text.includes("limit=6") ? "a" : "b"}`;
  const beside = !existsSync(first) && existsSync(crowded);
  writeFileSync(first, "");
  if (existsSync(`${shared}/first.a`) && existsSync(`${shared}/first.b`)) writeFileSync(`${shared}/alone-now`, "");
  assert.ok(!beside, "timed out under load");
  rmSync(mine, { force: true });
});
EOF
list "$(mutant loaded-a target.txt 'limit=5' 'limit=6' server/test/load.test.ts)" \
	"$(mutant loaded-b target.txt 'color=red' 'color=blue' server/test/load.test.ts)"
fresh_shared
run_in_tmp --jobs 2
expect_status 0 "load"
expect '^tried .* loaded-a: server/test/load.test.ts failed' "load: the failure happened side by side"
expect '^tried .* loaded-b: server/test/load.test.ts failed' "load: the failure happened side by side"
expect '^SURVIVED +\[1/2\] loaded-a ' "a failure under load is not a catch"
expect '^SURVIVED +\[2/2\] loaded-b ' "a failure under load is not a catch"
refuse '^CAUGHT' "load"
expect_no_copies "load"

# A test that fails by name on any code (it needs an earlier one) does not make a catch either.
cat > "$repo/server/test/order.test.ts" << 'EOF'
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "node:test";

const text = readFileSync("../target.txt", "utf8");
const changed = !text.includes("limit=5") || !text.includes("color=red");
const seen = `${process.env["SHARED"] ?? ""}/once.${text.includes("limit=6") ? "a" : "b"}`;
let ready = false;

it("sets up", () => {
  ready = true;
});

it("needs the set up", () => {
  const first = changed && !existsSync(seen);
  if (first) writeFileSync(seen, "");
  assert.ok(ready && !first);
});
EOF
list "$(mutant order-a target.txt 'limit=5' 'limit=6' server/test/order.test.ts)" \
	"$(mutant order-b target.txt 'color=red' 'color=blue' server/test/order.test.ts)"
fresh_shared
run_in_tmp --jobs 2
expect_status 0 "order-dependent test"
expect '^tried .* order-a: server/test/order.test.ts failed' "order-dependent test: it failed side by side"
expect '^SURVIVED +\[1/2\] order-a ' "a test that fails by name on unchanged code is not a catch"
expect '^SURVIVED +\[2/2\] order-b ' "a test that fails by name on unchanged code is not a catch"

# A broken stop reporter fails the check on unchanged code; it never makes mutants look caught.
broken="$work/broken"
mkdir -p "$broken/tools/mutation" "$broken/server/scripts"
cp "$here/run.sh" "$broken/tools/mutation/"
cp "$here/../../server/scripts/mutate.ts" "$broken/server/scripts/"
printf '{"type": "module"}\n' > "$broken/server/package.json"
list "$(mutant quiet-a target.txt 'color=red' 'color=blue' server/test/stop.test.ts)" \
	"$(mutant quiet-b target.txt 'color=red' 'color=teal' server/test/stop.test.ts)"
for body in 'throw new Error("broken");' \
	'writeFileSync(process.env["MUTATION_FAIL_MARKER"] ?? "", "{}");'; do
	printf 'import { writeFileSync } from "node:fs";\nexport default async function* (source: AsyncIterable<unknown>) {\n  %s\n  for await (const event of source) void event;\n  yield "";\n}\n' \
		"$body" > "$broken/server/scripts/mutate-reporter.ts"
	for jobs in 1 2; do
		fresh_shared
		status=0
		MUTATION_ROOT="$repo" MUTATION_LIST="$work/list.json" TMPDIR="$copies_tmp" TMP="$copies_tmp" TEMP="$copies_tmp" \
			bash "$broken/tools/mutation/run.sh" --jobs "$jobs" > "$work/out" 2>&1 || status=$?
		output="$(tr -d '\r' < "$work/out")"
		expect_status 1 "broken reporter, $jobs at a time"
		expect 'FAIL server/test/stop.test.ts .* on unchanged code' "broken reporter, $jobs at a time"
		refuse '^(CAUGHT|SURVIVED)' "broken reporter, $jobs at a time: no verdict"
		expect_restored "broken reporter"
	done
done

# Side by side, the runner is killed: the folder is untouched and the next run removes the copies.
cat > "$repo/server/test/kill.test.ts" << 'EOF'
import { readFileSync } from "node:fs";
import { it } from "node:test";

const text = readFileSync("../target.txt", "utf8");

it("kills the runner", () => {
  if (text.includes("limit=5") && text.includes("color=red")) return;
  process.kill(Number(process.env["MUTATION_RUNNER_PID"]), "SIGKILL");
});
EOF
list "$(mutant kill-a target.txt 'limit=5' 'limit=6' server/test/kill.test.ts)" \
	"$(mutant kill-b target.txt 'color=red' 'color=blue' server/test/kill.test.ts)"
run_in_tmp --jobs 2
[[ "$status" -ne 0 ]] || fail "killed side by side: exit 0"
[[ -n "$(ls "$copies_tmp" | grep cv-mutation-copies || true)" ]] || fail "killed side by side: no copies were made"
[[ -e "$repo/.mutation-copies" ]] || fail "killed side by side: the copies were not recorded"
expect_restored "killed side by side"
# A line naming anything else is never deleted.
mkdir -p "$work/keep"
printf '%s\n' "$work/keep" >> "$repo/.mutation-copies"
sleep 2
run_in_tmp --list
expect_status 0 "run after a kill side by side"
expect_no_copies "run after a kill side by side"
[[ -d "$work/keep" ]] || fail "run after a kill side by side: it deleted a folder that is not a copy"

# start_sleeper: a live process of this test; sets $sleeper and $sleeper_pid (its id as the system knows it).
start_sleeper() {
	rm -f "$work/live-pid"
	node -e 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000)' \
		"$work/live-pid" &
	sleeper=$!
	for _ in $(seq 100); do
		[[ -s "$work/live-pid" ]] && break
		sleep 0.1
	done
	sleeper_pid="$(cat "$work/live-pid")"
}

# Copies no record names (the folder they came from is gone): removed when their runner is gone too.
dead="$(node -e 'process.stdout.write(String(process.pid))')"
start_sleeper
orphan="$copies_tmp/cv-mutation-copies-$dead-1"
live="$copies_tmp/cv-mutation-copies-$sleeper_pid-1"
mkdir -p "$orphan/1" "$live/1"
list "$caught"
run_in_tmp --list
expect_status 0 "orphaned copies"
[[ ! -e "$orphan" ]] || fail "orphaned copies: a dead runner's folder was left"
[[ -d "$live/1" ]] || fail "orphaned copies: a live runner's folder was removed"
kill "$sleeper" 2> /dev/null || true
sleeper=""
rm -rf "$live"

# One run at a time on the PC: a second run, from another folder, waits and then starts by itself.
other="$work/repo2"
cp -r "$repo" "$other"
rm -f "$other/.mutation-run.lock"
# Holds its run in the mutant until told to go on; also says which process the runner is.
cat > "$repo/holds.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
echo "$MUTATION_RUNNER_PID" > "$SHARED/holder"
for _ in $(seq 600); do
	[ -e "$SHARED/go" ] && break
	sleep 0.1
done
exit 1
EOF
# wait_for <file> <pattern>: until the file holds a matching line.
wait_for() {
	for _ in $(seq 300); do
		grep -qE -- "$2" "$1" 2> /dev/null && return
		sleep 0.1
	done
	output="$(cat "$1" 2> /dev/null || true)"
	fail "waited in vain for '$2'"
}
printf '[%s]\n' "$(mutant holding target.txt 'limit=5' 'limit=6' holds.sh)" > "$work/list-a.json"
list "$caught"
for how in ends killed; do
	fresh_shared
	MUTATION_ROOT="$repo" MUTATION_LIST="$work/list-a.json" bash "$here/run.sh" > "$work/out-a" 2>&1 &
	first_run=$!
	wait_for "$SHARED/holder" .
	# --list never waits.
	MUTATION_ROOT="$other" MUTATION_LIST="$work/list.json" bash "$here/run.sh" --list > "$work/out" 2>&1 || true
	output="$(cat "$work/out")"
	expect '^ok +caught ' "--list during another run, $how"
	refuse '^Waiting' "--list during another run, $how"
	MUTATION_ROOT="$other" MUTATION_LIST="$work/list.json" bash "$here/run.sh" > "$work/out-b" 2>&1 &
	second_run=$!
	wait_for "$work/out-b" "^Waiting for the mutation run of process $(cat "$SHARED/holder") in .*repo to end"
	sleep 2
	if grep -qE '^(Baseline|CAUGHT)' "$work/out-b"; then fail "second run: it did not wait ($how)"; fi
	if [[ "$how" == killed ]]; then
		node -e 'process.kill(Number(process.argv[1]), "SIGKILL")' "$(cat "$SHARED/holder")"
	else
		touch "$SHARED/go"
	fi
	wait "$first_run" 2> /dev/null || true
	status=0
	wait "$second_run" || status=$?
	output="$(tr -d '\r' < "$work/out-b")"
	expect_status 0 "second run after the first $how"
	expect '^CAUGHT .* caught ' "second run after the first $how"
	touch "$SHARED/go"
	# The killed run left the folder mutated; the next run there restores it.
	MUTATION_ROOT="$repo" MUTATION_LIST="$work/list.json" bash "$here/run.sh" --list > "$work/out" 2>&1 || true
	output="$(cat "$work/out")"
	expect_restored "one run at a time, first $how"
done

# A run started by a test of a run does not wait for it.
cat > "$repo/inner.sh" << 'EOF'
grep -qx 'limit=5' target.txt && exit 0
MUTATION_ROOT="$INNER_ROOT" MUTATION_LIST="$INNER_LIST" bash "$SELFTEST_RUN" > "$SHARED/inner.out" 2>&1
exit 1
EOF
list "$caught"
cp "$work/list.json" "$work/list-inner.json"
list "$(mutant outer target.txt 'limit=5' 'limit=6' inner.sh)"
fresh_shared
INNER_ROOT="$other" INNER_LIST="$work/list-inner.json" MUTATION_TIMEOUT_SECONDS=60 run
expect_status 0 "a run inside a run"
grep -q '^CAUGHT .* caught ' "$SHARED/inner.out" || fail "a run inside a run: it did not finish"
expect_restored "a run inside a run"

# Test processes run below normal priority, and so do the processes they start.
cat > "$repo/server/test/priority.test.ts" << 'EOF'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { getPriority } from "node:os";
import { it } from "node:test";

const own = 'process.stdout.write(String(require("os").getPriority()))';

it("runs below normal", () => {
  const child = execFileSync(process.execPath, ["-e", own], { encoding: "utf8" });
  writeFileSync(`${process.env["SHARED"] ?? ""}/priority.node`, `${String(getPriority())} ${child}\n`);
  assert.match(readFileSync("../target.txt", "utf8"), /limit=5/);
});
EOF
cat > "$repo/priority.sh" << 'EOF'
bash -c 'node -e "process.stdout.write(String(require(\"os\").getPriority()))"' > "$SHARED/priority.sh"
grep -qx 'limit=5' target.txt
EOF
list "$(mutant low-node target.txt 'limit=5' 'limit=6' server/test/priority.test.ts)" \
	"$(mutant low-sh target.txt 'limit=5' 'limit=7' priority.sh)"
fresh_shared
run
expect_status 0 "priority"
read -r own_priority child_priority < "$SHARED/priority.node" || true
for value in "$own_priority" "$child_priority" "$(cat "$SHARED/priority.sh")"; do
	[[ "$value" -ge 10 ]] || fail "priority: a test process ran at $value, not below normal"
done

list "$caught"
for port in 0 abc 70000 -5; do
	MUTATION_PC_LOCK_PORT="$port" run
	expect_status 2 "lock port $port"
	expect '^MUTATION_PC_LOCK_PORT must be ' "lock port $port: clear message"
done
run --jobs 0
expect_status 2 "--jobs 0"
run --jobs two
expect_status 2 "--jobs not a number"

if [[ "$windows" -eq 1 ]]; then
	echo "SKIP: interrupt cases (Git Bash cannot signal a native Node process); CI runs them on Linux."
else
	list "$(mutant interrupted target.txt 'limit=5' 'limit=6' signal.sh)"
	for signal in INT TERM HUP; do
		echo "$signal" > "$repo/signal.txt"
		rm -f "$repo/seen.txt"
		run
		expect_status 130 "SIG$signal"
		grep -qx 'limit=6' "$repo/seen.txt" 2> /dev/null || fail "SIG$signal: the mutant was never applied"
		expect_restored "SIG$signal"
	done
	cat > "$repo/server/test/signal.test.ts" << 'EOF'
import { readFileSync } from "node:fs";
import { it } from "node:test";

const text = readFileSync("../target.txt", "utf8");

it("interrupts the runner", async () => {
  if (text.includes("limit=5") && text.includes("color=red")) return;
  if (text.includes("limit=6")) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    process.kill(Number(process.env["MUTATION_RUNNER_PID"]), "SIGINT");
  }
  await new Promise((resolve) => setTimeout(resolve, 30_000));
});
EOF
	list "$(mutant stop-a target.txt 'limit=5' 'limit=6' server/test/signal.test.ts)" \
		"$(mutant stop-b target.txt 'color=red' 'color=blue' server/test/signal.test.ts)"
	run_in_tmp --jobs 2
	expect_status 130 "interrupted side by side"
	expect_restored "interrupted side by side"
	expect_no_copies "interrupted side by side"
fi

if [[ "$failures" -ne 0 ]]; then
	echo "FAIL: $failures check(s) failed." >&2
	exit 1
fi
echo "OK: mutation runner self-test passed."
