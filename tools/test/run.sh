#!/usr/bin/env bash
# Runs a GUT test file and fails if it ran zero tests.
# GUT itself exits 0 when it skips a test script that does not parse, so this script also fails
# if the output has a parse/load problem (a "SCRIPT ERROR: Parse Error", "Failed to load script"
# or "Ignoring script" line), and, in the run-everything mode, if GUT ran fewer scripts than
# there are test_*.gd files under the test directory.
#
# Extra checks, because GUT exits 0 for all of these (each failure names the file or test):
#  (a) a test script with no `func test_*` is flagged from the SOURCE, not from GUT's output: GUT
#      counts such a script in "Scripts" but prints nothing per script, so its output cannot tell
#      "zero tests" from "not run". A source check also covers a script GUT never reached.
#  (b) a test GUT reports as "[Risky]: ... did not assert" (no assertions) fails. A pending() test
#      is "[Pending]" and is not flagged.
#  (c) a function that looks like a mistyped test fails: a name starting `tets_`, `tset_`, `tes_`,
#      `tst_`, or `test` followed directly by a letter (for example `testfoo`). Helpers named
#      `_x`, `helper_x` or `test_x` are fine. `test[A-Za-z]` also flags helpers such as `tests_dir()`
#      or `tester()`: rename them. A leading `static` is allowed in the pattern.
# These source checks cover the file being run, or every test_*.gd under the test directory.
# Usage: tools/test/run.sh <res://tests/... or tests/... file>
# With no argument, runs every test under tests/ (used by CI).
# GUT_TEST_DIR (default tests, relative to the repo root) picks the directory for the run-everything
# mode; the self-test tools/test/run_test.sh uses it.
# Set GUT_JUNIT_XML to a path to also write a JUnit report.
# GUT_PRE_RUN_SCRIPT (a res:// path) adds a GUT pre-run hook; the mutation runner uses it to stop at the first failure.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../godot/common.sh"

if [[ ! -x "$GODOT_BIN" ]]; then
	echo "Godot is not installed; run tools/godot/ensure.sh first." >&2
	exit 1
fi

args=(--headless --path "$REPO_ROOT" -s addons/gut/gut_cmdln.gd -gexit)
if [[ $# -ge 1 ]]; then
	file="${1#res://}"
	if [[ ! -f "$REPO_ROOT/$file" ]]; then
		echo "Test file not found: $1" >&2
		exit 1
	fi
	args+=("-gtest=res://$file")
else
	test_dir="${GUT_TEST_DIR:-tests}"
	if [[ "$test_dir" != tests ]]; then
		echo "NOTE: GUT_TEST_DIR=$test_dir (not the default tests directory)" >&2
	fi
	args+=("-gdir=res://$test_dir" -ginclude_subdirs)
fi
if [[ -n "${GUT_JUNIT_XML:-}" ]]; then
	mkdir -p "$(dirname "$GUT_JUNIT_XML")"
	args+=("-gjunit_xml_file=$(cd "$(dirname "$GUT_JUNIT_XML")" && pwd)/$(basename "$GUT_JUNIT_XML")")
fi

if [[ -n "${GUT_PRE_RUN_SCRIPT:-}" ]]; then
	args+=("-gpre_run_script=$GUT_PRE_RUN_SCRIPT")
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

status=0
"$GODOT_BIN" "${args[@]}" 2>&1 | tee "$log" || status=$?

clean="$(mktemp)"
trap 'rm -f "$log" "$clean"' EXIT
tr -d '\r' < "$log" | sed 's/\x1b\[[0-9;]*m//g' > "$clean"

# GUT skips (and only warns about) a script that fails to parse, so look for those lines.
problems="$(grep -E '^(SCRIPT ERROR: Parse Error|ERROR: Failed to load script|\[GUT WARNING\]: +Ignoring script)' "$clean" || true)"
if [[ -n "$problems" ]]; then
	echo "FAIL: GUT could not load or parse a test script, so its tests did not run:" >&2
	echo "$problems" | sed 's/^/  /' >&2
	grep -oE 'res://[^" ]+\.gd' <<< "$problems" | sort -u | sed 's/^/  file: /' >&2 || true
	exit 1
fi

# GUT prints "Tests   N" in its totals block.
count="$(tr -d '\r' < "$log" | sed -n 's/^[[:space:]]*Tests[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' | tail -n 1)"
if [[ -z "$count" || "$count" -eq 0 ]]; then
	echo "FAIL: no tests were run." >&2
	exit 1
fi

# GUT prints "Scripts   N" (scripts it ran); it must match the test files on disk.
if [[ $# -eq 0 ]]; then
	scripts="$(sed -n 's/^[[:space:]]*Scripts[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' "$clean" | tail -n 1)"
	expected="$(find "$REPO_ROOT/$test_dir" -name 'test_*.gd' | wc -l | tr -d '[:space:]')"
	if [[ -z "$scripts" || "$scripts" -lt "$expected" ]]; then
		echo "FAIL: GUT ran ${scripts:-an unknown number of} test scripts but $test_dir has $expected test_*.gd files." >&2
		exit 1
	fi
fi
# (b) Risky tests: GUT prints "* test_name" then "[Risky]:  test_name did not assert" under the script.
risky="$(awk '/^res:\/\/.*\.gd/ { script = $0 } /^\* / { test = substr($0, 3) } /^[[:space:]]+\[Risky\]:[[:space:]]+.* did not assert/ { print script ": " test }' "$clean" | sort -u)"
if [[ -n "$risky" ]]; then
	echo "FAIL: these tests ran no assertions (Risky):" >&2
	echo "$risky" | sed 's/^/  /' >&2
	exit 1
fi

# (a) and (c): source checks over the test files this run covers.
if [[ $# -ge 1 ]]; then
	src_files=("$REPO_ROOT/$file")
else
	mapfile -t src_files < <(find "$REPO_ROOT/$test_dir" -name 'test_*.gd' | sort)
fi
src_problems=""
for f in "${src_files[@]}"; do
	rel="${f#"$REPO_ROOT"/}"
	if grep -qE '^extends[[:space:]]+GutTest' "$f" && ! grep -qE '^[[:space:]]*func[[:space:]]+test_' "$f"; then
		src_problems+="  $rel: extends GutTest but has no test_ function"$'
'
	fi
	while IFS= read -r line; do
		src_problems+="  $rel: mistyped test name: ${line%%(*}"$'
'
	done < <(tr -d '\r' < "$f" | grep -E '^[[:space:]]*(static[[:space:]]+)?func[[:space:]]+(tets_|tset_|tes_|tst_|test[A-Za-z])' | sed -E 's/^[[:space:]]*(static[[:space:]]+)?func[[:space:]]+//' || true)
done
if [[ -n "$src_problems" ]]; then
	echo "FAIL: test file problems GUT does not report:" >&2
	printf '%s' "$src_problems" >&2
	exit 1
fi
if [[ $status -ne 0 ]]; then
	exit "$status"
fi
