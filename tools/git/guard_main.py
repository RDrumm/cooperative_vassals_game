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
  as `refs/heads/*:refs/heads/*` or `*:*`, or a bare `origin main`), the matching refspec `:` or
  `+:` (it pushes every branch both sides have), and any push with `--mirror`,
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

Two readings (#214): every command is read twice, and it is blocked if EITHER reading finds a commit or
push that would act on main. The first reading (`split_commands`, `command_actions`) is the older, simpler
one. The second (`strict_actions`) reads shell syntax more closely:
- a `#` at the start of a word is a comment; `<<` in a comment or in `$((...))` / `((...))` / `$[...]` is
  no heredoc;
- redirects (`>`, `>>`, `<`, `<<<`, `2>&1`, `&>`, `>|`) are dropped with their file descriptor (`2`, `{fd}`)
  and target;
- a `cd` stops applying after `( )`, `$( )`, backticks, a pipeline part and a `&` job, which run in a
  subshell;
- where a `cd` may or may not have run, both folders are kept and either one on main blocks: after `||`,
  after an `&&` / `||` list in which it was conditional, in `else` / `elif` / the next `case` branch, and
  after an `if` / `while` / `until` / `for` / `select` / `case` / function body. More than FOLDER_LIMIT
  possible folders counts as main;
- `git`, shells, `env`, `sudo` and `nohup` are matched ignoring case and `.exe`; options and `--` between a
  shell's `-c` and its script are skipped; any prefix (3 or more characters) of `--mirror`, `--all` or
  `--branches` counts; `{a,b}` in `git push` arguments is expanded (even when quoted; more than
  BRACE_LIMIT results counts as a push to main).
Because the readings are combined, neither can allow what the other blocks. So some false blocks remain, such
as `(cd <main>); git commit` from a worktree, and the second reading blocks some commands from a main
folder that would really run elsewhere, such as `cd <worktree> || exit 1; git commit`.

If the second reading raises an error, or takes longer than STRICT_TIMEOUT seconds, the command is blocked
with a message saying so (fail closed). It only runs when the first reading allows the command.

Followed, so not limits: `eval`, `cd`, `pushd`, `builtin cd` and `command cd`.

Documented limits (also listed on #100):
- `--git-dir` / `--work-tree` / `GIT_DIR`, a detached-HEAD main checkout, git failing to run (fail-open),
  and an error or hang in the first reading or in an edit check (fail-open);
- other branch-writing commands (merge, rebase, reset, cherry-pick, am, revert, `branch -f`, `update-ref`,
  `send-pack`, `subtree push`), git aliases and `-c remote.*.push=`, and `gh` (`gh api`, `gh pr merge`);
- wrapper commands (`timeout`, `nice`, `xargs`, `find -exec`, `winpty`, `stdbuf`, `setsid`, `coproc`,
  `command -p`, `time -p`, `exec -a`, `busybox sh`) and aliases: each needs its own option parsing;
- text fed to a shell (pipes, here-strings, heredocs, `source <(...)`, `trap`, `powershell -Command`,
  `cmd //c`) and variables: the text run is not known without running it;
- `$'...'` quoting, `$(...)` output used as a word, and backslashes in a double-quoted Windows path to git;
- braces that build the command or subcommand name, and sequence braces (`ma{i..i}n`);
- folder changes other than a plain `cd` / `pushd`: `popd`, `cd -P`, `cd --`, `env -C`, `sudo -D`, and a
  `cd` that simply fails with no `||` after it: knowing that needs the command to run;
- tools other than Bash and the edit tools (`PowerShell`, `Monitor`, the terminal tool);
- older parsing gaps, already on main and outside #214's table, documented rather than fixed there:
  `<<` inside `${...}` is read as a heredoc, so later lines are dropped; the end of a double-quoted
  `"$(...)"` is found by counting parentheses, so an unbalanced one in a quote or comment inside it hides what
  follows; `bash --rcfile <file> -c` and `--init-file <file> -c` take the file for a script; a heredoc
  delimiter with other characters (`<<END-X`, `<<E"F"`) is read only in part, so its end is never found;
- `env -S` / `--split-string`: its value is skipped as an option value, not read as a command.

GUARD_BRANCH overrides the detected branch for every folder (used by guard_main_test.sh).
"""

import fnmatch
import json
import os
import re
import subprocess
import sys
import threading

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
REDIRECT = re.compile(r"&>>?|<<<|<<-?|<>|<&|>>|>&|>\||<|>")
# Commands matched ignoring case and `.exe` by the second reading (besides git and the shells).
NAMED_WRAPPERS = ("env", "sudo", "nohup")
# Most words one brace expansion may produce.
BRACE_LIMIT = 256
# Most folders the second reading follows at once; beyond it, ANY_FOLDER stands for all of them.
FOLDER_LIMIT = 16
ANY_FOLDER = "\0any"
# Seconds the second reading may take before the command is blocked; well inside the hook's own timeout
# (.claude/settings.json), after which the command would run.
STRICT_TIMEOUT = 10.0
# `{name}>file`: bash picks a free file descriptor and stores it in name.
NAMED_FD = re.compile(r"^\{[A-Za-z_][A-Za-z0-9_]*\}$")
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
        if refspec.lstrip("+") == ":":  # a "matching" push: every branch both sides have, main included
            return True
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


def scan(text: str) -> list[tuple[str, list[str] | str]]:
    """The second reading's scanner. Returns tokens in order: ("cmd", words), ("op", operator) and
    ("nested", text of a $(...) or backticks inside double quotes). Comments, redirects and heredoc
    bodies are dropped. Like split_commands, this is not a full shell parser.
    """
    tokens: list[tuple[str, list[str] | str]] = []
    words: list[str] = []
    word = ""
    in_word = False
    skip_word = False  # the next word is a redirect target
    backtick = False
    parens: list[bool] = []  # open parentheses; True for those of an arithmetic expression
    brackets = 0  # open square brackets of a `$[...]` arithmetic expression
    pending: list[tuple[str, bool]] = []
    i = 0
    n = len(text)

    def end_word() -> None:
        nonlocal word, in_word, skip_word
        if in_word:
            if not skip_word:
                words.append(word)
            skip_word = False
        word = ""
        in_word = False

    def end_command(operator: str = "") -> None:
        nonlocal words, skip_word
        end_word()
        skip_word = False
        if words:
            tokens.append(("cmd", words))
        words = []
        if operator:
            tokens.append(("op", operator))

    while i < n:
        c = text[i]
        arithmetic = brackets > 0 or (bool(parens) and parens[-1])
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
                    tokens.append(("nested", text[i + 2 : j - 1]))
                    word += text[i:j]
                    i = j
                elif text[i] == "`":
                    end = text.find("`", i + 1)
                    end = n if end < 0 else end
                    tokens.append(("nested", text[i + 1 : end]))
                    word += text[i : end + 1]
                    i = end + 1
                else:
                    word += text[i]
                    i += 1
            i += 1
        elif c == "\n":
            end_command("\n")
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
        elif c == "#" and not in_word and not arithmetic:
            end = text.find("\n", i)
            end = n if end < 0 else end
            if backtick and 0 <= text.find("`", i) < end:
                end = text.find("`", i)
            i = end
        elif not arithmetic and (c in "<>" or text.startswith("&>", i)):
            if text.startswith("(", i + 1):  # process substitution: the parenthesis is read next
                end_word()
                i += 1
                continue
            if in_word and (word.isdigit() or NAMED_FD.match(word)):  # the file descriptor of this redirect
                word, in_word = "", False
            end_word()
            heredoc = HEREDOC.match(text, i) if not text.startswith("<<<", i) else None
            if heredoc:
                pending.append((heredoc.group(2) or heredoc.group(3) or heredoc.group(4), heredoc.group(1) == "-"))
                i = heredoc.end()
            else:
                operator = REDIRECT.match(text, i)
                i = operator.end() if operator else i + 1
                skip_word = True
        elif text.startswith("((", i):
            end_command("(")
            tokens.append(("op", "("))
            parens += [True, True]
            i += 2
        elif c == "(":
            substitution = i > 0 and text[i - 1] in "$<>"
            end_command("(")
            parens.append(arithmetic and not substitution)
            i += 1
        elif c == ")":
            end_command(")")
            if parens:
                parens.pop()
            i += 1
        elif c == "`":
            end_command("`")
            backtick = not backtick
            i += 1
        elif c in ";|&":
            for operator in (";;&", ";;", ";&", "&&", "||", "|&", ";", "|", "&"):
                if text.startswith(operator, i):
                    break
            i += len(operator)
            end_command({";;&": ";;", ";&": ";;", "|&": "|"}.get(operator, operator))
        elif c == "{" and not in_word and (i + 1 >= n or text[i + 1] in " \t\r\n("):
            end_command("{")
            i += 1
        elif c == "}" and not in_word:
            end_command("}")
            i += 1
        elif c in " \t\r":
            end_word()
            i += 1
        else:
            if c == "[" and (brackets or text[:i].endswith("$")):
                brackets += 1
            elif c == "]" and brackets:
                brackets -= 1
            word += c
            in_word = True
            i += 1
    end_command()
    return tokens


def either(*choices: tuple[str | None, ...]) -> tuple[str | None, ...]:
    """The possible folders of any of choices, without repeats; ANY_FOLDER if too many to follow."""
    folders = tuple(dict.fromkeys(folder for choice in choices for folder in choice))
    return folders if len(folders) <= FOLDER_LIMIT else (ANY_FOLDER,)


def move(folders: tuple[str | None, ...], path: str) -> tuple[str | None, ...]:
    """The possible folders after changing to path from any of folders."""
    moved: list[str | None] = []
    for folder in folders:
        if folder == ANY_FOLDER:
            moved.append(resolve(None, path) or ANY_FOLDER)  # only an absolute path says where
        else:
            moved.append(resolve(folder, path))
    return either(tuple(moved))


class Scope:
    """One open construct while the second reading follows `cd`: the folders it started in, and the
    state of the current `&&` / `||` / pipeline list inside it."""

    def __init__(self, kind: str, folders: tuple[str | None, ...]) -> None:
        self.kind = kind
        self.saved = folders
        self.reset(folders)

    def reset(self, folders: tuple[str | None, ...]) -> None:
        """Starts a new list."""
        self.start = folders
        self.joiner = ""  # the operator before the current unit
        self.has_unit = False  # a unit is a command or a whole construct
        self.before_unit = folders
        self.changed = False  # some unit of this list changed the folder
        self.before_change = folders
        self.conditional = False  # such a change may not have happened
        self.fallback = folders


class Folders:
    """The folders the second reading may be in: more than one when a `cd` may or may not have run."""

    def __init__(self, starts: tuple[str | None, ...]) -> None:
        self.folders = starts
        self.scopes = [Scope("top", starts)]

    def unit(self) -> None:
        scope = self.scopes[-1]
        if not scope.has_unit:
            scope.has_unit = True
            scope.before_unit = self.folders

    def separator(self, operator: str) -> None:
        scope = self.scopes[-1]
        if operator == "\n" and not scope.has_unit and scope.joiner in ("&&", "||", "|"):
            return  # the list continues on the next line
        if scope.has_unit:
            if "|" in (scope.joiner, operator):  # a pipeline part runs in a subshell
                self.folders = scope.before_unit
            elif self.folders != scope.before_unit:
                if not scope.changed:
                    scope.changed, scope.before_change = True, scope.before_unit
                if scope.joiner in ("&&", "||") and not scope.conditional:
                    scope.conditional, scope.fallback = True, scope.before_unit
                if scope.joiner == "||":  # what follows may run without this unit
                    self.folders = either(self.folders, scope.before_unit)
            scope.has_unit = False
        if operator == "||" and scope.changed:  # what follows runs when something before it failed
            scope.conditional, scope.fallback = True, scope.before_change
            self.folders = either(self.folders, scope.before_change)
        if operator in (";", "\n", ";;", "&"):
            if operator == "&":  # the whole list ran in a subshell
                self.folders = scope.start
            elif scope.conditional:
                self.folders = either(self.folders, scope.fallback)
            if operator == ";;" and scope.kind == "case":
                self.folders = either(self.folders, scope.saved)
            scope.reset(self.folders)
        else:
            scope.joiner = operator

    def open(self, kind: str) -> None:
        self.unit()
        self.scopes.append(Scope(kind, self.folders))

    def close(self, kinds: tuple[str, ...], search: bool = False) -> None:
        """Closes the innermost scope of one of kinds; with search, also any unclosed scopes inside it."""
        for index in range(len(self.scopes) - 1, 0, -1):
            if self.scopes[index].kind in kinds:
                self.separator(";")
                scope = self.scopes[index]
                del self.scopes[index:]
                if scope.kind in ("(", "`"):  # a subshell: its `cd` is gone
                    self.folders = scope.saved
                elif scope.kind != "{":  # a body that may not have run; a plain brace group always does
                    self.folders = either(self.folders, scope.saved)
                return
            if not search:
                return

    def keywords(self, words: list[str]) -> list[str]:
        """Opens and closes the compound commands words begins with; returns the command after them."""
        index = 0
        while index < len(words):
            word = words[index]
            if word in ("if", "while", "until"):
                self.open("if" if word == "if" else "loop")
            elif word in ("for", "select", "case"):
                self.open("case" if word == "case" else "loop")
                return []  # the rest of these words is not a command
            elif word in ("fi", "done", "esac"):
                self.close(({"fi": "if", "done": "loop", "esac": "case"}[word],), search=True)
            elif word in ("else", "elif") and self.scopes[-1].kind == "if":
                self.folders = either(self.folders, self.scopes[-1].saved)
                self.scopes[-1].reset(self.folders)
            elif word not in ("then", "do", "else", "elif", "!"):
                break
            index += 1
        return words[index:]


def program_name(word: str) -> str:
    """The name a command word runs, as Windows matches it: no folder, no `.exe`, any case."""
    return os.path.basename(word).lower().removesuffix(".exe")


def normalize_names(words: list[str]) -> list[str]:
    """words with the wrappers, git and shell names in command position spelled the plain way."""
    result = list(words)
    while True:
        index = skip_prefix(result)
        if index >= len(result):
            return result
        name = program_name(result[index])
        if name in NAMED_WRAPPERS and result[index] != name:
            result[index] = name
            continue
        if name == "git" or name in SHELLS:
            result[index] = name
        return result


def strict_shell_script(words: list[str]) -> str | None:
    """Like shell_script, but the script is the first word after the options that follow -c."""
    wanted = False
    index = 1
    while index < len(words):
        word = words[index]
        if word in ("--", "-"):
            return words[index + 1] if wanted and index + 1 < len(words) else None
        if word.startswith("--"):
            index += 1
        elif word.startswith(("-", "+")):
            wanted = wanted or (word.startswith("-") and "c" in word[1:])
            index += 2 if "o" in word[1:] or "O" in word[1:] else 1
        else:
            return word if wanted else None
    return None


def brace_split(word: str) -> list[str] | None:
    """word with its first `{a,b}` group replaced by each alternative; None if it has no such group."""
    for start, char in enumerate(word):
        if char != "{" or word[:start].endswith("$"):
            continue
        depth = 0
        cuts = [start]
        for end in range(start, len(word)):
            depth += {"{": 1, "}": -1}.get(word[end], 0)
            if depth == 1 and word[end] == ",":
                cuts.append(end)
            if depth == 0:
                if len(cuts) == 1:
                    break
                cuts.append(end)
                return [word[:start] + word[a + 1 : b] + word[end + 1 :] for a, b in zip(cuts, cuts[1:])]
    return None


def expand_braces(args: list[str]) -> list[str] | None:
    """args after brace expansion, in order; None if there would be more than BRACE_LIMIT words."""
    result = list(args)
    index = 0
    while index < len(result):
        if result[index].count("{") > BRACE_LIMIT:  # too slow to expand within the hook's timeout
            return None
        alternatives = brace_split(result[index])
        if alternatives is None:
            index += 1
        else:
            result[index : index + 1] = [word for word in alternatives if word]
            if len(result) > BRACE_LIMIT:
                return None
    return result


def strict_push_targets_main(args: list[str]) -> bool:
    expanded = expand_braces(args)
    if expanded is None:
        return True
    if any(len(w) > 2 and w.startswith("--") and any(o.startswith(w) for o in PUSH_ALL_OPTIONS) for w in expanded):
        return True
    return push_targets_main(expanded)


def strict_actions(text: str, starts: tuple[str | None, ...], depth: int = 0) -> list[tuple[str | None, bool]]:
    """The second reading's version of command_actions, for a command started in any of starts. A commit or
    push gets one action per folder it may act on."""
    actions: list[tuple[str | None, bool]] = []
    if depth > 4:
        return actions
    state = Folders(starts)
    function_next = False  # a `{` now would open a function body
    previous = ""
    for kind, value in scan(text):
        if isinstance(value, list):
            function_next = value[0] == "function"
            previous = ""
            words = state.keywords(value)
            if not words:
                continue
            state.unit()
            words = normalize_names(words)
            rest = words[skip_prefix(words) :]
            if rest and rest[0] in ("cd", "pushd"):
                state.folders = move(state.folders, rest[1]) if len(rest) > 1 else (None,)
            elif rest and rest[0] in SHELLS:
                script = strict_shell_script(rest)
                if script is not None:
                    actions.extend(strict_actions(script, state.folders, depth + 1))
            elif rest and rest[0] == "eval":
                actions.extend(strict_actions(" ".join(rest[1:]), state.folders, depth + 1))
            target = git_target(words)
            if target is not None and target[0] in BLOCKED_SUBCOMMANDS:
                places = state.folders
                for path in target[1]:
                    places = move(places, path)
                to_main = target[0] == "push" and strict_push_targets_main(target[2])
                actions.extend((where, to_main) for where in places)
        elif kind == "nested":
            actions.extend(strict_actions(value, state.folders, depth + 1))
        else:
            if value == "(":
                state.open("(")
            elif value == ")":
                state.close(("(",))  # not across a `case`, whose patterns end in `)`
                function_next = function_next or previous == "("
            elif value == "`":
                if state.scopes[-1].kind == "`":
                    state.close(("`",))
                else:
                    state.open("`")
            elif value == "{":
                state.open("func" if function_next else "{")
            elif value == "}":
                state.close(("{", "func"))
            else:
                state.separator(value)
            if value not in ("(", ")", "\n"):
                function_next = False
            previous = value
    return actions


def acts_on_main(actions: list[tuple[str | None, bool]], root: str) -> bool:
    for folder, to_main in actions:
        if to_main or folder == ANY_FOLDER:
            return True
        if folder is None or not os.path.isdir(folder):
            folder = root
        if current_branch(folder) == PROTECTED:
            return True
    return False


class Unchecked(Exception):
    """The second reading could not judge a command, so it must be blocked; the text says why."""


def strict_blocked(command: str, start: str | None, root: str) -> bool:
    """The second reading's verdict. Raises Unchecked if it fails or takes longer than STRICT_TIMEOUT."""
    verdicts: list[bool] = []
    errors: list[str] = []

    def run() -> None:
        try:
            verdicts.append(acts_on_main(list(dict.fromkeys(strict_actions(command, (start,)))), root))
        except Exception as error:
            errors.append(type(error).__name__)

    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    worker.join(STRICT_TIMEOUT)
    if worker.is_alive():
        raise Unchecked(f"it took longer than {STRICT_TIMEOUT} seconds")
    if not verdicts:
        raise Unchecked(errors[0] if errors else "it stopped without a verdict")
    return verdicts[0]


def bash_blocked(event: dict, root: str) -> bool:
    cwd = event.get("cwd")
    start = resolve(root, cwd) if isinstance(cwd, str) and cwd else root
    command = (event.get("tool_input") or {}).get("command", "")
    if acts_on_main(command_actions(command, start), root):
        return True
    # Second, so that a fault in it can never undo a block by the first reading.
    return strict_blocked(command, start, root)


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
    try:
        blocked = is_blocked(event, root)
    except Unchecked as reason:
        print(
            f"tools/git/guard_main.py could not check this command ({reason}), so it is blocked. To proceed "
            "by hand: make sure it does not commit or push on main, then run it in your own terminal, or "
            "split it into simpler commands.",
            file=sys.stderr,
        )
        return 2
    if blocked:
        print(
            "main is checked out here. Create a new feature branch first "
            "(git switch -c feature/<name>); never edit, commit or push on main. See AGENTS.md.",
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
