#!/usr/bin/env bash
# Checks that orchestrator sessions can call /review-pr with the Skill tool (#167): the skill's frontmatter must not set
# disable-model-invocation, and must keep the fork into the read-only pr-reviewer agent. Also checks that the
# auto-implement skill keeps its SESSION MODELS table complete and names no model id outside it (#179), and that the
# pr-reviewer agent stays on the Opus family (#360), that review-pr sets no `model:` (#361), and that the skills keep
# the CI wording (#372). Neither the table nor the agent may name a model version (#379). Checks the orchestrator
# session of auto-implement and review-pr's limits on what it runs (#411), that a fix round is pushed once (#422), and
# the security review of a security-sensitive issue, which stays on the Opus family (#433), and that an orchestrator
# chat ends with the app's Archive button (#514). Checks the token savings (#535): the implementer agent and its short tool
# list, the short queue file, and the separate server and client implementers. Checks that a second implementer takes over
# a branch in its own worktree, after the branch is freed (#581). Checks the steps for an issue that changes the screen
# (#601): screen questions, mock-ups before code, the designer's look before the review, and the rule in AGENTS.md.
# Also checks the checks themselves by feeding them broken copies, which must fail.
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

# Returns 0 when the file's frontmatter is what orchestrator sessions need.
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

# Returns 0 when the SESSION MODELS table has a family name or `inherit` for each role, the security review names the
# Opus family, and no model id or alias appears anywhere else in the file (including in other tables).
check_models() {
	local f="$1" role val
	for role in orchestrator implementer 'security review'; do
		val="$(models_table in "$f" | awk -F'|' -v r="$role" '
			{ k = $2; gsub(/^ +| +$/, "", k) }
			k == r { v = $3; gsub(/[ `]/, "", v); print v; exit }')"
		[[ -n "$val" ]] || { echo "  role '$role' missing from the table or its model is blank"; return 1; }
		# Only `inherit` or a lowercase family name is valid: a versioned id would go stale (#379).
		grep -Eq '^(inherit|opus|sonnet|haiku|fable)$' <<< "$val" ||
			{ echo "  role '$role' has an invalid model '$val'"; return 1; }
		# The orchestrator runs on a cheaper family, so `inherit` or that family would weaken this review (#433).
		[[ "$role" != 'security review' || "$val" == opus ]] ||
			{ echo "  the security review must be on the opus family, not '$val'"; return 1; }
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
sed '/^| orchestrator |/d' "$auto" > "$tmp/noorch.md"
expect_models "orchestrator row removed" fail "$tmp/noorch.md" "role 'orchestrator' missing"
sed 's/^| implementer | .*$/| implementer |  |/' "$auto" > "$tmp/blank.md"
expect_models "blank model value" fail "$tmp/blank.md"
sed 's/^| orchestrator | .*$/| orchestrator | `` |/' "$auto" > "$tmp/empty.md"
expect_models "empty model value" fail "$tmp/empty.md"
sed 's/per the implementer row of SESSION/claude-sonnet-5-5 (SESSION/' "$auto" > "$tmp/named.md"
grep -q 'claude-sonnet-5-5 (SESSION' "$tmp/named.md" || { echo "FAIL: fixture named.md"; fail=1; }
expect_models "a step names a model id" fail "$tmp/named.md"
sed 's/per the implementer row of SESSION/`sonnet` (SESSION/' "$auto" > "$tmp/alias.md"
grep -q '`sonnet` (SESSION' "$tmp/alias.md" || { echo "FAIL: fixture alias.md"; fail=1; }
expect_models "a step names a model alias" fail "$tmp/alias.md"
# An id in some other table (for example a REVIEW NOTE FORMAT example row) is not the SESSION MODELS table.
{ cat "$auto"; echo; echo '| other | `claude-opus-5-5` |'; } > "$tmp/othertable.md"
expect_models "a model id in another table" fail "$tmp/othertable.md"
# A role row moved out of the section no longer counts.
{ grep -v '^| security review |' "$auto"; echo; echo '| security review | `opus` |'; } > "$tmp/moved.md"
expect_models "a role row moved out of the section" fail "$tmp/moved.md"
sed 's/^| implementer | .*$/| implementer | `TBD` |/' "$auto" > "$tmp/tbd.md"
expect_models "model value TBD" fail "$tmp/tbd.md"
sed 's/^| security review | .*$/| security review | `inheirt` |/' "$auto" > "$tmp/typo.md"
expect_models "misspelled inherit" fail "$tmp/typo.md"
for val in inherit sonnet haiku fable; do
	sed "s/^| security review | .*\$/| security review | \`$val\` |/" "$auto" > "$tmp/weak.md"
	grep -q "^| security review | \`$val\` |" "$tmp/weak.md" || { echo "FAIL: fixture weak.md"; fail=1; }
	expect_models "security review on $val" fail "$tmp/weak.md" "must be on the opus family"
done
for role in orchestrator implementer 'security review'; do
	sed "s/^| $role | .*\$/| $role | \`claude-sonnet-5-6\` |/" "$auto" > "$tmp/versioned.md"
	grep -q "^| $role | \`claude-sonnet-5-6\` |" "$tmp/versioned.md" || { echo "FAIL: fixture versioned.md"; fail=1; }
	expect_models "versioned id in the $role row" fail "$tmp/versioned.md" "role '$role' has an invalid model"
done

# --- pr-reviewer model pin (#360) ---
agent="$here/../../.claude/agents/pr-reviewer.md"

# Returns 0 when the agent's frontmatter has exactly one `model:` line, `model: opus`. Without it the forked reviewer
# would run on the orchestrator's model; a versioned id would go stale (#379).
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
# implementer not to wait for CI, to watch it once after fixes, and the orchestrator not to wait for it before the review.
check_ci_wording() { # check_ci_wording <review-pr file> <auto-implement file>
	grep -q 'gh pr checks \$pr --watch' "$1" || { echo "  review-pr has no 'gh pr checks \$pr --watch'"; return 1; }
	grep -q 'do NOT rerun' "$1" || { echo "  review-pr does not forbid rerunning the suites"; return 1; }
	grep -q 'tools/mutation/run.sh --since origin/main' "$1" || { echo "  review-pr drops the saved mutants"; return 1; }
	grep -q 'regression check stays' "$1" || { echo "  review-pr drops the security-control regression check"; return 1; }
	grep -q 'gh pr checks <pr> --watch' "$2" || { echo "  auto-implement has no 'gh pr checks <pr> --watch'"; return 1; }
	grep -q 'without waiting for CI' "$2" || { echo "  the review waits for CI"; return 1; }
	grep -q 'headRefOid,statusCheckRollup' "$1" || { echo "  review-pr does not compare the head commit"; return 1; }
	grep -q 'Do not wait for CI' "$2" || { echo "  auto-implement brief waits for CI"; return 1; }
	grep -q 'reports the result with the commit' "$2" || { echo "  no CI result with commit after fixes"; return 1; }
	grep -q 'Read CI once yourself' "$2" || { echo "  no single CI read before ready"; return 1; }
	grep -q 'wait about 30 seconds' "$1" || { echo "  review-pr has no retry for 'no checks'"; return 1; }
	grep -q 'wait about 30 seconds' "$2" || { echo "  auto-implement fix step has no retry for 'no checks'"; return 1; }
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
expect_ci "fix step without the watch" fail "$skill" "$tmp/nobrief.md"
sed 's/without waiting for CI/after CI is green/' "$auto" > "$tmp/wait.md"
expect_ci "review waits for CI" fail "$skill" "$tmp/wait.md"
sed 's/headRefOid,statusCheckRollup/headRefOid/' "$skill" > "$tmp/nohead.md"
expect_ci "head commit not compared" fail "$tmp/nohead.md" "$auto"
sed 's/reports the result with the commit/reports back/' "$auto" > "$tmp/nodone.md"
expect_ci "fix report without the CI commit" fail "$skill" "$tmp/nodone.md"
sed 's/Read CI once yourself/Ask about CI/' "$auto" > "$tmp/noread.md"
expect_ci "CI not read before ready" fail "$skill" "$tmp/noread.md"
sed 's/wait about 30 seconds/wait/' "$skill" > "$tmp/noretry.md"
expect_ci "reviewer without the no-checks retry" fail "$tmp/noretry.md" "$auto"
sed 's/wait about 30 seconds/wait/' "$auto" > "$tmp/noretrybrief.md"
expect_ci "fix step without the no-checks retry" fail "$skill" "$tmp/noretrybrief.md"
sed 's/Do not wait for CI/Wait for CI/' "$auto" > "$tmp/waitbrief.md"
expect_ci "implementer brief waits for CI" fail "$skill" "$tmp/waitbrief.md"

# --- the orchestrator session, the security review and the limits on a review (#411, #433) ---
# Each rule is "<where>~<text that must be there>". <where> is a part of auto-implement or `review` (review-pr).
# Matching is on the text with line breaks and repeated spaces folded to one space, so rewrapping does not matter.
rules=(
	'SHARED RULES~never offer "accept all"'
	'SHARED RULES~One item at a time'
	'SHARED RULES~At most 8 test processes at once in one issue'
	'SHARED RULES~Do not raise `--jobs`'
	'SHARED RULES~No full server suite locally'
	# Security-control work (#433 moved it here from the removed second route).
	'SHARED RULES~APPROACH NOTE FIRST. Before writing any code'
	'SHARED RULES~NEVER WEAKEN. Everything the old version flagged or refused must still be flagged or refused'
	'SHARED RULES~regression cases for the old behaviour exist and would fail if the old behaviour were weakened'
	'SHARED RULES~a high-severity finding is never grouped'
	'SHARED RULES~the orchestrator checks for such work that the approach note was answered'
	# The Archive button at the end of an orchestrator chat (#514).
	'ORCHESTRATOR~always ends with the app'\''s Archive button once its work is really over, and never shows it earlier'
	'ORCHESTRATOR~finished: the PR is merged, the issue is closed, your worktrees are removed or reported'
	'ORCHESTRATOR~every session that waited for you has been sent `GO`'
	'ORCHESTRATOR~the queue move of "The queue file" has run or its refusal is reported'
	'ORCHESTRATOR~stopped for good without finishing: after you have reported what you leave'
	'ORCHESTRATOR~While you wait (for an answer, the merge, CI or a subagent) the work is not over'
	'ORCHESTRATOR~call `mcp__ccd_turn__wrap_up`'
	'ORCHESTRATOR~with its `archive` app action as the only button and one short question'
	'ORCHESTRATOR~A session whose `GO` send failed counts once you have told the designer and asked them to type `GO` in that chat'
	'ORCHESTRATOR~A stop the designer can still resolve is not for good'
	'ORCHESTRATOR~Ask only once for each ending, never twice for the same one'
	'ORCHESTRATOR~If work resumed after the button, show it again at the next real end'
	'ORCHESTRATOR~still shows them, without `--force`. Then see "The Archive button"'
	'ORCHESTRATOR~were waiting for you and send no `GO`. Then see "The Archive button"'
	'ORCHESTRATOR~Add no status line or other wording about it'
	'ORCHESTRATOR~Only if the app does not offer the button, say in one line that the chat can be archived'
	'ORCHESTRATOR~`use_worktree` false, name `orch-<N>`'
	'ORCHESTRATOR~mcp__ccd_session_mgmt__detach_session'
	'ORCHESTRATOR~You relay nothing after that'
	'ORCHESTRATOR~Never call `start_session`'
	'ORCHESTRATOR~`isolation: worktree`'
	# The implementer agent with a short tool list (#535).
	'ORCHESTRATOR~Start the implementer: Agent, `implementer` (`.claude/agents/implementer.md`'
	'ORCHESTRATOR~`isolation: worktree`, `model` per the implementer row of SESSION MODELS'
	'ORCHESTRATOR~never use another agent instead'
	# The short queue file (#535).
	'ORCHESTRATOR~never reads the whole file, only the parts it needs'
	'ORCHESTRATOR~the orchestrator lines for the ids it must message'
	'ORCHESTRATOR~`auto-implement-queue-archive.md`, next to the queue file, gets their lines'
	'ORCHESTRATOR~each orchestrator, once its PR is merged, its issue closed and its `GO` messages sent'
	'ORCHESTRATOR~bash tools/queue/archive_queue.sh <q>'
	'ORCHESTRATOR~no line of an unfinished issue and no `WAITING` line, the line of a waiting session, is ever moved'
	'ORCHESTRATOR~It keeps lines that other sessions append during the move'
	'ORCHESTRATOR~Never move, trim or rewrite the file by hand'
	'ORCHESTRATOR~do not run it again and do not delete that file'
	'ORCHESTRATOR~the short file still holds everything about unfinished issues and waiting sessions'
	# Server and client by separate implementers (#535).
	'STARTING~when its Musts need both a server change to the database or messages and a new or reworked screen or client command'
	'STARTING~Every other issue gets one implementer'
	'STARTING~before the run starts, from the issue; do not guess about size'
	'ORCHESTRATOR~Do the server part only'
	'ORCHESTRATOR~Run lint and the targeted tests.'
	'ORCHESTRATOR~the results of lint and the targeted tests'
	# A second implementer takes the branch over in its own worktree (#581).
	'ORCHESTRATOR~Commit and push all of it, then free the branch in your worktree with `git switch --detach`'
	'ORCHESTRATOR~Open no PR, and end with a message that begins `HANDOVER:`'
	'ORCHESTRATOR~The handover holds: the branch and the pushed commit'
	'ORCHESTRATOR~On `HANDOVER:`, free the branch as under "Handing a branch on"'
	'ORCHESTRATOR~Before another implementer takes over a branch (on `HANDOVER:`, or to replace one), free it'
	'ORCHESTRATOR~If the folder exists, on the branch or detached, run plain `git -C <folder> status`'
	'ORCHESTRATOR~Finish or abort a rebase it reports'
	'ORCHESTRATOR~Anything but the untracked `KEEP-WORKTREE` is unfinished work'
	'ORCHESTRATOR~commit it (files by name, never `KEEP-WORKTREE`) on the branch (switch to it first if detached) and push'
	'ORCHESTRATOR~Then `git -C <folder> switch --detach`'
	'ORCHESTRATOR~run `git worktree unlock <folder>` if it is locked, then `git worktree prune`'
	'ORCHESTRATOR~Check that the branch is pushed'
	'ORCHESTRATOR~If the folder is gone, you cannot push (the hook refuses it from the main folder): tell the new implementer to push the branch first'
	'ORCHESTRATOR~Check too that `git worktree list` shows it nowhere'
	'ORCHESTRATOR~free the branch as under "Handing a branch on", then start a new one'
	'ORCHESTRATOR~Work only in your own worktree: run `git fetch origin`, then `git switch <branch>`'
	'ORCHESTRATOR~Name no other folder in the brief'
	'ORCHESTRATOR~if the old worktree is gone, also that only committed work is carried over'
	'ORCHESTRATOR~the message formats the client reads; what is left; every designer answer that still matters'
	'ORCHESTRATOR~start a fresh implementer as in step 2 of "The run"'
	'ORCHESTRATOR~The same branch and the same PR hold both parts'
	'ORCHESTRATOR~Review fixes and red CI go to the client implementer'
	'ORCHESTRATOR~in a split run the client implementer gets the whole round'
	'ORCHESTRATOR~A lost implementer is replaced for the same part'
	'ORCHESTRATOR~invoke the `review-pr` skill with the Skill tool'
	'ORCHESTRATOR~and the HEAVY RUNS rules'
	'ORCHESTRATOR~Never change its findings or severities'
	'ORCHESTRATOR~### Code review (forked pr-reviewer subagent, at <commit>)'
	'ORCHESTRATOR~to the same implementer with `SendMessage`'
	'ORCHESTRATOR~without waiting for CI'
	'ORCHESTRATOR~Read CI once yourself'
	'ORCHESTRATOR~Nothing is ready for merge on red or pending CI'
	'ORCHESTRATOR~WHO SENDS GO: the orchestrator of the issue being waited FOR'
	'ORCHESTRATOR~WAITING #<issue> local_<id> | after #<other> is <ready | merged>'
	'ORCHESTRATOR~Ask the designer about every finding you would defer or drop'
	'ORCHESTRATOR~Never merge and never enable auto-merge'
	'ORCHESTRATOR~A fix round is pushed once'
	'ORCHESTRATOR~Collect every finding to fix, the designer'\''s answers and any CI failure you already know of first'
	'ORCHESTRATOR~Tell it to make every fix first and then push once'
	'ORCHESTRATOR~A failed CI run may still need another push'
	# The worktree the implementer works in (#433).
	'ORCHESTRATOR~Nobody removes that worktree while the run needs it'
	'ORCHESTRATOR~As your first action in your worktree, create an untracked file `KEEP-WORKTREE`'
	'ORCHESTRATOR~Stage files by name, never with `git add -A`'
	'ORCHESTRATOR~Also remove the security reviewer'\''s and the finding check'\''s worktrees'
	'ORCHESTRATOR~the brief carries every question already answered, with the approved approach note'
	'ORCHESTRATOR~Remove when: the Agent tool keeps the isolation worktree'
	# The security review and its finding check (#433).
	'ORCHESTRATOR~"security-control work: yes/no" as the designer confirmed it'
	'ORCHESTRATOR~for a `security-sensitive` issue only: run it as under "Security review"'
	'ORCHESTRATOR~`isolation: worktree` (so it is separate from the code review'
	'ORCHESTRATOR~`model` per the security review row of SESSION MODELS. Its brief'
	'ORCHESTRATOR~Start your report with the model you run on and the commit you reviewed'
	'ORCHESTRATOR~Invoke the built-in `security-review` skill with the Skill tool'
	'ORCHESTRATOR~change no code, push nothing and post nothing'
	'ORCHESTRATOR~Never review by hand instead'
	'ORCHESTRATOR~stop the run and tell the designer; nobody reviews by hand instead'
	'ORCHESTRATOR~does not name the family of the security review row as its model, stop'
	'ORCHESTRATOR~leaves out some kinds of finding on purpose'
	'ORCHESTRATOR~Also check what the PR leaves behind'
	'ORCHESTRATOR~Points 3 (for security-control work only) and 4 of "SECURITY-CONTROL WORK", quoted in full'
	'ORCHESTRATOR~With no findings, skip this'
	'ORCHESTRATOR~start a fresh Agent, `general-purpose`, `isolation: worktree`, `model` per the security review row'
	'ORCHESTRATOR~A doubted finding is never removed silently'
	'ORCHESTRATOR~Its answer starts with the model it runs on and the commit it checked'
	'ORCHESTRATOR~stop and tell the designer, as for the security reviewer'
	'ORCHESTRATOR~Wait for both reviews'
	'ORCHESTRATOR~For a `security-sensitive` issue the security review block must exist'
	'ORCHESTRATOR~with `--security-sensitive` for such an issue'
	# An issue that changes the screen (#601): screen questions, mock-ups before code, the designer's look.
	'SHARED RULES~where something goes and how it looks is decided by the mock-up step'
	'ORCHESTRATOR~If the issue changes the screen, do "Screen changes" below before step 2'
	'ORCHESTRATOR~ask the designer before starting whether it needs mock-ups, with your recommendation'
	'ORCHESTRATOR~something new appears on screen (button, panel, notice, map mark) or something moves or works differently'
	'ORCHESTRATOR~skipped only when it stays in place and behaves the same: wording, spacing, colour, icon art'
	'ORCHESTRATOR~no implementer starts (a server one included) until the choice is recorded'
	'ORCHESTRATOR~when the player needs this, what they do next, where they would look for it, and how much it should draw attention'
	'ORCHESTRATOR~skip what the issue already answers'
	'ORCHESTRATOR~You never draw: start a separate subagent'
	'ORCHESTRATOR~take a real phone-size picture of the game'\''s screen and draw 2 or 3 mock-ups over it'
	'ORCHESTRATOR~The designer chooses one or asks for another try'
	'ORCHESTRATOR~Before any code is written, record on the issue as a comment the choice, and what was dropped with the reason'
	'ORCHESTRATOR~Every implementer brief from then on has the choice and the mock-up'\''s file path'
	'ORCHESTRATOR~save real pictures of the built screen'
	'ORCHESTRATOR~start no review (code or security) until the designer approves'
	'ORCHESTRATOR~Changes they ask for go to the same implementer first, then new pictures'
	'ORCHESTRATOR~with mock-ups, only once the designer approved the built screen'
	'ORCHESTRATOR~With mock-ups ("Screen changes"), they come before the server implementer'
	'ORCHESTRATOR~beside the chosen mock-up in one image'
	'ORCHESTRATOR~After step 4 of "The run", show it with `SendUserFile`'
	'ORCHESTRATOR~Each further try is a fresh mock-up subagent with the same brief plus the earlier pictures'\'' paths'
	'ORCHESTRATOR~Create `mockups/<N>/` next to the queue file first'
	'ORCHESTRATOR~if writing there is refused, save the pictures untracked in your own worktree'
	'ORCHESTRATOR~Do the same for mock-up subagents'\'' worktrees still listed'
	'SHARED RULES~So is having to place something new, or move something, when your brief has no mock-up'
	'ORCHESTRATOR~If a fix round changes what they approved on screen, they get a new picture and approve it before "ready for merge"'
	'review~MUTANT RUNS. A review makes these and no others'
	'review~does NOT run the whole saved list'
	'review~does NOT sweep the diff with new mutants'
	'review~at most 8 test processes at once'
	'review~do not raise `--jobs`'
	'review~Never switch the branch of the folder you start in'
	'review~$ARGUMENTS'
	'review~Run a slow script once per change you are testing, save its output to a file'
	'review~do not run it again unchanged'
	'review~The exception is a self-test script that the PR itself changes: run it once here too'
)
# Removed text that must not come back: the second route (separate sessions relayed by the master chat, #433) and others.
retired=(
	'ROUTE B'
	'Route B'
	'secreview-'
	'impl-$issue'
	'never in a queue'
	'refuse a `security-sensitive`'
	'| code review |'
	# The line the Archive button rule replaced (#514).
	'Do not suggest archiving sessions'
	# Implementers started with every tool (#535).
	'Start the implementer: Agent, `general-purpose`'
	# A replacement sent into the old implementer's worktree, where it is refused git (#581).
	'work in that folder'
	'shows a folder that has it'
)

# The checks below start no program: files are read and folded by bash itself.

# Sets text[part] to the folded text of each top-level part of auto-implement ("# <name> ..." up to the next "# ").
declare -A text
load_parts() { # load_parts <auto-implement file>
	local lines line name=""
	local -A raw=()
	mapfile -t lines < "$1"
	for line in "${lines[@]}"; do
		line="${line%$'\r'}"
		case "$line" in
			'# SHARED RULES'*) name='SHARED RULES' ;;
			'# STARTING '*) name='STARTING' ;;
			'# ORCHESTRATOR SESSION'*) name='ORCHESTRATOR' ;;
			'# '*) name="" ;;
		esac
		[[ -z "$name" ]] || raw[$name]+="$line "
	done
	text=()
	for name in "${!raw[@]}"; do fold "${raw[$name]}"; text[$name]="$folded_text"; done
}

# Sets folded_text to the argument with line breaks and repeated blanks folded to one space.
# Splits into words and joins them again: no program and no `read`, which is slow on long text.
fold() { # fold <text>
	local words IFS=$' \t\r\n'
	set -f
	words=($1)
	set +f
	IFS=' '
	folded_text="${words[*]}"
}

# Sets folded_text to a whole file, folded.
fold_file() { # fold_file <file>
	local lines
	mapfile -t lines < "$1"
	fold "${lines[*]}"
}

# Returns 0 when every rule holds and no retired text is left; otherwise sets `why`.
check_routes() { # check_routes <review-pr file> <auto-implement file>
	local rule where want whole
	load_parts "$2"
	fold_file "$1"; text[review]="$folded_text"
	why=""
	for rule in "${rules[@]}"; do
		where="${rule%%~*}" want="${rule#*~}"
		[[ -n "${text[$where]:-}" ]] || { why="no part '$where'"; return 1; }
		[[ "${text[$where]}" == *"$want"* ]] || { why="$where lacks '$want'"; return 1; }
	done
	fold_file "$2"; whole="$folded_text"
	for want in "${retired[@]}"; do
		[[ "$whole" != *"$want"* ]] || { why="auto-implement has the retired text '$want'"; return 1; }
	done
	return 0
}

expect_routes() { # expect_routes <description> <pass|fail> <review-pr file> <auto-implement file> [text of the failure]
	if check_routes "$3" "$4"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$why" == *"${5:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got) $why"; fail=1; fi
}

expect_routes "the real skills' rules and limits" pass "$skill" "$auto"
# One broken copy per rule: the text is taken out of its own part (or review-pr) only, and the check must name it.
# Each part is folded to one line, so a rule whose text is wrapped can be removed too. That is done once per part:
# `folded` is the part itself and `others` the rest of auto-implement, unchanged.
declare -A folded others
fold_file "$skill"; folded[review]="$folded_text"
load_parts "$auto"
mapfile -t auto_lines < "$auto"
for where in 'SHARED RULES' 'STARTING' 'ORCHESTRATOR'; do
	folded[$where]="${text[$where]}"
	rest="" inside=0
	for line in "${auto_lines[@]}"; do
		line="${line%$'\r'}"
		[[ "$line" != '# '* ]] || { inside=0; [[ "$line" != "# $where"* ]] || inside=1; }
		((inside)) || rest+="$line"$'\n'
	done
	others[$where]="$rest"
done
for rule in "${rules[@]}"; do
	where="${rule%%~*}" want="${rule#*~}"
	body="${folded[$where]}"
	if [[ "$where" == review ]]; then
		printf '%s\n' "${body//"$want"/}" > "$tmp/broken.md"
		expect_routes "review-pr without '$want'" fail "$tmp/broken.md" "$auto" "lacks '$want'"
	else
		printf '%s\n' "${body//"$want"/}" "${others[$where]}" > "$tmp/broken.md"
		expect_routes "$where without '$want'" fail "$skill" "$tmp/broken.md" "lacks '$want'"
	fi
done
for want in "${retired[@]}"; do
	printf '%s\n' "${auto_lines[@]}" "$want" > "$tmp/mixed.md"
	expect_routes "retired '$want' is back" fail "$skill" "$tmp/mixed.md" "has the retired text '$want'"
done
sed 's/^# ORCHESTRATOR SESSION /# SOME SESSION /' "$auto" > "$tmp/nopart.md"
expect_routes "orchestrator heading gone" fail "$skill" "$tmp/nopart.md" "no part 'ORCHESTRATOR'"

# --- the screen rule in AGENTS.md (#601) ---
agents_md="$here/../../AGENTS.md"

# Returns 0 when AGENTS.md says an issue that changes the screen holds the four answers or lists them under "Ask first".
check_screen_rule() { # check_screen_rule <AGENTS.md file>
	local want
	fold_file "$1"
	for want in 'An issue that changes the screen says how the player meets it' \
		'when they need this, what they do next, where they would look for it and how much it should draw attention' \
		'The issue contains these answers or lists them under "Ask first"'; do
		[[ "$folded_text" == *"$want"* ]] || { why="AGENTS.md lacks '$want'"; return 1; }
	done
	return 0
}

expect_screen() { # expect_screen <description> <pass|fail> <file> [text of the failure]
	why=""
	if check_screen_rule "$3"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$why" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got) $why"; fail=1; fi
}

expect_screen "the real AGENTS.md screen rule" pass "$agents_md"
fold_file "$agents_md"; agents_folded="$folded_text"
for want in 'says how the player meets it' 'how much it should draw attention' 'lists them under "Ask first"'; do
	printf '%s\n' "${agents_folded//"$want"/}" > "$tmp/agents.md"
	expect_screen "AGENTS.md without '$want'" fail "$tmp/agents.md" "AGENTS.md lacks"
done

# --- the implementer agent (#535) ---
impl="$here/../../.claude/agents/implementer.md"

# Returns 0 when the agent has the name the skill starts, a tool list that holds what the job needs and nothing outside
# the short list, and no `model:` (the model comes from the SESSION MODELS table).
check_implementer() { # check_implementer <agent file>
	local fm tools tool
	fm="$(frontmatter "$1")"
	grep -qx 'name: implementer' <<< "$fm" || { echo "  not named implementer"; return 1; }
	if grep -Eq "^['\"]?model['\"]? *:" <<< "$fm"; then echo "  sets model"; return 1; fi
	tools="$(sed -n 's/^tools: *//p' <<< "$fm")"
	[[ -n "$tools" ]] || { echo "  no one-line tool list, so it would get every tool"; return 1; }
	tools=", $tools,"
	for tool in Read Grep Glob Edit Write Bash; do
		[[ "$tools" == *" $tool,"* ]] || { echo "  lacks $tool"; return 1; }
	done
	for tool in ${tools//,/ }; do
		[[ " Read Grep Glob Edit Write Bash Monitor TaskStop ToolSearch " == *" $tool "* ]] ||
			{ echo "  has $tool, which is not on the short list"; return 1; }
	done
	return 0
}

expect_impl() { # expect_impl <description> <pass|fail> <file> [text the failure must give]
	local out
	if out="$(check_implementer "$3")"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$out" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got)$out"; fail=1; fi
}

expect_impl "the real implementer agent" pass "$impl"
sed '/^tools:/d' "$impl" > "$tmp/notools.md"
expect_impl "tool list removed" fail "$tmp/notools.md" "no one-line tool list"
sed 's/^tools: .*/&, WebFetch/' "$impl" > "$tmp/moretools.md"
expect_impl "a tool added to the list" fail "$tmp/moretools.md" "has WebFetch"
for tool in Read Grep Glob Edit Write Bash; do
	sed "/^tools:/s/ $tool,//" "$impl" > "$tmp/lesstools.md"
	expect_impl "$tool taken off the list" fail "$tmp/lesstools.md" "lacks $tool"
done
sed 's/^tools: .*/&\nmodel: opus/' "$impl" > "$tmp/implmodel.md"
expect_impl "a model set on the agent" fail "$tmp/implmodel.md" "sets model"
sed 's/^name: implementer$/name: builder/' "$impl" > "$tmp/implname.md"
expect_impl "agent renamed" fail "$tmp/implname.md" "not named implementer"

# --- texts that must stay in one part of auto-implement (#411) ---
# "<part>~<text>". Each text occurs once in its part, so losing that one place fails. Matching is on the folded text of
# the part, like the rules above.
kept='STARTING~a PR for it is already open or merged
STARTING~refuse the whole queue if any number fails it
STARTING~`security-sensitive` issue runs like any other, also in a queue
STARTING~whether it is security-control work
STARTING~Only a clear yes continues
ORCHESTRATOR~After its fixes it runs `gh pr checks <pr> --watch` once
ORCHESTRATOR~wait about 30 seconds with one sleep and run it once more) and reports
ORCHESTRATOR~before you read any project file, run `bash tools/git/main_folder_check.sh`
ORCHESTRATOR~You take over branch `<branch>`; create no new branch'

check_kept() { # check_kept <auto-implement file>
	local lines line where want
	load_parts "$1"
	why=""
	mapfile -t lines <<< "$kept"
	for line in "${lines[@]}"; do
		where="${line%%~*}" want="${line#*~}"
		[[ "${text[$where]:-}" == *"$want"* ]] || { why="$where lacks '$want'"; return 1; }
	done
	return 0
}

expect_kept() { # expect_kept <description> <pass|fail> <file> [text of the failure]
	if check_kept "$3"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$why" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got) $why"; fail=1; fi
}

# broken_kept <description> <sed script> <text of the failure>: the script must change the file and fail the check.
broken_kept() {
	sed "$2" "$auto" > "$tmp/kept.md"
	cmp -s "$auto" "$tmp/kept.md" && { echo "FAIL: fixture: '$1' changes nothing"; fail=1; }
	expect_kept "$1" fail "$tmp/kept.md" "$3"
}

expect_kept "the real skill keeps its texts" pass "$auto"
broken_kept "a PR already open is no longer refused" '/^- a PR for it is already open or merged;$/d' 'already open or merged'
broken_kept "a queue takes an issue that fails step 1" 's/refuse the whole queue if any number fails it/go on/' 'refuse the whole queue'
broken_kept "a security-sensitive issue is kept out of a queue" 's/runs like any other, also in a queue/runs alone/' 'also in a queue'
broken_kept "the card does not say whether it is security-control work" 's/whether it is security-control work/what it is/' 'security-control work'
broken_kept "the confirmation step is gone" 's/Only a clear yes continues\.//' 'Only a clear yes'
broken_kept "the fix step without the CI watch" 's/its fixes it runs `gh pr checks <pr> --watch` once/its fixes it looks at CI/' 'ORCHESTRATOR lacks'
broken_kept "the fix step without the retry" 's/wait about 30 seconds with one sleep and run it once more) and/wait) and/' 'ORCHESTRATOR lacks'
broken_kept "the orchestrator reads before the freshness check" 's/before you read any project file, run/run/' 'before you read any project file'
broken_kept "no rule for a replacement implementer" 's/You take over branch `<branch>`; create no new branch/Carry on/' 'You take over branch'

exit $fail
