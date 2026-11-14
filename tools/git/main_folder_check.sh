#!/usr/bin/env bash
# Reports whether the repository's main folder (its primary checkout, where the master chat runs) is on an
# up-to-date `main`. Sessions read project skills from that folder, not from their own worktree (#169), so a stale
# folder means stale skills. Read-only: it may `git fetch`, but never switches, stashes, discards or merges. The
# fast-forward is the caller's job (`/auto-implement` runs it; see .claude/skills/auto-implement/SKILL.md).
#
# Usage: main_folder_check.sh [--no-fetch] [<folder>]
#   <folder>    the main folder. Default: the primary checkout of the repository the current folder belongs to
#               (the first entry of `git worktree list`), so it also works when run from a session's worktree.
#   --no-fetch  compare with the local `origin/main` as it is, without contacting the remote (offline, fast).
#
# Prints one line that starts with the status, and exits with its code:
#   0  up-to-date    on main, no uncommitted changes to tracked files, same commit as origin/main
#   10 behind        as above but behind origin/main; it can fast-forward (the line gives the command)
#   11 off-main      on another branch, or detached HEAD
#   12 dirty         uncommitted changes to tracked files (untracked files are fine)
#   13 cannot-fetch  `git fetch origin` failed or timed out. The fetch never prompts for credentials (no terminal,
#                    askpass or Git Credential Manager prompt; stored credentials still work) and, when `timeout`
#                    is available, is stopped after MAIN_FOLDER_CHECK_FETCH_TIMEOUT seconds (default 60).
#   14 diverged      main has commits origin/main does not have, so it cannot fast-forward
#   2  error         bad usage, not a git folder, git status failed, or no origin/main
# Every status line, `error` included, goes to stdout.
set -u

fetch=1
folder=""
folder_given=0

# err <message>: prints the error status line and exits 2.
err() { echo "error: $1"; exit 2; }
for arg in "$@"; do
	case "$arg" in
		--no-fetch) fetch=0 ;;
		-h | --help) sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$0"; exit 0 ;;
		-*) err "unknown option $arg" ;;
		*)
			[[ "$folder_given" == 0 ]] || err "more than one folder given"
			[[ -n "$arg" ]] || err "the folder argument is empty"
			folder="$arg"
			folder_given=1
			;;
	esac
done

if [[ "$folder_given" == 0 ]]; then
	folder="$(git worktree list --porcelain 2> /dev/null | sed -n '1s/^worktree //p')"
	[[ -n "$folder" ]] || err "not inside a git repository; pass the main folder"
fi
[[ -d "$folder" ]] || err "$folder is not a folder"
git -C "$folder" rev-parse --git-dir > /dev/null 2>&1 || err "$folder is not a git folder"

# --no-optional-locks: `git status` must not take the index lock or rewrite the index in the main folder, where
# the designer or another session may be working (it runs at every session start through main_folder_warn.sh).
g() { git --no-optional-locks -C "$folder" "$@"; }

branch="$(g symbolic-ref --quiet --short HEAD 2> /dev/null)"
if [[ "$branch" != "main" ]]; then
	echo "off-main: $folder is on ${branch:-a detached HEAD}, not main; switch it yourself (the check never does)"
	exit 11
fi
changes="$(g status --porcelain --untracked-files=no 2> /dev/null)" || err "git status failed in $folder (broken index?)"
if [[ -n "$changes" ]]; then
	echo "dirty: $folder has uncommitted changes to tracked files; commit, stash or discard them yourself"
	exit 12
fi
if [[ "$fetch" == 1 ]]; then
	# No credential prompts: an empty GIT_ASKPASS also hides core.askPass and SSH_ASKPASS from git.
	no_prompt=(env GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GIT_ASKPASS=)
	wait_limit="${MAIN_FOLDER_CHECK_FETCH_TIMEOUT:-60}"
	[[ "$wait_limit" =~ ^[1-9][0-9]*$ ]] || err "MAIN_FOLDER_CHECK_FETCH_TIMEOUT must be a whole number of seconds"
	bound=()
	command -v timeout > /dev/null 2>&1 && bound=(timeout "$wait_limit")
	"${bound[@]}" "${no_prompt[@]}" git -C "$folder" fetch --quiet origin > /dev/null 2>&1
	code=$?
	if [[ "$code" == 124 && "${#bound[@]}" != 0 ]]; then
		echo "cannot-fetch: git fetch origin in $folder timed out after ${wait_limit}s"
		exit 13
	elif [[ "$code" != 0 ]]; then
		echo "cannot-fetch: git fetch origin failed in $folder (offline, no access, or credentials needed)"
		exit 13
	fi
fi
g rev-parse --verify --quiet refs/remotes/origin/main > /dev/null \
	|| err "$folder has no origin/main"

behind="$(g rev-list --count main..origin/main)"
ahead="$(g rev-list --count origin/main..main)"
head="$(g rev-parse --short main)"
if [[ "$ahead" != 0 ]]; then
	echo "diverged: main in $folder has $ahead commit(s) not on origin/main ($behind behind); it cannot fast-forward"
	exit 14
fi
if [[ "$behind" != 0 ]]; then
	echo "behind: main in $folder is at $head, $behind commit(s) behind origin/main;" \
		"fast-forward with: git -C \"$folder\" merge --ff-only origin/main"
	exit 10
fi
echo "up-to-date: $folder is on main at $head, same as origin/main"
exit 0
