#!/usr/bin/env bash
# Self-test for tools/test/check_doc_comments.sh: a documented test file passes, and each way of missing a
# doc comment fails and names the test. Needs bash only. Exits 1 on any mismatch. Uses a throw-away
# directory that is removed on exit.
set -uo pipefail

check_script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check_doc_comments.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# check <label> <expected: pass|fail> <text the output must contain> <path ...>
check() {
	local label="$1" want="$2" text="$3" out got
	shift 3
	out="$(bash "$check_script" "$@" 2>&1)"
	got=$?
	if [[ "$want" == pass && $got -ne 0 ]] || [[ "$want" == fail && $got -eq 0 ]] || [[ "$out" != *"$text"* ]]; then
		echo "FAIL: $label: expected $want with '$text', exit was $got"
		echo "$out" | tail -n 15
		fail=1
	else
		echo "ok: $label"
	fi
}

# case_file <name> <file body>: writes a test file and prints its path.
case_file() {
	printf 'extends GutTest\n\n\n%b' "$2" > "$tmp/test_$1.gd"
	echo "$tmp/test_$1.gd"
}

mkdir "$tmp/good"
printf '%b' 'extends GutTest\n\n\n## Guards a.\nfunc test_a() -> void:\n\tpass\n\n\n## Guards b,\n## over two lines.\n@warning_ignore("unused_variable")\nstatic func test_b() -> void:\n\tpass\n\n\nfunc _helper() -> void:\n\tpass\n\n\nclass TestInner:\n\textends GutTest\n\n\t## Guards c.\n\tfunc test_c() -> void:\n\t\tpass\n' > "$tmp/good/test_good.gd"
check "documented tests pass (annotation, static, inner class, bare helper)" pass "3 GUT test functions" "$tmp/good"
printf 'extends GutTest\r\n\r\n## Guards a.\r\nfunc test_a() -> void:\r\n\tpass\r\n' > "$tmp/test_crlf.gd"
check "CRLF line endings pass" pass "ok:" "$tmp/test_crlf.gd"

check "no comment fails" fail "test_bare" "$(case_file bare 'func test_bare() -> void:\n\tpass\n')"
check "second test without a comment fails" fail "test_second" \
	"$(case_file second '## Guards a.\nfunc test_first() -> void:\n\tpass\n\n\nfunc test_second() -> void:\n\tpass\n')"
check "plain # comment fails" fail "test_plain" "$(case_file plain '# Guards a.\nfunc test_plain() -> void:\n\tpass\n')"
check "blank line after the comment fails" fail "test_gap" \
	"$(case_file gap '## Guards a.\n\nfunc test_gap() -> void:\n\tpass\n')"
check "plain comment between fails" fail "test_between" \
	"$(case_file between '## Guards a.\n# note\nfunc test_between() -> void:\n\tpass\n')"
check "empty ## comment fails" fail "test_empty" "$(case_file empty '##\nfunc test_empty() -> void:\n\tpass\n')"
check "comment at another indentation fails" fail "test_indent" \
	"$(case_file indent 'func _x() -> void:\n\tpass\n\t## body note\nfunc test_indent() -> void:\n\tpass\n')"
check "undocumented inner class test fails" fail "test_inner" \
	"$(case_file inner '## Suite.\nclass TestInner:\n\textends GutTest\n\n\tfunc test_inner() -> void:\n\t\tpass\n')"
check "static test without a comment fails" fail "test_static" \
	"$(case_file static 'static func test_static() -> void:\n\tpass\n')"
check "a comment does not carry over a file boundary" fail "test_boundary" \
	"$(printf 'extends GutTest\n## trailing\n' > "$tmp/test_a_end.gd"; echo "$tmp/test_a_end.gd")" \
	"$(printf 'func test_boundary() -> void:\n\tpass\n' > "$tmp/test_b_start.gd"; echo "$tmp/test_b_start.gd")"

mkdir "$tmp/nested" "$tmp/nested/sub" "$tmp/empty"
printf 'extends GutTest\n\nfunc test_deep() -> void:\n\tpass\n' > "$tmp/nested/sub/test_deep.gd"
check "subdirectories are searched" fail "test_deep" "$tmp/nested"
check "directory with no test files fails" fail "no test_*.gd files" "$tmp/empty"
check "file with no test functions fails" fail "no test functions" "$(case_file none '## x\nfunc _x() -> void:\n\tpass\n')"
check "missing path fails" fail "no such file" "$tmp/nope"

exit $fail
