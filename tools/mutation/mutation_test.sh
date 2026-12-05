#!/usr/bin/env bash
# Self-test for tools/mutation/run.sh, on a tiny fake target in a temporary git repo: a caught
# mutant, a survivor, stale and equivalent mutants, the selection flags, and that the file is
# restored after a timeout, an interrupt and a killed runner. Needs only Node and git.
# On Windows the interrupt (SIGINT / SIGTERM) cases are skipped, because Git Bash cannot signal a
# native Node process; CI runs them on Linux.
# Usage: bash tools/mutation/mutation_test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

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
expect '^Summary: 4 selected, 2 caught, 1 survived, 1 equivalent survived, 0 stale\.' "summary"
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
fi

if [[ "$failures" -ne 0 ]]; then
	echo "FAIL: $failures check(s) failed." >&2
	exit 1
fi
echo "OK: mutation runner self-test passed."
