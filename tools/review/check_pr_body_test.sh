#!/usr/bin/env bash
# Self-test for tools/review/check_pr_body.sh: a good body passes, and each rule has a body that must fail.
# CHECK_SCRIPT overrides the script under test (used to prove the cases fail against a broken script).
# Exits 1 on any mismatch. Uses a throw-away directory that is removed on exit.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${CHECK_SCRIPT:-$here/check_pr_body.sh}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# check <label> <expected: pass|fail> <body file> [script args...]
check() {
	local label="$1" want="$2" body="$3" out got
	shift 3
	out="$(bash "$script" "$@" "$body" 2>&1)"
	got=$?
	if [[ "$want" == pass && $got -ne 0 ]] || [[ "$want" == fail && $got -eq 0 ]]; then
		echo "FAIL: $label: expected $want, exit was $got"
		echo "$out" | tail -n 8
		fail=1
	else
		echo "ok: $label"
	fi
}

cr=$'\r'

# body <file> <review section text>: writes a body with the review section between other sections.
body() {
	printf '## What changed\n- Something.\n\n## Review\n%s\n\n## Not verified\n- Nothing.\n' "$2" > "$1"
}

table_head='| # | Severity | Handling | Where | What | Outcome |
|---|----------|----------|-------|------|---------|'
good='### Code review (independent session, at abc1234)
**Verdict: all findings fixed.**
Outcome: 2 fixed, 1 deferred (#126), 0 dropped.

'"$table_head"'
| 1 | low | Fixed | a.md:1 | Wrong. | Corrected in 4f2a9c1. |
| 2 | low | Fixed | a.md:2 | Wrong. | Corrected in 4f2a9c2. |
| 3 | low | Deferred | a.md:3 | Wrong. | Tracked as #126 (designer). |

- **Ran:** lint.'
security='### Security review (independent session, at abc1234)
**Verdict: no findings.**

No findings.'

body "$tmp/good.md" "$good"
check "good body passes" pass "$tmp/good.md"
check "good body with a security block passes when security-sensitive" pass "$(body "$tmp/gs.md" "$good

$security"; echo "$tmp/gs.md")" --security-sensitive
body "$tmp/none.md" "$good"
printf '## What changed\n- Something.\n' > "$tmp/none.md"
check "no review section fails" fail "$tmp/none.md"
printf '## Review\n\nNo block here.\n' > "$tmp/empty.md"
check "review section without a block fails" fail "$tmp/empty.md"
body "$tmp/nyr.md" "Not yet reviewed (separate session)."
check "Not yet reviewed fails" fail "$tmp/nyr.md"
body "$tmp/nyr2.md" "$good

not yet reviewed"
check "Not yet reviewed fails case-insensitively next to a block" fail "$tmp/nyr2.md"
body "$tmp/open.md" "${good//| 3 | low | Deferred | a.md:3 | Wrong. | Tracked as #126 (designer). |/| 3 | low | Open | a.md:3 | Wrong. | |}"
check "an Open row fails (even when the summary matches the old rows)" fail "$tmp/open.md"
openrow="${good//| 3 | low | Deferred | a.md:3 | Wrong. | Tracked as #126 (designer). |/| 3 | low | Open | a.md:3 | Wrong. | |}"
body "$tmp/openok.md" "${openrow//Outcome: 2 fixed, 1 deferred (#126), 0 dropped./Outcome: 2 fixed, 0 deferred, 1 open, 0 dropped.}"
check "an Open row fails when the summary counts it" fail "$tmp/openok.md"
body "$tmp/count.md" "${good//Outcome: 2 fixed, 1 deferred (#126), 0 dropped./Outcome: 3 fixed, 0 deferred, 0 dropped.}"
check "summary that does not match the table fails" fail "$tmp/count.md"
body "$tmp/nosum.md" "${good//Outcome: 2 fixed, 1 deferred (#126), 0 dropped./}"
check "table without a summary line fails" fail "$tmp/nosum.md"
badrow="${good//| 2 | low | Fixed |/| 2 | low | Fixed in 4f2a9c2 |}"
body "$tmp/badh.md" "${badrow//Outcome: 2 fixed, 1 deferred/Outcome: 1 fixed, 1 deferred}"
check "a Handling value outside the closed set fails" fail "$tmp/badh.md"
check "security-sensitive without a security block fails" fail "$tmp/good.md" --security-sensitive
body "$tmp/nofind.md" "### Code review (independent session, at abc1234)
**Verdict: merge as is.**

No findings."
check "a block with no findings and no table passes" pass "$tmp/nofind.md"
# A rendered example with an Open row outside the review section must be ignored.
printf '%s\n\n## What the new review block looks like (rendered)\n\n### Code review (example)\n%s\n| 1 | low | Open | a.md:1 | Wrong. | |\nNot yet reviewed\n' \
	"$(cat "$tmp/good.md")" "$table_head" > "$tmp/example.md"
check "an example block outside the review section is ignored" pass "$tmp/example.md"
# Table edge cases: alignment colons in the separator, an indented row, and the phrase quoted in a finding.
body "$tmp/colons.md" "$good"
sed -i 's/^|---|.*/|:--|:-:|:---:|:---|---|:---:|/' "$tmp/colons.md"
check "separator row with alignment colons passes" pass "$tmp/colons.md"
body "$tmp/indent.md" "${openrow//Outcome: 2 fixed, 1 deferred (#126), 0 dropped./Outcome: 2 fixed, 0 deferred, 0 dropped.}"
sed -i 's/^| 3 | low | Open/  | 3 | low | Open/' "$tmp/indent.md"
check "an indented Open row fails" fail "$tmp/indent.md"
body "$tmp/quoted.md" "${good//Wrong. | Corrected in 4f2a9c1./The text "Not yet reviewed" was left in. | Corrected in 4f2a9c1.}"
check "the phrase quoted inside a table row passes" pass "$tmp/quoted.md"
body "$tmp/quoted2.md" "$good
- **Not verified:** a review that says Not yet reviewed in the middle of a sentence."
check "the phrase inside a sentence passes" pass "$tmp/quoted2.md"
body "$tmp/ph2.md" "**Not yet reviewed.**"
check "a bold placeholder line fails" fail "$tmp/ph2.md"
body "$tmp/ph3.md" "$good

  > Not yet reviewed (separate session)."
check "an indented quoted placeholder line next to a block fails" fail "$tmp/ph3.md"
# CRLF: the only place a carriage return matters is the exact placeholder line, which tolerates spaces and tabs
# but not a CR, so this case fails without the CR strip.
body "$tmp/crlf.md" "$good

Not yet reviewed"
sed -i "s/\$/$cr/" "$tmp/crlf.md"
check "CRLF line endings: a placeholder line is still caught" fail "$tmp/crlf.md"
body "$tmp/crlf2.md" "$good"
sed -i "s/\$/$cr/" "$tmp/crlf2.md"
check "CRLF line endings: a good body passes" pass "$tmp/crlf2.md"
# stdin
if bash "$script" < "$tmp/good.md" > /dev/null 2>&1; then echo "ok: reads stdin"; else echo "FAIL: stdin"; fail=1; fi

exit $fail
