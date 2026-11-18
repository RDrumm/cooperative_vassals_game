#!/usr/bin/env bash
# Self-test for tools/git/main_folder_warn.sh, the SessionStart hook (#170): builds a temp origin and clones, puts
# the main folder in each state and checks that the hook stays silent when up to date and otherwise prints one line
# of valid JSON whose systemMessage and additionalContext name the status and the fix. Checks both wordings for
# Claude: `behind` lets Claude fast-forward and say so (#176); every other state says to tell the designer. Also
# checks that it always exits 0, never contacts the remote (an unreachable origin still works), never moves HEAD,
# reports the primary checkout when run from a linked worktree, and that .claude/settings.json runs it at SessionStart.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
hook="$here/main_folder_warn.sh"
settings="$here/../../.claude/settings.json"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

python=""
for p in python3 python; do
	if "$p" -c 'import json' > /dev/null 2>&1; then python="$p"; break; fi
done
[[ -n "$python" ]] || { echo "FAIL: python is needed to parse the hook's JSON"; exit 1; }

q() { git -C "$1" "${@:2}" > /dev/null 2>&1; }

# commit <repo> <file>: writes and commits a file.
commit() { echo "$2" > "$1/$2" && q "$1" add "$2" && q "$1" commit -m "$2"; }

ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

# expect_silent <description> <hook args...>: the hook prints nothing and exits 0.
expect_silent() {
	local desc="$1" out code
	shift
	out="$(bash "$hook" "$@" 2>&1)"
	code=$?
	[[ "$code" == 0 && -z "$out" ]] && ok "$desc" || bad "$desc (exit $code, output: $out)"
}

# expect_warn <description> <text the message must contain> <hook args...>: the hook exits 0 and prints one line of
# JSON with the same message in systemMessage and additionalContext, containing the text.
expect_warn() {
	local desc="$1" want="$2" out code msg
	shift 2
	out="$(bash "$hook" "$@" 2> /dev/null)"
	code=$?
	msg="$(printf '%s' "$out" | "$python" -c '
import json, sys
lines = sys.stdin.read().splitlines()
assert len(lines) == 1, "expected one line"
d = json.loads(lines[0])
ctx = d["hookSpecificOutput"]
assert ctx["hookEventName"] == "SessionStart"
assert d["systemMessage"] == ctx["additionalContext"]
print(d["systemMessage"])
' 2>&1)"
	if [[ $? == 0 && "$code" == 0 && "$msg" == Warning:* && "$msg" == *"$want"* ]]; then
		ok "$desc"
	else
		bad "$desc (exit $code, want '$want', output: $out, parsed: $msg)"
	fi
}

# Fresh origin with one commit on main, a main folder cloned from it, and a second clone that pushes to it.
setup() {
	rm -rf "$tmp/origin.git" "$tmp/main" "$tmp/other" "$tmp/wt"
	q "$tmp" init --bare -b main origin.git
	q "$tmp" clone origin.git other
	q "$tmp/other" switch -c main
	commit "$tmp/other" a
	q "$tmp/other" push origin main
	q "$tmp" clone origin.git main
}

setup
expect_silent "up to date is silent" "$tmp/main"

commit "$tmp/other" b && q "$tmp/other" push origin main
expect_silent "no fetch: a new origin commit is not seen until a fetch" "$tmp/main"
q "$tmp/main" fetch origin
before="$(git -C "$tmp/main" rev-parse HEAD)"
expect_warn "behind warns with the fast-forward command" "merge --ff-only origin/main" "$tmp/main"
expect_warn "behind lets Claude fast-forward and say so" "Claude: you may fast-forward the main folder yourself" "$tmp/main"
expect_warn "behind asks for a one-line note" "say so in one line" "$tmp/main"
expect_warn "behind says what to do if the fast-forward fails" "If it fails, tell the designer and quote the output; do not retry another way" "$tmp/main"
expect_warn "behind still forbids other changes" "never switch, stash, discard, commit or reset in the main folder." "$tmp/main"
out="$(bash "$hook" "$tmp/main")"
[[ "$out" != *"Claude: tell the designer"* && "$out" != *"not for Claude"* && "$out" != *"or merge in the main folder"* ]] \
	&& ok "behind drops the tell-the-designer wording" || bad "behind still has the never-merge wording: $out"
expect_warn "behind names the status" "behind:" "$tmp/main"
[[ "$(git -C "$tmp/main" rev-parse HEAD)" == "$before" ]] && ok "the hook does not move HEAD" \
	|| bad "the hook moved HEAD"
q "$tmp/main" remote set-url origin "$tmp/missing.git"
start=$SECONDS
expect_warn "offline: an unreachable origin still gives the warning" "behind:" "$tmp/main"
[[ $((SECONDS - start)) -lt 5 ]] && ok "offline: no wait" || bad "offline run took $((SECONDS - start))s"
q "$tmp/main" remote set-url origin "$tmp/origin.git"
q "$tmp/main" merge --ff-only origin/main
expect_silent "silent again after the fast-forward" "$tmp/main"

q "$tmp/main" switch -c feature/x
expect_warn "off main gives the designer the switch command" "The designer can commit or set aside that work, then run git switch main" "$tmp/main"
expect_warn "off main tells Claude to tell the designer" "Claude: tell the designer" "$tmp/main"
expect_warn "off main names the branch" "feature/x" "$tmp/main"
expect_warn "off main keeps the never-merge wording" "never switch, stash, discard, commit, reset or merge in the main folder yourself" "$tmp/main"
out="$(bash "$hook" "$tmp/main")"
[[ "$out" != *"you may fast-forward"* ]] && ok "off main does not let Claude fast-forward" || bad "off main: $out"
[[ "$(git -C "$tmp/main" symbolic-ref --short HEAD)" == feature/x ]] && ok "off-main does not switch" \
	|| bad "the hook switched branches"
q "$tmp/main" switch main

echo changed > "$tmp/main/a"
expect_warn "dirty warns" "dirty:" "$tmp/main"
expect_warn "dirty tells Claude to tell the designer" "Claude: tell the designer; never switch" "$tmp/main"
[[ "$(cat "$tmp/main/a")" == changed ]] && ok "dirty keeps the change" || bad "the hook discarded a change"
q "$tmp/main" checkout -- a

commit "$tmp/main" local
expect_warn "diverged warns" "diverged:" "$tmp/main"
expect_warn "diverged tells Claude to tell the designer" "Claude: tell the designer; never switch" "$tmp/main"
expect_warn "diverged gives the designer the fix" "The designer can move those commits to a feature branch, then reset main to origin/main" "$tmp/main"

setup
q "$tmp/main" update-ref -d refs/remotes/origin/main
expect_warn "a check error still exits 0 and says so" "Warning: could not check whether the main folder" "$tmp/main"
expect_warn "an error does not claim the folder is stale" "error:" "$tmp/main"
expect_warn "an error tells Claude to tell the designer" "Claude: tell the designer; never switch" "$tmp/main"
out="$(bash "$hook" "$tmp/main")"
[[ "$out" != *"is not on an up-to-date main"* ]] && ok "the error headline is not the stale headline" \n	|| bad "error uses the stale headline: $out"
expect_warn "a folder that is not a git folder" "Warning: could not check" "$tmp"
out="$(bash "$hook" --help)"
code=$?
[[ "$code" == 0 && "$out" == *"Usage: main_folder_warn.sh"* ]] && ok "--help prints the usage" || bad "--help: $code $out"

# A slow git (a fake one on PATH that hangs) is stopped within the limit, and the hook still warns and exits 0.
mkdir -p "$tmp/slowbin"
printf '#!/bin/sh
exec sleep 30
' > "$tmp/slowbin/git"
chmod +x "$tmp/slowbin/git"
start=$SECONDS
PATH="$tmp/slowbin:$PATH" MAIN_FOLDER_WARN_TIMEOUT=2 expect_warn "a slow git times out with a warning" "timed-out:" "$tmp/main"
PATH="$tmp/slowbin:$PATH" MAIN_FOLDER_WARN_TIMEOUT=2 expect_warn "a time-out tells Claude to tell the designer" "Claude: tell the designer; never switch" "$tmp/main"
[[ $((SECONDS - start)) -lt 14 ]] && ok "the slow checks are stopped in time" || bad "the slow check took $((SECONDS - start))s"

# A double quote and a backslash in the folder path must still give valid JSON. Windows file names cannot hold a
# double quote, so this case runs only where they can (CI's Linux runner).
setup
if mkdir -p "$tmp/we\"ird\dir" 2> /dev/null && q "$tmp" clone origin.git "we\"ird\dir/main"; then
	q "$tmp/we\"ird\dir/main" switch -c feature/y
	expect_warn "a quote and a backslash in the path stay valid JSON" 'we"ird\dir' "$tmp/we\"ird\dir/main"
else
	echo "skip: this file system cannot hold a double quote in a folder name"
fi

setup
q "$tmp/main" switch -c feature/z
q "$tmp/main" worktree add "$tmp/wt" main
out="$(cd "$tmp/wt" && bash "$hook")"
code=$?
[[ "$code" == 0 && "$out" == *"off-main:"* && "$out" == *"/main is on feature/z"* ]] \
	&& ok "from a worktree with no argument it warns about the primary checkout" \
	|| bad "from a worktree: $code $out"

"$python" - "$settings" << 'EOF' && ok "settings.json runs the hook at SessionStart" || bad "settings.json lacks the hook"
import json, sys
s = json.load(open(sys.argv[1]))
cmds = [h["command"] for g in s["hooks"]["SessionStart"] for h in g["hooks"]]
assert any("tools/git/main_folder_warn.sh" in c for c in cmds)
EOF

exit $fail
