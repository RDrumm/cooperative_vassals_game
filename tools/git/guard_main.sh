#!/usr/bin/env bash
# Claude Code PreToolUse hook (see .claude/settings.json): refuses edits, commits and pushes
# while main is checked out, so every change starts on a new feature branch.
# An edit is judged by the git checkout that contains the file, so a worktree on a feature branch
# nested in the main checkout is not blocked while the main checkout is on main.
# A commit or push is judged by the folder the command acts on (the event's cwd, overridden by
# `git -C` or a preceding `cd`), not by the main checkout, and only real git invocations count,
# not quoted text or heredoc bodies. A push whose target is remote main (HEAD:main, :main,
# origin main, ...) is blocked from any folder, even a feature worktree.
# Fails open (allows the call) if Python is missing.
# Logic lives in guard_main.py.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../lint/python.sh" || exit 0
"${PYTHON[@]}" "$here/guard_main.py"
