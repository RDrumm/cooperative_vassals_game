#!/usr/bin/env bash
# Self-test for tools/test/run.sh: proves it fails when GUT skips a test script that does not
# parse (or does not extend GutTest), has no test_ function, has a Risky (no-assertion) test or a
# mistyped test name, and still passes on a good run. Exits 1 on any mismatch.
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

# Each case adds the good file next to one bad one, so a failure can only come from the bad one.
bad_case() { # <dir name> <file name> <content> <label>
	mkdir -p "$tmp/$1"
	printf '%s' "$good" > "$tmp/$1/test_good.gd"
	printf '%s' "$3" > "$tmp/$1/$2"
	check "$4" fail "$tmp/$1"
}
bad_case zero test_zero.gd '## Extends GutTest, no tests.
extends GutTest

## Helper only.
func helper() -> void:
	pass
' "GutTest script with zero tests fails"
bad_case risky test_risky.gd '## No assertion.
extends GutTest

## Asserts nothing.
func test_risky() -> void:
	pass
' "test with no assertion (Risky) fails"
for typo in tets_x tset_x tes_x tst_x testx; do
	bad_case "typo_$typo" test_typo.gd "## Typo.
extends GutTest

## Mistyped, never runs.
func $typo() -> void:
	assert_true(true)
" "mistyped test name $typo fails"
done
bad_case static_typo test_typo.gd "## Typo.
extends GutTest

## Static mistyped, never runs.
static func tets_x() -> void:
	pass

## Real test so only the typo can fail the run.
func test_real() -> void:
	assert_true(true)
" "static mistyped test name fails"

mkdir -p "$tmp/helpers"
printf '## Helpers are fine.
extends GutTest

## Uses helpers with ordinary names.
func test_uses_helpers() -> void:
	assert_true(_make() and make_thing() and is_ok())

func _make() -> bool:
	return true

func make_thing() -> bool:
	return true

func is_ok() -> bool:
	return true
' > "$tmp/helpers/test_helpers.gd"
check "ordinary helpers are not flagged" pass "$tmp/helpers"

mkdir -p "$tmp/single_zero"
printf '## Zero.\nextends GutTest\n\nfunc helper() -> void:\n\tpass\n' > "$tmp/single_zero/test_zero.gd"
check "single zero-test file fails" fail "$tmp/single_zero" "$tmp/single_zero/test_zero.gd"

exit $fail
