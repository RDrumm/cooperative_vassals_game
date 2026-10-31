#!/usr/bin/env bash
# Claude Code PreToolUse hook (see .claude/settings.json): refuses edits, commits and pushes
# while main is checked out, so every change starts on a new feature branch.
# Fails open (allows the call) if Python is missing. Logic lives in guard_main.py.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../lint/python.sh" || exit 0
"${PYTHON[@]}" "$here/guard_main.py"
