#!/usr/bin/env bash
# Self-test for server/scripts/check-test-docs.ts: a documented test file passes, and each way of missing a
# JSDoc comment fails and names the test. Needs Node and `npm ci` in server/ (no Postgres). Exits 1 on any
# mismatch. Uses a throw-away directory that is removed on exit.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../server"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# check <label> <expected: pass|fail> <text the output must contain> <script args...>
check() {
	local label="$1" want="$2" text="$3" out got
	shift 3
	out="$(node scripts/check-test-docs.ts "$@" 2>&1)"
	got=$?
	if [[ "$want" == pass && $got -ne 0 ]] || [[ "$want" == fail && $got -eq 0 ]] || [[ "$out" != *"$text"* ]]; then
		echo "FAIL: $label: expected $want with '$text', exit was $got"
		echo "$out" | tail -n 15
		fail=1
	else
		echo "ok: $label"
	fi
}

# case_file <name> <file body>: writes a test file importing node:test and prints its path.
case_file() {
	printf 'import { describe, it, test } from "node:test";\n%b' "$2" > "$tmp/$1.test.ts"
	echo "$tmp/$1.test.ts"
}

check "documented tests pass (block, one line, same line, await, modifier, loop)" pass "6 server tests" \
	"$(case_file good 'describe("g", () => {\n  /** Guards a. */\n  it("a", () => {});\n  /**\n   * Guards b.\n   */\n  it.skip("b", () => {});\n  /** Guards c. */ test("c", () => {});\n  for (const n of [1]) {\n    /** Guards d. */\n    it(`d ${n}`, () => {});\n  }\n});\n/** Guards e. */\nawait test("e", () => {});\n/re/.test("x");\n/** Guards f. */\nvoid test("f");\n')"

printf 'import check from "node:test";\nimport * as nt from "node:test";\nimport { it as spec } from "node:test";\nnt.it("ns", () => {});\ncheck("def", () => {});\nspec("alias", () => {});\n' > "$tmp/names.test.ts"
check "namespace import is seen" fail '"ns"' "$tmp/names.test.ts"
check "default import is seen" fail '"def"' "$tmp/names.test.ts"
check "renamed import is seen" fail '"alias"' "$tmp/names.test.ts"

check "no comment fails" fail '"bare"' "$(case_file bare 'it("bare", () => {});\n')"
check "second test without a comment fails" fail '"second"' \
	"$(case_file second '/** Guards a. */\nit("first", () => {});\nit("second", () => {});\n')"
check "a describe comment does not cover its tests" fail '"inside"' \
	"$(case_file suite '/** Suite. */\ndescribe("g", () => it("inside", () => {}));\n')"
check "line comment fails" fail '"line"' "$(case_file line '// Guards a.\nit("line", () => {});\n')"
check "plain block comment fails" fail '"block"' "$(case_file block '/* Guards a. */\nit("block", () => {});\n')"
check "empty JSDoc fails" fail '"empty"' "$(case_file empty '/** */\nit("empty", () => {});\n')"
check "blank line after the comment fails" fail '"gap"' "$(case_file gap '/** Guards a. */\n\nit("gap", () => {});\n')"
check "line comment between fails" fail '"between"' \
	"$(case_file between '/** Guards a. */\n// note\nit("between", () => {});\n')"
check "trailing comment of the line above does not count" fail '"trailing"' \
	"$(case_file trailing 'const a = 1; /** about a */\nit("trailing", () => {});\n')"
check "modifier without a comment fails" fail '"only"' "$(case_file only 'it.only("only", () => {});\n')"

printf 'import { check } from "./helpers.ts";\ncheck("x");\n' > "$tmp/unseen.test.ts"
check "test file with no recognised test fails" fail "no node:test" "$tmp/unseen.test.ts"
printf 'export const a = 1;\n' > "$tmp/helper.ts"
check "no test found in any file fails" fail "no tests found" "$tmp/helper.ts"
check "no matching file fails" fail "no files match" "$tmp/nothing-*.test.ts"

exit $fail
