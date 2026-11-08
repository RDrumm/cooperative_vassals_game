#!/usr/bin/env bash
# Self-test for server/scripts/run-tests.ts (the `npm test` wrapper): proves it fails when a test
# file runs zero tests or no file matches, and passes on a good run. Needs Node only (no Postgres).
# Exits 1 on any mismatch. Uses a throw-away directory that is removed on exit.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../server"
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

exit $fail
