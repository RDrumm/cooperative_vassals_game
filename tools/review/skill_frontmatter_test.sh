#!/usr/bin/env bash
# Checks that review sessions can call /review-pr with the Skill tool (#167): the skill's frontmatter must not set
# disable-model-invocation, and must keep the fork into the read-only pr-reviewer agent. Also checks the check itself
# by feeding it broken copies, which must fail.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
skill="$here/../../.claude/skills/review-pr/SKILL.md"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# Prints the frontmatter (the lines between the first two "---" lines) of a file, CRs stripped.
frontmatter() {
	tr -d '\r' < "$1" | awk 'NR == 1 && $0 == "---" {f = 1; next} f && $0 == "---" {exit} f'
}

# Returns 0 when the file's frontmatter is what review sessions need.
check_skill() {
	local fm
	fm="$(frontmatter "$1")"
	[[ -n "$fm" ]] || { echo "  no frontmatter"; return 1; }
	if grep -q '^disable-model-invocation:' <<< "$fm"; then echo "  sets disable-model-invocation"; return 1; fi
	local line
	for line in 'name: review-pr' 'context: fork' 'agent: pr-reviewer' 'background: false'; do
		grep -qx "$line" <<< "$fm" || { echo "  missing '$line'"; return 1; }
	done
	return 0
}

expect() { # expect <description> <pass|fail> <file>
	local out
	if out="$(check_skill "$3")"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got)$out"; fail=1; fi
}

expect "the real review-pr skill" pass "$skill"
sed 's/^arguments: \[pr\]$/&\ndisable-model-invocation: true/' "$skill" > "$tmp/disabled.md"
grep -q '^disable-model-invocation: true$' "$tmp/disabled.md" || { echo "FAIL: fixture disabled.md"; fail=1; }
expect "disable-model-invocation set" fail "$tmp/disabled.md"
sed '/^agent: pr-reviewer$/d' "$skill" > "$tmp/noagent.md"
expect "agent line removed" fail "$tmp/noagent.md"
sed 's/^context: fork$/context: inline/' "$skill" > "$tmp/nofork.md"
expect "not forked" fail "$tmp/nofork.md"
sed 's/^background: false$/background: true/' "$skill" > "$tmp/bg.md"
expect "runs in the background" fail "$tmp/bg.md"
# A disable line below the frontmatter is prompt text, not a setting.
printf '%s\ndisable-model-invocation: true\n' "$(cat "$skill")" > "$tmp/body.md"
expect "the words in the prompt body only" pass "$tmp/body.md"
printf 'no frontmatter\n' > "$tmp/none.md"
expect "no frontmatter" fail "$tmp/none.md"

exit $fail
