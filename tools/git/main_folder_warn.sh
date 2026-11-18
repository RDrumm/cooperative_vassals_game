#!/usr/bin/env bash
# SessionStart hook (#170): warns, without blocking, when the repository's main folder (its primary checkout) is
# not on an up-to-date `main`. Sessions read project skills from that folder, so drift there means stale skills
# (#169). It runs `main_folder_check.sh --no-fetch`, so it never contacts the remote: it works offline and adds only
# a few local git commands to session start. It compares with the local `origin/main`, which is as fresh as the
# last fetch (any session's fetch counts, since worktrees share refs).
#
# Usage: main_folder_warn.sh [<folder>]   (<folder> as for main_folder_check.sh; default: the primary checkout)
#
# Silent on `up-to-date`. Otherwise prints one JSON object for Claude Code: `systemMessage` shows the warning to the
# user, and `hookSpecificOutput.additionalContext` puts the same line in the model's context. In the `behind` state
# only, the text lets Claude fast-forward the main folder (`git -C <folder> merge --ff-only origin/main`) and say so in
# one line, still never switching, stashing, discarding, committing or resetting there (#176). In every other state
# (and on a timeout) it tells the model to tell the designer and never to change the main folder itself; any commands
# in it are for the designer.
# The check is stopped after MAIN_FOLDER_WARN_TIMEOUT seconds (default 8, under the hook's 15 s timeout) when
# `timeout` is available; then it warns that the check timed out. Always exits 0, so session start is never blocked.
# The hook itself never switches, stashes, discards or merges anything.
# Limit: a folder path with bytes that are not valid UTF-8 can give invalid JSON; normal Windows paths cannot.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "${1:-}" in
	-h | --help) sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$0"; exit 0 ;;
esac

# json_string <text>: prints <text> as a JSON string literal (quotes included).
json_string() {
	local s="$1"
	s="$(printf '%s' "$s" | tr -d '\000-\010\013\014\016-\037')"
	s="${s//\\/\\\\}"
	s="${s//\"/\\\"}"
	s="${s//$'\t'/\\t}"
	s="${s//$'\r'/}"
	s="${s//$'\n'/ }"
	printf '"%s"' "$s"
}

limit="${MAIN_FOLDER_WARN_TIMEOUT:-8}"
[[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=8
bound=()
command -v timeout > /dev/null 2>&1 && bound=(timeout -k 1 "$limit")

if [[ -f "$here/main_folder_check.sh" ]]; then
	# Output goes to a file, not a pipe, so a git process left behind by the timeout cannot hold the hook open.
	out="$(mktemp)"
	"${bound[@]}" bash "$here/main_folder_check.sh" --no-fetch "$@" > "$out" 2>&1 < /dev/null
	code=$?
	line="$(head -n 1 "$out" 2> /dev/null)"
	rm -f "$out" 2> /dev/null
	if [[ "${#bound[@]}" != 0 && ( "$code" == 124 || "$code" == 137 ) ]]; then
		line="timed-out: the check of the main folder did not finish within ${limit}s (slow disk or git?)"
	fi
else
	line="error: $here/main_folder_check.sh is missing"
	code=2
fi

designer=" Commands above are for the designer to run, not for Claude."
case "$code" in
	0) exit 0 ;;
	10) hint="" ;;
	12) hint="$designer" ;;
	11) hint=" The designer can commit or set aside that work, then run git switch main and git merge --ff-only origin/main.$designer" ;;
	14) hint=" The designer can move those commits to a feature branch, then reset main to origin/main.$designer" ;;
	*) hint="" ;;
esac
case "$code" in
	10 | 11 | 12 | 14) head="Warning: the main folder is not on an up-to-date main, so sessions may read stale project skills (#169)." ;;
	*) head="Warning: could not check whether the main folder is on an up-to-date main (#169)." ;;
esac
if [[ "$code" == 10 ]]; then
	tell=" Claude: you may fast-forward the main folder yourself with the command above (merge --ff-only origin/main)"
	tell+=" and say so in one line; never switch, stash, discard, commit or reset in the main folder."
	tell+=" If it fails, tell the designer and quote the output; do not retry another way."
else
	tell=" Claude: tell the designer; never switch, stash, discard, commit, reset or merge in the main folder yourself."
fi
message="$head Status: $line.$hint$tell"
printf '{"systemMessage": %s, "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": %s}}\n' \
	"$(json_string "$message")" "$(json_string "$message")"
exit 0
