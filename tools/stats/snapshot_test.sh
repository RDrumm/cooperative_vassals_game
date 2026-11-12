#!/usr/bin/env bash
# Self-test for tools/stats/snapshot.sh: runs it on a small throw-away git repository with known contents and
# checks the output shape (headings and table rows in order) and the numbers, including that ignored, uncommitted
# and vendored addons/ files stay out of the total, binary files count 0 lines, and tests are counted from sources.
# SNAPSHOT_SCRIPT overrides the script under test (used to prove the checks fail against a broken copy).
# Exits 1 on any mismatch. Needs only git and bash; no network.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${SNAPSHOT_SCRIPT:-$here/snapshot.sh}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
repo="$tmp/repo"

# lines <file> <n>: writes n lines.
lines() {
	mkdir -p "$(dirname "$repo/$1")"
	for ((i = 1; i <= $2; i++)); do echo "line $i"; done > "$repo/$1"
}

mkdir -p "$repo"
git -C "$repo" init -q
git -C "$repo" config core.autocrlf false
lines scripts/main.gd 10
lines scripts/main.gd.uid 1
lines scripts/notes.txt 4
# A .gd outside tests/ with test-like lines: a GUT count wider than tests/*.gd would count them.
printf 'func test_not_a_gut_test() -> void:
	pass
' > "$repo/scripts/helper_test.gd"
mkdir -p "$repo/tests/unit"
printf 'extends GutTest\nfunc test_one() -> void:\n\tpass\nfunc test_two() -> void:\n\tpass\n' \
	> "$repo/tests/unit/test_a.gd"
printf 'func helper() -> void:\n\tpass\n# func test_commented_out\n\tfunc test_indented_is_not_counted\n' \
	>> "$repo/tests/unit/test_a.gd"
lines tests/contract/golden.json 3
lines server/src/app.ts 20
mkdir -p "$repo/server/test"
printf 'describe("x", () => {\n  it("a", () => {});\n  it.skip("b", () => {});\n  test("c", () => {});\n' \
	> "$repo/server/test/a.test.ts"
printf '  // it("commented out", () => {});\n});\n' >> "$repo/server/test/a.test.ts"
printf 'it("not a test file", () => {});\n' > "$repo/server/test/helpers.ts"
lines tools/x/run.sh 5
lines tools/x/run_test.sh 6
lines tools/y/helper.py 2
lines tools/y/data.txt 1
lines docs/design.md 7
lines .claude/skills/s/SKILL.md 8
lines .github/workflows/ci.yml 9
lines addons/gut/gut.gd 100
printf '\000\001\002\n\000' > "$repo/icon.png"
# Lockfiles: their own row, not in the total.
lines server/package-lock.json 30
lines yarn.lock 2
echo "*.log" > "$repo/.gitignore"
git -C "$repo" add -A
GIT_COMMITTER_DATE=2020-01-02T03:04:05Z git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c core.hooksPath=/dev/null \
	commit -q -m fixture --date=2020-01-02T03:04:05Z

# After the commit: an ignored file, an untracked file and an uncommitted edit, none of which may count.
lines ignored.log 50
lines scripts/untracked.gd 50
lines docs/design.md 70
# Under tools/: a staged but uncommitted script (git ls-files would count it), an untracked one and an
# ignored one (a working-tree count would count them).
lines tools/x/staged_test.sh 3
git -C "$repo" add tools/x/staged_test.sh
lines tools/x/untracked_test.sh 3
lines tools/x/build.log 3

out="$(bash "$script" --no-gh "$repo" 2>&1)"
status=$?
if [[ $status -ne 0 ]]; then
	echo "FAIL: snapshot exited $status"
	echo "$out" | tail -n 8
	exit 1
fi
echo "ok: snapshot exits 0"
if [[ "$out" == *"warning"* ]]; then
	echo "FAIL: output has a warning"
	fail=1
fi

# expect <label> <exact line>: the output has this exact line.
expect() {
	if grep -Fxq -- "$2" <<< "$out"; then
		echo "ok: $1"
	else
		echo "FAIL: $1: no line \"$2\""
		fail=1
	fi
}

# Lines: 1 in .gitignore, 10 + 1 + 4 + 2 scripts, 9 + 3 tests, 20 + 7 server, 5 + 6 + 2 + 1 tools, 7 docs, 8 skills,
# 9 workflows, 0 for the binary icon.png.
expect "scripts row counts .gd files only" '| `scripts/` (GDScript) | 2 | 12 |'
expect "tests row counts every file under tests/" '| `tests/` | 2 | 12 |'
expect "server/src row" '| `server/src/` | 1 | 20 |'
expect "server/test row" '| `server/test/` | 2 | 7 |'
expect "tools row counts committed files only" '| `tools/` | 4 | 14 |'
expect "docs row ignores the uncommitted edit" '| `docs/` | 1 | 7 |'
expect ".claude/skills row" '| `.claude/skills/` | 1 | 8 |'
expect "workflows row" '| `.github/workflows/` | 1 | 9 |'
expect "total leaves out addons, ignored and untracked files" '| All tracked files except `addons/` and lockfiles | 18 | 95 |'
expect "addons row" '| `addons/` (vendored, not in the total) | 1 | 100 |'
expect "lockfiles row" '| Lockfiles (`package-lock.json`, `*.lock`; not in the total) | 2 | 32 |'
expect "GUT count: func test_ at line start in tests/*.gd only" '| GUT test functions | 2 |'
expect "server count: it, it.skip and test in *.test.ts only" '| Server test cases | 3 |'
expect "tools scripts: committed .sh and .py only" '| Scripts under `tools/` (`.sh`, `.py`) | 3 |'
expect "tools self-tests: committed only" '| of which self-tests (`*_test.sh`) | 1 |'
expect "issues skipped with --no-gh" 'Skipped: gh not available, not signed in, or --no-gh.'
expect "commit line" "Commit $(git -C "$repo" rev-parse --short=7 HEAD) (2020-01-02). Method: \`tools/stats/snapshot.sh\` header. Files committed at HEAD only."

# Shape: the headings and table headers, in this order and nothing else starting with "#".
want_shape='# Repository snapshot
## Size by area
| Area | Files | Lines |
## Tests (declared in the sources, not run)
| Kind | Count |
## Tools
| Kind | Count |
## Open issues (live when the script runs, not at the commit)'
got_shape="$(grep -E '^(#|\| (Area|Kind|Label) \|)' <<< "$out")"
if [[ "$got_shape" == "$want_shape" ]]; then
	echo "ok: headings in order"
else
	echo "FAIL: headings differ:"
	diff <(echo "$want_shape") <(echo "$got_shape")
	fail=1
fi
if [[ "$(grep -c '^|' <<< "$out")" -eq 21 ]]; then
	echo "ok: 21 table lines"
else
	echo "FAIL: expected 21 table lines, got $(grep -c '^|' <<< "$out")"
	fail=1
fi
if [[ "$(bash "$script" --no-gh --title "Milestone 9" "$repo" 2>&1 | head -n 1)" == "# Repository snapshot: Milestone 9" ]]; then
	echo "ok: --title labels the heading"
else
	echo "FAIL: --title does not label the heading"
	fail=1
fi
if [[ "$(bash "$script" --no-gh "$repo" 2>&1)" == "$out" ]]; then
	echo "ok: a second run prints the same snapshot"
else
	echo "FAIL: a second run differs"
	fail=1
fi

# Issue counts with a fake gh on PATH (no network): the section says they are live and gives the run date (UTC).
mkdir -p "$tmp/bin"
printf '#!/usr/bin/env bash
echo 3
' > "$tmp/bin/gh"
chmod +x "$tmp/bin/gh"
before="$(date -u +%Y-%m-%d)"
gh_out="$(PATH="$tmp/bin:$PATH" bash "$script" "$repo" 2>&1)"
after="$(date -u +%Y-%m-%d)"
if grep -Fxq "Counted on $before (UTC)." <<< "$gh_out" || grep -Fxq "Counted on $after (UTC)." <<< "$gh_out"; then
	echo "ok: issue counts carry the run date (UTC)"
else
	echo "FAIL: no \"Counted on <today> (UTC).\" line"
	fail=1
fi
if grep -Fxq '| `review-item` | 3 |' <<< "$gh_out" && grep -Fxq '| `tracking` | 3 |' <<< "$gh_out"; then
	echo "ok: issue counts come from gh"
else
	echo "FAIL: issue count rows missing"
	fail=1
fi

# Arguments: options in any order, the repo dir anywhere; anything else is a usage error (exit 2).
if [[ "$(bash "$script" "$repo" --no-gh 2>&1)" == "$out" ]]; then
	echo "ok: options after the repo dir are read"
else
	echo "FAIL: options after the repo dir are ignored or misread"
	fail=1
fi
# usage_error <label> <args...>: the script exits 2 and prints the usage line on stderr.
usage_error() {
	local label="$1" err code
	shift
	err="$(bash "$script" "$@" 2>&1 > /dev/null)"
	code=$?
	if [[ $code -eq 2 && "$err" == usage:* ]]; then
		echo "ok: $label"
	else
		echo "FAIL: $label: exit $code, stderr \"$err\""
		fail=1
	fi
}
usage_error "unknown option is refused" --no-gh --bogus "$repo"
usage_error "unknown option after the repo dir is refused" "$repo" --bogus
usage_error "second repo dir is refused" --no-gh "$repo" "$repo"
usage_error "--title without a value is refused" --no-gh "$repo" --title

if [[ $fail -ne 0 ]]; then
	echo "snapshot self-test FAILED"
	exit 1
fi
echo "snapshot self-test passed"
