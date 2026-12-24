#!/usr/bin/env bash
# Self-test for tools/mutation/gut_stop_hook.gd, the hook that stops a mutant's GUT run at the first
# failing test (issue #408), through tools/test/run.sh as the mutation runner calls it: a failing test
# writes the marker file and no later test runs; a passing run writes no marker and exits 0.
# Needs Godot (tools/godot/ensure.sh).
# Uses a throw-away directory inside the repo (GUT needs res:// paths); it is removed on exit.
# Usage: bash tools/mutation/gut_stop_hook_test.sh
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
tmp="tmp_gut_hook_selftest_$$"
work="$(mktemp -d)"
trap 'rm -rf "$tmp" "$work"' EXIT
mkdir -p "$tmp"
failures=0

fail() {
	echo "FAIL: $1" >&2
	tail -n 20 "$work/out" >&2
	failures=$((failures + 1))
}

# write_test <first test's assertion>: two tests; the second says when it runs.
write_test() {
	printf '## Scratch test.\nextends GutTest\n\n\n## First.\nfunc test_first() -> void:\n\t%s\n\n\n## Second.\nfunc test_second() -> void:\n\tprint("SECOND RAN")\n\tassert_true(true)\n' \
		"$1" > "$tmp/test_hook.gd"
}

# run: runs the scratch test as the mutation runner does; sets $status.
run() {
	local marker="$work/marker"
	command -v cygpath > /dev/null 2>&1 && marker="$(cygpath -w "$marker")"
	rm -f "$work/marker"
	status=0
	MUTATION_FAIL_MARKER="$marker" GUT_PRE_RUN_SCRIPT=res://tools/mutation/gut_stop_hook.gd \
		bash tools/test/run.sh "$tmp/test_hook.gd" > "$work/out" 2>&1 || status=$?
}

write_test 'assert_true(true)'
run
[[ "$status" -eq 0 ]] || fail "passing run: exit $status"
[[ ! -e "$work/marker" ]] || fail "passing run: a marker was written"
grep -q 'SECOND RAN' "$work/out" || fail "passing run: the second test did not run"

write_test 'assert_true(false)'
run
[[ "$status" -ne 0 ]] || fail "failing run: exit 0"
[[ -e "$work/marker" ]] || fail "failing run: no marker was written"
if grep -q 'SECOND RAN' "$work/out"; then fail "failing run: a test ran after the failure"; fi

if [[ "$failures" -ne 0 ]]; then
	echo "FAIL: $failures check(s) failed." >&2
	exit 1
fi
echo "OK: GUT stop hook self-test passed."
