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
#   13 cannot-fetch  `git fetch origin` failed
#   14 diverged      main has commits origin/main does not have, so it cannot fast-forward
#   2  error         bad usage, not a git folder, or no origin/main
set -u

fetch=1
folder=""
for arg in "$@"; do
	case "$arg" in
		--no-fetch) fetch=0 ;;
		-h | --help) sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$0"; exit 0 ;;
		-*) echo "error: unknown option $arg" >&2; exit 2 ;;
		*)
			[[ -z "$folder" ]] || { echo "error: more than one folder given" >&2; exit 2; }
			folder="$arg"
			;;
	esac
done

if [[ -z "$folder" ]]; then
	folder="$(git worktree list --porcelain 2> /dev/null | sed -n '1s/^worktree //p')"
	[[ -n "$folder" ]] || { echo "error: not inside a git repository; pass the main folder" >&2; exit 2; }
fi
[[ -d "$folder" ]] || { echo "error: $folder is not a folder" >&2; exit 2; }
git -C "$folder" rev-parse --git-dir > /dev/null 2>&1 || { echo "error: $folder is not a git folder" >&2; exit 2; }

g() { git -C "$folder" "$@"; }

branch="$(g symbolic-ref --quiet --short HEAD 2> /dev/null)"
if [[ "$branch" != "main" ]]; then
	echo "off-main: $folder is on ${branch:-a detached HEAD}, not main; switch it yourself (the check never does)"
	exit 11
fi
if [[ -n "$(g status --porcelain --untracked-files=no 2> /dev/null)" ]]; then
	echo "dirty: $folder has uncommitted changes to tracked files; commit, stash or discard them yourself"
	exit 12
fi
if [[ "$fetch" == 1 ]] && ! GIT_TERMINAL_PROMPT=0 g fetch --quiet origin > /dev/null 2>&1; then
	echo "cannot-fetch: git fetch origin failed in $folder (offline or no access)"
	exit 13
fi
g rev-parse --verify --quiet refs/remotes/origin/main > /dev/null \
	|| { echo "error: $folder has no origin/main" >&2; exit 2; }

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
