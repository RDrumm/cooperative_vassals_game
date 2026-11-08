"""Claude Code PreToolUse hook: refuse repo edits, commits and pushes while main is checked out.

Reads the hook event JSON on stdin. Exit 2 blocks the tool call; any other exit lets it run.

- Edit, Write and NotebookEdit are judged by the git checkout that contains the target file (the
  nearest existing parent folder's work tree), so a session worktree on a feature branch is never
  blocked because the main checkout is on main. The edit is blocked only if that checkout is on
  main. If the checkout cannot be determined, the old rule applies: blocked for files inside the
  project checkout (CLAUDE_PROJECT_DIR) while that checkout is on main.
- A Bash command is blocked only if it contains a real `git commit` or `git push` that acts on a
  folder whose checked-out branch is main. That folder is the event's `cwd`, overridden by a
  `git -C <path>` or a preceding `cd <path>` in the same command. CLAUDE_PROJECT_DIR is only the
  fallback when no folder can be determined. So a worktree on a feature branch is never blocked
  because the main checkout is on main.
- A `git push` whose target is remote `main` is blocked from ANY folder, including a feature-branch
  worktree: a refspec whose destination is `main` or `refs/heads/main` (`HEAD:main`, `feature:main`,
  `+HEAD:main`, `:main` which deletes it, `HEAD:refs/heads/main`, `HEAD:heads/main`, a glob such
  as `refs/heads/*:refs/heads/*` or `*:*`, or a bare `origin main`), and any push with `--mirror`,
  `--all` or `--branches`, with the
  remote given by name or URL and with any options before or after it. Pushing a feature branch, a
  tag, or a branch that merely contains "main" in its name is allowed. A push with no refspec is
  judged by the folder's own branch as above (`push.default` and upstream config are not resolved).
- Only real git invocations count: a `git` word in command position, outside quoted strings and
  heredoc bodies. Text that merely mentions the words (an issue body, `echo`) is allowed. When
  unsure (an unreadable folder, `cd` into a variable), the command is treated as acting on the
  project checkout.
- The real command is found through `env` (including `env -i`, `env -u NAME`, and VAR=x), `sudo`
  and its options, `if` / `while` / `until` and other keywords and wrappers, and shells run with `-c`, `-lc` or `-l -c`.

Documented limits: `--git-dir` / `--work-tree` / `GIT_DIR` tricks, a detached-HEAD main checkout,
git failing to run (fail-open), other branch-writing commands (merge,
rebase, reset, cherry-pick, am, revert), and indirection (`xargs git`, `find -exec`, variables,
eval-style tricks, `nice` / `timeout` prefixes).

GUARD_BRANCH overrides the detected branch for every folder (used by guard_main_test.sh).
"""

import fnmatch
import json
import os
import re
import subprocess
import sys

EDIT_TOOLS = ("Edit", "Write", "NotebookEdit")
PROTECTED = "main"
BLOCKED_SUBCOMMANDS = ("commit", "push")
# Words that run another command given as their arguments.
WRAPPERS = ("command", "exec", "time", "nohup", "env", "sudo", "builtin")
# Shell keywords after which the next word is the command.
KEYWORDS = ("then", "do", "else", "elif", "!", "if", "while", "until")
SHELLS = ("bash", "sh", "zsh", "dash")
# git global options that take a separate value argument.
GIT_VALUE_OPTIONS = ("-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix")
HEREDOC = re.compile(r"<<(-?)\s*(?:'([^']*)'|\"([^\"]*)\"|\\?([A-Za-z0-9_]+))")
# env options that take a separate value argument.
ENV_VALUE_OPTIONS = ("-u", "--unset", "-C", "--chdir", "-S", "--split-string")
# git push options that take a separate value argument.
PUSH_VALUE_OPTIONS = ("-o", "--push-option", "--receive-pack", "--exec", "--repo")
# Destinations that name the remote main branch.
PROTECTED_REFS = (PROTECTED, "heads/" + PROTECTED, "refs/heads/" + PROTECTED)
# git push options that push every branch (and may overwrite or delete remote main).
PUSH_ALL_OPTIONS = ("--mirror", "--all", "--branches")
# sudo options that take a separate value argument.
SUDO_VALUE_OPTIONS = ("-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--close-from",
                      "-D", "--chdir", "-R", "--chroot", "-T", "--command-timeout", "-U", "--other-user", "-r", "-t")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def current_branch(folder: str) -> str:
    override = os.environ.get("GUARD_BRANCH")
    if override is not None:
        return override
    try:
        result = subprocess.run(
            ["git", "branch", "--show-current"], cwd=folder, capture_output=True, text=True
        )
    except OSError:
        return ""
    return result.stdout.strip()


def normalize(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def resolve(base: str | None, path: str) -> str | None:
    """Resolves path against base; None when it cannot be determined (variables, `cd -`)."""
    if not path or path == "-" or "$" in path or "`" in path:
        return None
    path = os.path.expanduser(path)
    if os.name == "nt":
        match = re.match(r"^/([A-Za-z])(/|$)", path)
        if match:  # Git Bash style /c/Users/...
            path = match.group(1) + ":" + path[2:]
    if not os.path.isabs(path):
        if base is None:
            return None
        path = os.path.join(base, path)
    return path


def split_commands(text: str) -> tuple[list[list[str]], list[str]]:
    """Splits shell text into commands (lists of unquoted words).

    Returns (commands, nested). `nested` holds command text found inside double-quoted $(...) or
    backticks, which the shell would run. Heredoc bodies are dropped. This is a small scanner,
    not a full shell parser.
    """
    commands: list[list[str]] = []
    nested: list[str] = []
    words: list[str] = []
    word = ""
    in_word = False
    pending: list[tuple[str, bool]] = []  # heredoc delimiters waiting for their body
    i = 0
    n = len(text)

    def end_word() -> None:
        nonlocal word, in_word
        if in_word:
            words.append(word)
        word = ""
        in_word = False

    def end_command() -> None:
        nonlocal words
        end_word()
        if words:
            commands.append(words)
        words = []

    while i < n:
        c = text[i]
        if c == "\\" and i + 1 < n:
            if text[i + 1] != "\n":
                word += text[i + 1]
                in_word = True
            i += 2
        elif c == "'":
            end = text.find("'", i + 1)
            end = n if end < 0 else end
            word += text[i + 1 : end]
            in_word = True
            i = end + 1
        elif c == '"':
            i += 1
            in_word = True
            while i < n and text[i] != '"':
                if text[i] == "\\" and i + 1 < n:
                    word += text[i + 1]
                    i += 2
                elif text.startswith("$(", i):
                    depth, j = 1, i + 2
                    while j < n and depth:
                        depth += {"(": 1, ")": -1}.get(text[j], 0)
                        j += 1
                    nested.append(text[i + 2 : j - 1])
                    word += text[i:j]
                    i = j
                elif text[i] == "`":
                    end = text.find("`", i + 1)
                    end = n if end < 0 else end
                    nested.append(text[i + 1 : end])
                    word += text[i : end + 1]
                    i = end + 1
                else:
                    word += text[i]
                    i += 1
            i += 1
        elif c == "\n":
            end_command()
            i += 1
            while pending and i <= n:
                delimiter, strip_tabs = pending.pop(0)
                while i < n:
                    end = text.find("\n", i)
                    end = n if end < 0 else end
                    line = text[i:end]
                    i = end + 1
                    if (line.lstrip("\t") if strip_tabs else line) == delimiter:
                        break
        elif c == "<" and text.startswith("<<", i) and not text.startswith("<<<", i):
            match = HEREDOC.match(text, i)
            if match:
                delimiter = match.group(2) or match.group(3) or match.group(4)
                pending.append((delimiter, match.group(1) == "-"))
                i = match.end()
            else:
                i += 2
        elif c in ";|&()`" or c == "{" or c == "}":
            if c in "{}" and in_word:
                word += c
            else:
                end_command()
            i += 1
        elif c in " \t\r":
            end_word()
            i += 1
        else:
            word += c
            in_word = True
            i += 1
    end_command()
    return commands, nested


def skip_prefix(words: list[str]) -> int:
    """Index of the real command in words, after assignments, keywords and wrappers (and env options)."""
    index = 0
    while index < len(words):
        word = words[index]
        if ASSIGNMENT.match(word) or word in WRAPPERS or word in KEYWORDS:
            index += 1
            if word in ("env", "sudo"):
                values = ENV_VALUE_OPTIONS if word == "env" else SUDO_VALUE_OPTIONS
                while index < len(words) and words[index].startswith("-") and words[index] != "-":
                    index += 2 if words[index] in values else 1
        else:
            break
    return index


def push_targets_main(args: list[str]) -> bool:
    """True if `git push` arguments (after the subcommand) push to the remote main branch."""
    if any(word in PUSH_ALL_OPTIONS for word in args):
        return True
    positional: list[str] = []
    has_repo = False
    index = 0
    while index < len(args):
        word = args[index]
        if word == "--":
            positional.extend(args[index + 1 :])
            break
        if word.startswith("-") and word != "-":
            if word == "--repo":
                has_repo = True
            index += 2 if word in PUSH_VALUE_OPTIONS else 1
        else:
            positional.append(word)
            index += 1
    refspecs = positional if has_repo else positional[1:]
    for refspec in refspecs:
        destination = refspec.lstrip("+").split(":", 1)[-1]
        if destination in PROTECTED_REFS:
            return True
        if "*" in destination and any(fnmatch.fnmatchcase(ref, destination) for ref in PROTECTED_REFS):
            return True
    return False


def git_target(words: list[str]) -> tuple[str, list[str], list[str]] | None:
    """For a git command returns (subcommand, -C paths in order, args after it); None if not git."""
    index = skip_prefix(words)
    if index >= len(words) or os.path.basename(words[index]) not in ("git", "git.exe"):
        return None
    index += 1
    paths: list[str] = []
    while index < len(words):
        word = words[index]
        if word == "-C" and index + 1 < len(words):
            paths.append(words[index + 1])
            index += 2
        elif word.startswith("-C") and len(word) > 2:  # glued: -Cpath or -C"path"
            paths.append(word[2:])
            index += 1
        elif word in GIT_VALUE_OPTIONS:
            index += 2
        elif word.startswith("-"):
            index += 1
        else:
            return word, paths, words[index + 1 :]
    return "", paths, []


def shell_script(words: list[str]) -> str | None:
    """The script given to a shell by -c (also in clusters such as -lc, -l -c); None if there is none."""
    index = 1
    while index < len(words):
        word = words[index]
        if word in ("-o", "-O", "+o", "+O"):
            index += 2
        elif word.startswith("-") and not word.startswith("--") and "c" in word[1:]:
            return words[index + 1] if index + 1 < len(words) else None
        elif word.startswith(("-", "+")):
            index += 1
        else:
            return None
    return None


def command_actions(text: str, start: str | None, depth: int = 0) -> list[tuple[str | None, bool]]:
    """Returns, for every real git commit or push in text, (folder it acts on (None = unknown),
    whether it is a push to remote main, which is blocked from any folder)."""
    folders: list[tuple[str | None, bool]] = []
    if depth > 4:
        return folders
    commands, nested = split_commands(text)
    folder = start
    for words in commands:
        rest = words[skip_prefix(words) :]
        if rest and rest[0] in ("cd", "pushd"):
            folder = resolve(folder, rest[1]) if len(rest) > 1 else None
        elif rest and os.path.basename(rest[0]) in SHELLS:
            script = shell_script(rest)
            if script is not None:
                folders.extend(command_actions(script, folder, depth + 1))
        elif rest and rest[0] == "eval":
            folders.extend(command_actions(" ".join(rest[1:]), folder, depth + 1))
        target = git_target(words)
        if target is not None and target[0] in BLOCKED_SUBCOMMANDS:
            where = folder
            for path in target[1]:
                where = resolve(where, path)
            folders.append((where, target[0] == "push" and push_targets_main(target[2])))
    for inner in nested:
        folders.extend(command_actions(inner, folder, depth + 1))
    return folders


def bash_blocked(event: dict, root: str) -> bool:
    cwd = event.get("cwd")
    start = resolve(root, cwd) if isinstance(cwd, str) and cwd else root
    command = (event.get("tool_input") or {}).get("command", "")
    for folder, to_main in command_actions(command, start):
        if to_main:
            return True
        if folder is None or not os.path.isdir(folder):
            folder = root
        if current_branch(folder) == PROTECTED:
            return True
    return False


def checkout_of(path: str) -> str | None:
    """The git work tree containing path (which may not exist yet); None if unknown."""
    folder = os.path.dirname(path)
    while folder and not os.path.isdir(folder):
        parent = os.path.dirname(folder)
        if parent == folder:
            return None
        folder = parent
    if not folder:
        return None
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"], cwd=folder, capture_output=True, text=True
        )
    except OSError:
        return None
    top = result.stdout.strip()
    return top if result.returncode == 0 and top else None


def edit_blocked(event: dict, root: str) -> bool:
    args = event.get("tool_input") or {}
    path = args.get("file_path") or args.get("notebook_path") or ""
    if not path:
        return False
    target = normalize(path)
    top = checkout_of(target)
    if top is not None:
        return current_branch(top) == PROTECTED
    inside = target == root or target.startswith(root + os.sep)
    return inside and current_branch(root) == PROTECTED


def is_blocked(event: dict, root: str) -> bool:
    tool = event.get("tool_name", "")
    if tool in EDIT_TOOLS:
        return edit_blocked(event, root)
    if tool == "Bash":
        return bash_blocked(event, root)
    return False


def main() -> int:
    root = normalize(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return 0
    if not isinstance(event, dict):
        return 0
    if is_blocked(event, root):
        print(
            "main is checked out here. Create a new feature branch first "
            "(git switch -c feature/<name>); never edit, commit or push on main. See AGENTS.md.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
