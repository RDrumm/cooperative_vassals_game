#!/usr/bin/env bash
# Self-test for tools/test/run.sh: proves it fails when GUT skips a test script that does not
# parse (or does not extend GutTest), and still passes on a good run. Exits 1 on any mismatch.
# Uses a throw-away directory inside the repo (GUT needs res:// paths); it is removed on exit.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
tmp="tmp_run_selftest_$$"
trap 'rm -rf "$tmp"' EXIT
fail=0

good='## Good scratch test.
extends GutTest

## Passes.
func test_ok() -> void:
	assert_true(true)
'

# check <label> <expected: pass|fail> <GUT_TEST_DIR> [file to run alone]
check() {
	local out got
	out="$(GUT_TEST_DIR="$3" bash tools/test/run.sh ${4:+"$4"} 2>&1)"
	got=$?
	if [[ "$2" == pass && $got -ne 0 ]] || [[ "$2" == fail && $got -eq 0 ]]; then
		echo "FAIL: $1: expected $2, exit was $got"
		echo "$out" | tail -n 20
		fail=1
	else
		echo "ok: $1"
	fi
}

mkdir -p "$tmp"
printf '%s' "$good" > "$tmp/test_good.gd"
check "good directory passes" pass "$tmp"

mkdir -p "$tmp/words"
printf '## Words.
extends GutTest

## Pending with failure-like text.
func test_words() -> void:
	pending("Ignoring script; SCRIPT ERROR: Parse Error; Failed to load script")
	assert_true(true, "[GUT WARNING]:  Ignoring script")
' > "$tmp/words/test_words.gd"
check "failure-like words in test text still pass" pass "$tmp/words"

mkdir -p "$tmp/parse"
printf '%s' "$good" > "$tmp/parse/test_good.gd"
printf '## Broken.\nextends GutTest\n\nfunc test_bad() -> void:\n\tvar a: int = "s"\n\tassert_true(true)\n' > "$tmp/parse/test_bad.gd"
check "parse error fails" fail "$tmp/parse"

mkdir -p "$tmp/noext"
printf '%s' "$good" > "$tmp/noext/test_good.gd"
printf '## No extends.\nfunc test_bad() -> void:\n\tassert_true(true)\n' > "$tmp/noext/test_noext.gd"
check "missing extends GutTest fails" fail "$tmp/noext"

mkdir -p "$tmp/single"
printf '## No extends.\nfunc test_bad() -> void:\n\tassert_true(true)\n' > "$tmp/single/test_noext.gd"
check "single broken file fails" fail "$tmp/single" "$tmp/single/test_noext.gd"

exit $fail
