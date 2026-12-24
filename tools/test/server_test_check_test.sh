#!/usr/bin/env bash
# Self-test for server/scripts/run-tests.ts (the `npm test` wrapper): proves it fails when a test
# file runs zero tests or no file matches, that `--coverage` fails below each part of the coverage floor
# and enforces the expected value for each (95% lines, 90% branches, 95% functions), and passes on a
# good run. Also that `--coverage` and `--maps` between them run every test file once, that a failing or
# zero-test `*.maps.test.ts` file fails the `--maps` part, and that CI runs both parts (#405). Needs Node
# only (no Postgres).
# Exits 1 on any mismatch. Uses a throw-away directory that is removed on exit.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../server"
runner="$PWD/scripts/run-tests.ts"
# Node on Windows does not read a Git Bash path.
command -v cygpath > /dev/null && runner="$(cygpath -m "$runner")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# check <label> <expected: pass|fail> <wrapper args...>
check() {
	local label="$1" want="$2" out got
	shift 2
	out="$(node scripts/run-tests.ts "$@" 2>&1)"
	got=$?
	if [[ "$want" == pass && $got -ne 0 ]] || [[ "$want" == fail && $got -eq 0 ]]; then
		echo "FAIL: $label: expected $want, exit was $got"
		echo "$out" | tail -n 15
		fail=1
	else
		echo "ok: $label"
	fi
}

printf 'import { test } from "node:test";\ntest("a", () => {});\n' > "$tmp/good.test.ts"
printf 'import { describe, it } from "node:test";\ndescribe("g", () => { it("x", () => {}); });\n' > "$tmp/suite.test.ts"
printf 'console.log("registers no tests");\n' > "$tmp/zero.test.ts"
printf 'import { test } from "node:test";\ntest("bad", () => { throw new Error("x"); });\n' > "$tmp/failing.test.ts"

check "good files pass" pass "$tmp/good.test.ts" "$tmp/suite.test.ts"
check "zero-test file fails" fail "$tmp/zero.test.ts"
check "zero-test file among good ones fails" fail "$tmp/good.test.ts" "$tmp/zero.test.ts"
check "failing test still fails" fail "$tmp/failing.test.ts"
check "no matching file fails" fail "$tmp/nothing-*.test.ts"

# Coverage floor. Each case leaves exactly one metric below it: the output must report that threshold and
# neither of the other two, so the case fails only because of the floor it is named after.
# floor_case <metric> <floor percent> <library source> <test body>
# The report names the threshold it enforced, so matching it fails the self-test when a floor in
# run-tests.ts changes, even though the fixture is far enough below to fail either way.
floor_case() {
	local dir="$tmp/$1"
	mkdir "$dir"
	printf '%b' "$3" > "$dir/lib.ts"
	printf 'import { test } from "node:test";
import * as lib from "./lib.ts";
test("t", () => { %s });
' "$4" 		> "$dir/cov.test.ts"
	check "below the $1 floor fails with --coverage" fail --coverage "$dir/cov.test.ts"
	local out metric
	out="$(node scripts/run-tests.ts --coverage "$dir/cov.test.ts" 2>&1)"
	for metric in line branch function; do
		if [[ "$metric" == "$1" && "$out" != *"$metric coverage does not meet threshold of $2%"* ]]; then
			echo "FAIL: the $1 case did not report the $metric threshold of $2%"
			fail=1
		elif [[ "$metric" != "$1" && "$out" == *"$metric coverage does not meet"* ]]; then
			echo "FAIL: the $1 case is also below the $metric threshold"
			fail=1
		fi
	done
	check "the same $1 case passes without --coverage" pass "$dir/cov.test.ts"
}

# One uncalled function of 22 lines fails lines; 20 called functions keep function coverage at 95.2% (20 of 21),
# and there is no untaken branch.
called="$(printf 'export function f%s(): number { return 1; }\n' {1..20})"
untaken="$(printf '  n += 1;\n%.0s' {1..20})"
calls="$(printf 'lib.f%s(); ' {1..20})"
floor_case line 95 "${called}\nexport function g(n: number): number {\n$untaken  return n;\n}\n" "$calls"
# Many one-line untaken branches: branch coverage drops, lines and functions stay complete.
floor_case branch 90 'export function a(x: number): number {
  return x === 1 ? 1 : x === 2 ? 2 : x === 3 ? 3 : 0;
}
' 'lib.a(1);'
floor_case function 95 'export function a(): number { return 1; }
export function b(): number { return 2; }
' 'lib.a();'

mkdir "$tmp/full"
printf 'export function a(): number { return 1; }
' > "$tmp/full/lib.ts"
printf 'import { test } from "node:test";
import { a } from "./lib.ts";
test("t", () => { a(); });
' > "$tmp/full/cov.test.ts"
check "full coverage passes with --coverage" pass --coverage "$tmp/full/cov.test.ts"
check "zero-test file still fails with --coverage" fail --coverage "$tmp/zero.test.ts"

# The two parts CI runs (#405), on the default files of a throw-away project. Each test says which file ran.
split="$tmp/split"
mkdir -p "$split/test"
# named <file> <test name> [body]
named() {
	printf 'import { test } from "node:test";\ntest("%s", () => { %s });\n' "$2" "${3:-}" > "$split/test/$1"
}
# part <label> <expected: pass|fail> <ran: space-separated test names> <wrapper args...>
part() {
	local label="$1" want="$2" ran="$3" out got name
	shift 3
	out="$(cd "$split" && node "$runner" "$@" 2>&1)"
	got=$?
	if [[ "$want" == pass && $got -ne 0 ]] || [[ "$want" == fail && $got -eq 0 ]]; then
		echo "FAIL: $label: expected $want, exit was $got"
		echo "$out" | tail -n 15
		fail=1
		return
	fi
	for name in ran-plain ran-maps; do
		if [[ " $ran " == *" $name "* && "$out" != *"$name"* ]]; then
			echo "FAIL: $label: $name did not run"
			fail=1
			return
		elif [[ " $ran " != *" $name "* && "$out" == *"$name"* ]]; then
			echo "FAIL: $label: $name ran"
			fail=1
			return
		fi
	done
	echo "ok: $label"
}

named a.test.ts ran-plain
named b.maps.test.ts ran-maps
part "no flag runs every file" pass "ran-plain ran-maps"
part "--coverage leaves out the many-map files" pass "ran-plain" --coverage
part "--maps runs only the many-map files" pass "ran-maps" --maps
part "--coverage with --maps is refused" fail "" --coverage --maps
part "a many-map file given by name runs with --coverage" pass "ran-maps" --coverage test/b.maps.test.ts
named b.maps.test.ts ran-maps 'throw new Error("x");'
part "a failing many-map test fails --maps" fail "ran-maps" --maps
printf 'console.log("registers no tests");\n' > "$split/test/b.maps.test.ts"
part "a zero-test many-map file fails --maps" fail "" --maps
rm "$split/test/b.maps.test.ts"
part "--maps with no many-map file fails" fail "" --maps

# CI has to run both parts, or the files of one would run nowhere.
for script in test:coverage test:maps; do
	if grep -qE "^ *- run: npm run $script\s*$" ../.github/workflows/ci.yml; then
		echo "ok: CI runs npm run $script"
	else
		echo "FAIL: CI does not run npm run $script"
		fail=1
	fi
done
if ! grep -qF '"test:coverage": "node scripts/run-tests.ts --coverage",' package.json \
	|| ! grep -qF '"test:maps": "node scripts/run-tests.ts --maps",' package.json; then
	echo "FAIL: package.json does not run the two parts as --coverage and --maps"
	fail=1
else
	echo "ok: the package scripts run the two parts"
fi

exit $fail
