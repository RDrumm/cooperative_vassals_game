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
# Broken tables (#159). GitHub ends a table at a line that does not start with "|" or at a blank line, and a raw CR
# inside a line is a line break to it, so the rows after it render as plain text while the raw lines still look fine.
# crs <file> <expected count>: guards that a fixture really holds the carriage returns the case is about.
crs() {
	local n
	n="$(tr -cd '\r' < "$1" | wc -c | tr -d ' ')"
	if [[ "$n" != "$2" ]]; then echo "FAIL: fixture $1 has $n carriage return(s), expected $2"; fail=1; fi
}
pcr="$(printf '\r')"
body "$tmp/crcell.md" "${good//Corrected in 4f2a9c1./Corrected${pcr} in 4f2a9c1.}"
crs "$tmp/crcell.md" 1
check "a raw CR inside a table cell fails" fail "$tmp/crcell.md"
body "$tmp/crtext.md" "$good
- **Not verified:** one${pcr}two."
crs "$tmp/crtext.md" 1
check "a raw CR inside a line outside the table fails" fail "$tmp/crtext.md"
# CRLF throughout is how GitHub stores a body edited in the browser and renders fine: a CR right before the line
# feed is allowed, a CR anywhere else in the line is not.
body "$tmp/crlf3.md" "$good"
sed -i "s/\$/$pcr/" "$tmp/crlf3.md"
crs "$tmp/crlf3.md" "$(wc -l < "$tmp/crlf3.md" | tr -d ' ')"
check "CRLF line endings throughout pass" pass "$tmp/crlf3.md"
body "$tmp/crlf4.md" "${good//Corrected in 4f2a9c1./Corrected${pcr} in 4f2a9c1.}"
sed -i "s/\$/$pcr/" "$tmp/crlf4.md"
crs "$tmp/crlf4.md" "$(($(wc -l < "$tmp/crlf4.md" | tr -d ' ') + 1))"
check "CRLF line endings with a CR inside a cell fail" fail "$tmp/crlf4.md"
body "$tmp/crcr.md" "$good"
sed -i "s/^| 1 .*/&$pcr$pcr/" "$tmp/crcr.md"
crs "$tmp/crcr.md" 2
check "two CRs before a line feed fail (the first is a line break)" fail "$tmp/crcr.md"
body "$tmp/split.md" "${good//Corrected in 4f2a9c2./Corrected
in 4f2a9c2.}"
check "a row split over two lines fails" fail "$tmp/split.md"
body "$tmp/split2.md" "${good//Corrected in 4f2a9c2. |/Corrected
| in 4f2a9c2. |}"
check "a row split over two lines that both start with a pipe fails" fail "$tmp/split2.md"
body "$tmp/blank.md" "${good//
| 3 |/

| 3 |}"
check "a blank line inside a table fails" fail "$tmp/blank.md"
body "$tmp/short.md" "${good//| a.md:2 | Wrong. |/| Wrong. |}"
check "a row with a missing cell fails" fail "$tmp/short.md"
body "$tmp/long.md" "${good//| a.md:2 | Wrong. |/| a.md:2 | Wrong. | Extra. |}"
check "a row with an extra cell fails" fail "$tmp/long.md"
body "$tmp/sep.md" "${good//|---|----------|/|---|}"
check "a separator row with fewer cells than the header fails" fail "$tmp/sep.md"
body "$tmp/esc.md" "${good//Wrong. | Corrected in 4f2a9c1./A \\| B and \`a \\| b\` were mixed up. | Corrected in 4f2a9c1.}"
check "an escaped pipe (also inside backticks) does not split a cell" pass "$tmp/esc.md"
body "$tmp/tick.md" "${good//Wrong. | Corrected in 4f2a9c1./\`a | b\` was wrong. | Corrected in 4f2a9c1.}"
check "an unescaped pipe inside backticks splits the cell, as on GitHub, and fails" fail "$tmp/tick.md"
body "$tmp/notrail.md" "${good//Corrected in 4f2a9c1. |/Corrected in 4f2a9c1.}"
check "a row without the closing pipe passes" pass "$tmp/notrail.md"
body "$tmp/head.md" "$good"
sed -i 's/^- \*\*Ran:\*\* lint\.$/### Security review (independent session, at abc1234)\n**Verdict: no findings.**\n\nNo findings./' "$tmp/head.md"
sed -i '/^| 3 /{n;d}' "$tmp/head.md"
check "a heading right after a table ends it" pass "$tmp/head.md"
# after_table <file> <line>: the good body with <line> in place of the blank line after the table's last row.
after_table() {
	local l prev=""
	body "$1.in" "$good"
	while IFS= read -r l; do
		if [[ "$prev" == "| 3 |"* && -z "$l" ]]; then l="$2"; fi
		printf '%s\n' "$l"
		prev="$l"
	done < "$1.in" > "$1"
	grep -qxF -- "$2" "$1" || { echo "FAIL: fixture $1 lacks the line $2"; fail=1; }
}
# GitHub ends a table cleanly at the start of another block, with no blank line needed.
i=0
for start in '- item' '* item' '+ item' '1. item' '1) item' '> quote' '```' '~~~' '---' '***' '___' '# Heading'; do
	i=$((i + 1))
	after_table "$tmp/blk$i.md" "$start"
	check "a block start right after a table ends it: $start" pass "$tmp/blk$i.md"
done
after_table "$tmp/plain.md" "Plain text."
check "plain text right after a table fails (GitHub makes it a junk row)" fail "$tmp/plain.md"
after_table "$tmp/tag.md" "#tag is not a heading"
check "a hash with no space after a table is plain text and fails" fail "$tmp/tag.md"
# Only a backslash-pipe pair is an escape: in "\\|" the pipe stays in its cell on GitHub.
body "$tmp/dbl.in" "$good"
printf -v dbl '| 1 | low | Fixed | a.md:1 | A %s B. | Corrected in 4f2a9c1. |' '\\|'
while IFS= read -r l; do
	if [[ "$l" == "| 1 |"* ]]; then l="$dbl"; fi
	printf '%s\n' "$l"
done < "$tmp/dbl.in" > "$tmp/dbl.md"
grep -qF 'A \\| B.' "$tmp/dbl.md" || { echo "FAIL: fixture dbl.md lacks a double backslash"; fail=1; }
check "a double backslash before a pipe keeps the pipe in its cell" pass "$tmp/dbl.md"
# The template in the skill is a real example; with its Open row settled it must pass.
skill="$here/../../.claude/skills/auto-implement/SKILL.md"
awk '/Copy this template/ {t = 1; next} t && /^```markdown/ {p = 1; next} p && /^```/ {exit} p' "$skill" > "$tmp/tpl.txt"
if ! grep -q '^| 2 | low | Open |' "$tmp/tpl.txt"; then echo "FAIL: skill template not found or changed"; fail=1; fi
tpl="$(sed -e 's/^| 2 | low | Open |\(.*\)| |$/| 2 | low | Fixed |\1| Test added. |/' \
	-e 's/^Outcome: 1 fixed, 1 deferred (#126), 1 open, 0 dropped\.$/Outcome: 2 fixed, 1 deferred (#126), 0 dropped./' "$tmp/tpl.txt")"
body "$tmp/tpl.md" "$tpl"
check "the skill's template (Open row settled) passes" pass "$tmp/tpl.md"

# stdin
if bash "$script" < "$tmp/good.md" > /dev/null 2>&1; then echo "ok: reads stdin"; else echo "FAIL: stdin"; fail=1; fi

exit $fail
