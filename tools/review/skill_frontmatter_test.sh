#!/usr/bin/env bash
# Checks that review sessions can call /review-pr with the Skill tool (#167): the skill's frontmatter must not set
# disable-model-invocation, and must keep the fork into the read-only pr-reviewer agent. Also checks that the
# auto-implement skill keeps its SESSION MODELS table complete and names no model id outside it (#179), and that the
# pr-reviewer agent stays on the Opus family (#360), that review-pr sets no `model:` (#361), and that the skills keep
# the CI wording (#372). Neither the table nor the agent may name a model version (#379). Also checks the checks
# themselves by feeding them broken copies, which must fail.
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
	if grep -Eq "^['\"]?disable-model-invocation['\"]? *:" <<< "$fm"; then echo "  sets disable-model-invocation"; return 1; fi
	# With `context: fork` a skill's `model:` is the subagent's per-invocation model and outranks the agent's pin (#361).
	if grep -Eq "^['\"]?model['\"]? *:" <<< "$fm"; then echo "  sets model, which would override the pr-reviewer pin"; return 1; fi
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
sed 's/^arguments: \[pr\]$/&\nmodel: claude-sonnet-5-5/' "$skill" > "$tmp/model.md"
grep -q '^model: claude-sonnet-5-5$' "$tmp/model.md" || { echo "FAIL: fixture model.md"; fail=1; }
expect "model set in the frontmatter" fail "$tmp/model.md"
# Valid YAML spellings of the same keys (spaces before the colon, quoted key) count too.
sed "s/^arguments: \[pr\]\$/&\nmodel : claude-sonnet-5-5/" "$skill" > "$tmp/spacemodel.md"
grep -q '^model : ' "$tmp/spacemodel.md" || { echo "FAIL: fixture spacemodel.md"; fail=1; }
expect "model key with a space before the colon" fail "$tmp/spacemodel.md"
sed "s/^arguments: \[pr\]\$/&\n'model': claude-sonnet-5-5/" "$skill" > "$tmp/quotedmodel.md"
grep -q "^'model': " "$tmp/quotedmodel.md" || { echo "FAIL: fixture quotedmodel.md"; fail=1; }
expect "quoted model key" fail "$tmp/quotedmodel.md"
sed 's/^arguments: \[pr\]$/&\n"disable-model-invocation" : true/' "$skill" > "$tmp/quoteddisable.md"
grep -q '^"disable-model-invocation" : ' "$tmp/quoteddisable.md" || { echo "FAIL: fixture quoteddisable.md"; fail=1; }
expect "quoted disable-model-invocation key with a space" fail "$tmp/quoteddisable.md"
printf '%s\nmodel: claude-sonnet-5-5\n' "$(cat "$skill")" > "$tmp/bodymodel.md"
expect "a model line in the prompt body only" pass "$tmp/bodymodel.md"
printf 'no frontmatter\n' > "$tmp/none.md"
expect "no frontmatter" fail "$tmp/none.md"

# --- auto-implement SESSION MODELS table (#179) ---
auto="$here/../../.claude/skills/auto-implement/SKILL.md"

# Prints the SESSION MODELS table rows: the "|" lines from the "SESSION MODELS." heading up to the first blank line
# after the table. mode "in" prints those rows, mode "out" prints every other line of the file. CRs are stripped.
models_table() { # models_table <in|out> <file>
	tr -d '\r' < "$2" | awk -v mode="$1" '
		/^SESSION MODELS\./ { s = 1 }
		s && /^\|/ { t = 1; if (mode == "in") print; next }
		s && t && /^$/ { s = 0; t = 0 }
		mode == "out" { print }'
}

# Returns 0 when the SESSION MODELS table has a family name or `inherit` for each role, and no model id or alias appears anywhere
# else in the file (including in other tables).
check_models() {
	local f="$1" role val
	for role in implementer 'code review' 'security review'; do
		val="$(models_table in "$f" | awk -F'|' -v r="$role" '
			{ k = $2; gsub(/^ +| +$/, "", k) }
			k == r { v = $3; gsub(/[ `]/, "", v); print v; exit }')"
		[[ -n "$val" ]] || { echo "  role '$role' missing from the table or its model is blank"; return 1; }
		# Only `inherit` or a lowercase family name is valid: a versioned id would go stale (#379).
		grep -Eq '^(inherit|opus|sonnet|haiku|fable)$' <<< "$val" ||
			{ echo "  role '$role' has an invalid model '$val'"; return 1; }
	done
	# A model id or alias (lowercase, as passed to start_session) may appear only in the table; steps, notes and other
	# tables point at it instead.
	if models_table out "$f" | grep -Eq 'claude-[a-z]+-[0-9]|\b(opus|sonnet|haiku|fable)\b'; then
		echo "  a model id or alias is named outside the SESSION MODELS table"; return 1
	fi
	return 0
}

expect_models() { # expect_models <description> <pass|fail> <file> [text the failure must give]
	local out
	if out="$(check_models "$3")"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$out" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got)$out"; fail=1; fi
}

expect_models "the real auto-implement skill" pass "$auto"
grep -q '^| implementer |' "$auto" || { echo "FAIL: fixture: no implementer row"; fail=1; }
sed '/^| security review |/d' "$auto" > "$tmp/norole.md"
expect_models "security review row removed" fail "$tmp/norole.md"
sed 's/^| code review | .*$/| code review |  |/' "$auto" > "$tmp/blank.md"
expect_models "blank model value" fail "$tmp/blank.md"
sed 's/^| implementer | .*$/| implementer | `` |/' "$auto" > "$tmp/empty.md"
expect_models "empty model value" fail "$tmp/empty.md"
sed 's/model per the implementer row of SESSION/model claude-sonnet-5-5 (SESSION/' "$auto" > "$tmp/named.md"
grep -q 'model claude-sonnet-5-5 (SESSION' "$tmp/named.md" || { echo "FAIL: fixture named.md"; fail=1; }
expect_models "a step names a model id" fail "$tmp/named.md"
sed 's/model per the implementer row of SESSION/model `sonnet` (SESSION/' "$auto" > "$tmp/alias.md"
grep -q 'model `sonnet` (SESSION' "$tmp/alias.md" || { echo "FAIL: fixture alias.md"; fail=1; }
expect_models "a step names a model alias" fail "$tmp/alias.md"
# An id in some other table (for example a REVIEW NOTE FORMAT example row) is not the SESSION MODELS table.
{ cat "$auto"; echo; echo '| other | `claude-opus-5-5` |'; } > "$tmp/othertable.md"
expect_models "a model id in another table" fail "$tmp/othertable.md"
# A role row moved out of the section no longer counts.
{ grep -v '^| security review |' "$auto"; echo; echo '| security review | `inherit` |'; } > "$tmp/moved.md"
expect_models "a role row moved out of the section" fail "$tmp/moved.md"
sed 's/^| code review | .*$/| code review | `TBD` |/' "$auto" > "$tmp/tbd.md"
expect_models "model value TBD" fail "$tmp/tbd.md"
sed 's/^| security review | .*$/| security review | `inheirt` |/' "$auto" > "$tmp/typo.md"
expect_models "misspelled inherit" fail "$tmp/typo.md"
for role in implementer 'code review' 'security review'; do
	sed "s/^| $role | .*\$/| $role | \`claude-sonnet-5-6\` |/" "$auto" > "$tmp/versioned.md"
	grep -q "^| $role | \`claude-sonnet-5-6\` |" "$tmp/versioned.md" || { echo "FAIL: fixture versioned.md"; fail=1; }
	expect_models "versioned id in the $role row" fail "$tmp/versioned.md" "role '$role' has an invalid model"
done

# --- pr-reviewer model pin (#360) ---
agent="$here/../../.claude/agents/pr-reviewer.md"

# Returns 0 when the agent's frontmatter has exactly one `model:` line, `model: opus`. Without it the forked reviewer
# would run on the review session's model; a versioned id would go stale (#379).
check_pin() {
	local val
	val="$(frontmatter "$1" | grep '^model:')"
	[[ -n "$val" ]] || { echo "  no model pin"; return 1; }
	[[ ! "$val" =~ ^model:\ *$ ]] || { echo "  model pin is blank"; return 1; }
	# The space after the colon is required: without it the frontmatter does not parse and the agent does not load.
	# A second `model:` line also fails here, as the match covers every `model:` line at once.
	[[ "$val" =~ ^model:\ +opus\ *$ ]] ||
		{ echo "  model pin is not one 'model: opus' line: '$val'"; return 1; }
	return 0
}

expect_pin() { # expect_pin <description> <pass|fail> <file> [text the failure must give]
	local out
	if out="$(check_pin "$3")"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$out" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got)$out"; fail=1; fi
}

expect_pin "the real pr-reviewer agent" pass "$agent"
sed '/^model:/d' "$agent" > "$tmp/nopin.md"
expect_pin "model pin removed" fail "$tmp/nopin.md"
sed 's/^model:.*$/model:/' "$agent" > "$tmp/blankpin.md"
tr -d '\r' < "$tmp/blankpin.md" | grep -qx 'model:' || { echo "FAIL: fixture blankpin.md"; fail=1; }
expect_pin "blank model pin" fail "$tmp/blankpin.md"
for val in claude-sonnet-5-5 sonnet inherit claude-opus-5-6 opus-5-6 opusx; do
	sed "s/^model:.*$/model: $val/" "$agent" > "$tmp/otherpin.md"
	grep -q "^model: $val" "$tmp/otherpin.md" || { echo "FAIL: fixture otherpin.md"; fail=1; }
	expect_pin "model pin $val" fail "$tmp/otherpin.md" "not one 'model: opus' line"
done
sed 's/^model: */model:/' "$agent" > "$tmp/nospace.md"
grep -q '^model:opus' "$tmp/nospace.md" || { echo "FAIL: fixture nospace.md"; fail=1; }
expect_pin "no space after model:" fail "$tmp/nospace.md" "not one 'model: opus' line"
sed '/^model:/a model: sonnet' "$agent" > "$tmp/twopins.md"
[[ "$(grep -c '^model:' "$tmp/twopins.md")" == 2 ]] || { echo "FAIL: fixture twopins.md"; fail=1; }
expect_pin "a second, Sonnet model line" fail "$tmp/twopins.md" "not one 'model: opus' line"
# A pin below the frontmatter is prompt text, not a setting.
printf '%s\nmodel: opus\n' "$(cat "$tmp/nopin.md")" > "$tmp/bodypin.md"
expect_pin "model pin in the prompt body only" fail "$tmp/bodypin.md" "no model pin"

# --- CI wording (#372): reviews trust CI, sessions watch it once ---
# Returns 0 when review-pr reads CI with one blocking watch and does not rerun the suites, and auto-implement tells the
# implementer to watch CI once and the master chat not to wait for it before the review.
check_ci_wording() { # check_ci_wording <review-pr file> <auto-implement file>
	grep -q 'gh pr checks \$pr --watch' "$1" || { echo "  review-pr has no 'gh pr checks \$pr --watch'"; return 1; }
	grep -q 'do NOT rerun' "$1" || { echo "  review-pr does not forbid rerunning the suites"; return 1; }
	grep -q 'tools/mutation/run.sh --since origin/main' "$1" || { echo "  review-pr drops the saved mutants"; return 1; }
	grep -q 'regression check stays' "$1" || { echo "  review-pr drops the security-control regression check"; return 1; }
	grep -q 'gh pr checks <pr> --watch' "$2" || { echo "  auto-implement brief has no 'gh pr checks <pr> --watch'"; return 1; }
	grep -q 'without asking the designer or waiting for CI' "$2" || { echo "  master chat still waits for CI"; return 1; }
	grep -q 'headRefOid,statusCheckRollup' "$1" || { echo "  review-pr does not compare the head commit"; return 1; }
	grep -q 'the CI result with the commit it ran on' "$2" || { echo "  auto-implement DONE: has no CI result with commit"; return 1; }
	grep -q 'Read CI once yourself' "$2" || { echo "  master chat has no single CI read"; return 1; }
	grep -q 'wait about 30 seconds' "$1" || { echo "  review-pr has no retry for 'no checks'"; return 1; }
	grep -q 'wait about 30 seconds' "$2" || { echo "  auto-implement brief has no retry for 'no checks'"; return 1; }
	return 0
}
expect_ci() { # expect_ci <description> <pass|fail> <review-pr file> <auto-implement file>
	local out
	if out="$(check_ci_wording "$3" "$4")"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got)$out"; fail=1; fi
}
expect_ci "the real skills' CI wording" pass "$skill" "$auto"
sed 's/do NOT rerun/rerun/' "$skill" > "$tmp/rerun.md"
expect_ci "reviewer reruns the suites" fail "$tmp/rerun.md" "$auto"
sed 's/gh pr checks \$pr --watch/gh pr checks $pr/' "$skill" > "$tmp/nowatch.md"
expect_ci "reviewer does not watch CI" fail "$tmp/nowatch.md" "$auto"
sed 's/run.sh --since origin\/main/run.sh/' "$skill" > "$tmp/nomut.md"
expect_ci "saved mutants dropped" fail "$tmp/nomut.md" "$auto"
sed 's/regression check stays/check goes/' "$skill" > "$tmp/nosec.md"
expect_ci "security-control regression check dropped" fail "$tmp/nosec.md" "$auto"
sed 's/gh pr checks <pr> --watch/gh pr checks <pr>/' "$auto" > "$tmp/nobrief.md"
expect_ci "implementer brief without the watch" fail "$skill" "$tmp/nobrief.md"
sed 's/without asking the designer or waiting for CI/after CI is green/' "$auto" > "$tmp/wait.md"
expect_ci "master chat waits for CI" fail "$skill" "$tmp/wait.md"
sed 's/headRefOid,statusCheckRollup/headRefOid/' "$skill" > "$tmp/nohead.md"
expect_ci "head commit not compared" fail "$tmp/nohead.md" "$auto"
sed 's/the CI result with the commit it ran on/CI status/' "$auto" > "$tmp/nodone.md"
expect_ci "DONE: without the CI commit" fail "$skill" "$tmp/nodone.md"
sed 's/Read CI once yourself/Ask about CI/' "$auto" > "$tmp/noread.md"
expect_ci "master chat does not read CI" fail "$skill" "$tmp/noread.md"
sed 's/wait about 30 seconds/wait/' "$skill" > "$tmp/noretry.md"
expect_ci "reviewer without the no-checks retry" fail "$tmp/noretry.md" "$auto"
sed 's/wait about 30 seconds/wait/' "$auto" > "$tmp/noretrybrief.md"
expect_ci "implementer brief without the no-checks retry" fail "$skill" "$tmp/noretrybrief.md"

exit $fail
