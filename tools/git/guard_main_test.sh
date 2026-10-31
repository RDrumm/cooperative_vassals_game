#!/usr/bin/env bash
# Checks tools/git/guard_main.sh with simulated tool calls. Exits 1 on any mismatch.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ROOT="$(pwd -W 2>/dev/null || pwd)"
fail=0

# check <expected exit> <branch> <event json>
check() {
	printf '%s' "$3" | GUARD_BRANCH="$2" CLAUDE_PROJECT_DIR="$ROOT" bash tools/git/guard_main.sh >/dev/null 2>&1
	local got=$?
	if [[ $got -ne $1 ]]; then
		echo "FAIL: expected exit $1, got $got (branch '$2'): $3"
		fail=1
	fi
}

edit_in="{\"tool_name\":\"Edit\",\"tool_input\":{\"file_path\":\"$ROOT/docs/x.md\"}}"
write_in="{\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$ROOT/AGENTS.md\"}}"
write_out='{"tool_name":"Write","tool_input":{"file_path":"/somewhere/else/notes.md"}}'
read_in="{\"tool_name\":\"Read\",\"tool_input\":{\"file_path\":\"$ROOT/AGENTS.md\"}}"
bash_cmd() { printf '{"tool_name":"Bash","tool_input":{"command":"%s"}}' "$1"; }

# On main: repo edits, commits and pushes are blocked.
check 2 main "$edit_in"
check 2 main "$write_in"
check 2 main "$(bash_cmd 'git commit -m x')"
check 2 main "$(bash_cmd 'git push origin main')"
check 2 main "$(bash_cmd 'git -C . commit -m x')"
# On main: reading, files outside the repo, and everything else is allowed.
check 0 main "$read_in"
check 0 main "$write_out"
check 0 main "$(bash_cmd 'git status')"
check 0 main "$(bash_cmd 'git switch -c feature/x')"
check 0 main 'not json'
# On a feature branch (or detached HEAD, as in CI): nothing is blocked.
check 0 feature/x "$edit_in"
check 0 feature/x "$(bash_cmd 'git push -u origin feature/x')"
check 0 "" "$edit_in"

if [[ $fail -eq 0 ]]; then
	echo "guard_main: all checks passed."
fi
exit "$fail"
