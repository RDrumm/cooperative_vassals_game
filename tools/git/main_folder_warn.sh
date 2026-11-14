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
# user, and `hookSpecificOutput.additionalContext` puts the same line in the model's context. Always exits 0, so
# session start is never blocked. Never switches, stashes, discards or merges anything.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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

if [[ -f "$here/main_folder_check.sh" ]]; then
	line="$(bash "$here/main_folder_check.sh" --no-fetch "$@" 2>&1)"
	code=$?
else
	line="error: $here/main_folder_check.sh is missing"
	code=2
fi
line="$(printf '%s' "$line" | head -n 1)"

case "$code" in
	0) exit 0 ;;
	10) hint="" ;;
	11) hint=" Fix: in the main folder, commit or set aside any work, then run git switch main and git merge --ff-only origin/main." ;;
	12) hint="" ;;
	14) hint=" Fix: move those commits to a feature branch, then reset main to origin/main (ask the designer first)." ;;
	*) hint=" The main folder could not be checked." ;;
esac
message="Warning: the main folder is not on an up-to-date main, so sessions may read stale project skills (#169). $line$hint"
printf '{"systemMessage": %s, "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": %s}}\n' \
	"$(json_string "$message")" "$(json_string "$message")"
exit 0
