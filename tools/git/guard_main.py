"""Claude Code PreToolUse hook: refuse repo edits, commits and pushes while main is checked out.

Reads the hook event JSON on stdin. Exit 2 blocks the tool call; any other exit lets it run.
GUARD_BRANCH overrides the detected branch (used by guard_main_test.sh).
"""

import json
import os
import re
import subprocess
import sys

GIT_WRITE = re.compile(r"\bgit\s+(-\S+\s+\S+\s+)*(commit|push)\b")
EDIT_TOOLS = ("Edit", "Write", "NotebookEdit")


def current_branch(root: str) -> str:
    override = os.environ.get("GUARD_BRANCH")
    if override is not None:
        return override
    result = subprocess.run(
        ["git", "branch", "--show-current"], cwd=root, capture_output=True, text=True
    )
    return result.stdout.strip()


def is_blocked(event: dict, root: str) -> bool:
    tool = event.get("tool_name", "")
    args = event.get("tool_input") or {}
    if tool in EDIT_TOOLS:
        path = args.get("file_path") or args.get("notebook_path") or ""
        if not path:
            return False
        target = os.path.normcase(os.path.realpath(path))
        return target == root or target.startswith(root + os.sep)
    if tool == "Bash":
        return GIT_WRITE.search(args.get("command", "")) is not None
    return False


def main() -> int:
    root = os.path.normcase(os.path.realpath(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()))
    if current_branch(root) != "main":
        return 0
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return 0
    if is_blocked(event, root):
        print(
            "main is checked out. Create a new feature branch first "
            "(git switch -c feature/<name>); never edit, commit or push on main. See AGENTS.md.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
