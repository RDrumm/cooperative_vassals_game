#!/usr/bin/env bash
# Self-test for tools/git/main_folder_check.sh (#169): builds a temp origin and clones, puts the main folder in each
# state (up to date, behind, dirty, untracked only, off main, detached, diverged, cannot fetch, no origin/main, broken
# index) and checks the status word and exit code. Also checks that the script never moves HEAD or touches files, that
# every status goes to stdout, and that run from a linked worktree with no argument it reports the primary checkout.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
check="$here/main_folder_check.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

q() { git -C "$1" "${@:2}" > /dev/null 2>&1; }

# commit <repo> <file>: writes and commits a file.
commit() { echo "$2" > "$1/$2" && q "$1" add "$2" && q "$1" commit -m "$2"; }

# expect <description> <status word> <exit code> <check args...>; reads stdout only, where every status goes.
expect() {
	local desc="$1" word="$2" code="$3" out got
	shift 3
	out="$(bash "$check" "$@" 2> /dev/null)"
	got=$?
	if [[ "$got" == "$code" && "$out" == "$word"* ]]; then
		echo "ok: $desc"
	else
		echo "FAIL: $desc (expected $word/$code, got $got: $out)"
		fail=1
	fi
}

# Fresh origin with one commit on main, a main folder cloned from it, and a second clone that pushes to it.
setup() {
	rm -rf "$tmp/origin.git" "$tmp/main" "$tmp/other" "$tmp/wt"
	q "$tmp" init --bare -b main origin.git
	q "$tmp" clone origin.git other
	q "$tmp/other" switch -c main
	commit "$tmp/other" a
	q "$tmp/other" push origin main
	q "$tmp" clone origin.git main
}

setup
expect "up to date" up-to-date 0 "$tmp/main"

commit "$tmp/other" b && q "$tmp/other" push origin main
expect "--no-fetch uses the local origin/main" up-to-date 0 --no-fetch "$tmp/main"
before="$(git -C "$tmp/main" rev-parse HEAD)"
expect "behind origin/main" behind 10 "$tmp/main"
expect "behind, --no-fetch after the fetch" behind 10 --no-fetch "$tmp/main"
out="$(bash "$check" "$tmp/main")"
[[ "$out" == *"merge --ff-only origin/main"* ]] && echo "ok: behind names the fast-forward command" \
	|| { echo "FAIL: behind line lacks the fast-forward command: $out"; fail=1; }
[[ "$(git -C "$tmp/main" rev-parse HEAD)" == "$before" ]] && echo "ok: behind does not move HEAD" \
	|| { echo "FAIL: the check moved HEAD"; fail=1; }
q "$tmp/main" merge --ff-only origin/main
expect "after the caller's fast-forward" up-to-date 0 "$tmp/main"

mkdir -p "$tmp/main/.vscode" && echo x > "$tmp/main/.vscode/x" && echo x > "$tmp/main/new.txt"
expect "untracked files are fine" up-to-date 0 "$tmp/main"
echo changed > "$tmp/main/a"
expect "tracked file changed" dirty 12 "$tmp/main"
[[ "$(cat "$tmp/main/a")" == changed ]] && echo "ok: dirty keeps the change" \
	|| { echo "FAIL: the check discarded a change"; fail=1; }
q "$tmp/main" checkout -- a
echo staged > "$tmp/main/a" && q "$tmp/main" add a
expect "staged change" dirty 12 "$tmp/main"
q "$tmp/main" reset --hard

q "$tmp/main" switch -c feature/x
expect "on another branch" off-main 11 "$tmp/main"
[[ "$(git -C "$tmp/main" symbolic-ref --short HEAD)" == feature/x ]] && echo "ok: off-main does not switch" \
	|| { echo "FAIL: the check switched branches"; fail=1; }
echo changed > "$tmp/main/a"
expect "off main and dirty reports off-main" off-main 11 "$tmp/main"
q "$tmp/main" checkout -- a
q "$tmp/main" switch --detach main
expect "detached HEAD" off-main 11 "$tmp/main"
q "$tmp/main" switch main

commit "$tmp/main" local
expect "local commit not on origin" diverged 14 "$tmp/main"
commit "$tmp/other" c && q "$tmp/other" push origin main
expect "local commit and behind" diverged 14 "$tmp/main"

setup
q "$tmp/main" remote set-url origin "$tmp/missing.git"
expect "origin unreachable" cannot-fetch 13 "$tmp/main"
expect "origin unreachable, --no-fetch" up-to-date 0 --no-fetch "$tmp/main"

setup
q "$tmp/main" worktree add -b feature/wt "$tmp/wt"
out="$(cd "$tmp/wt" && bash "$check")"
code=$?
[[ "$code" == 0 && "$out" == up-to-date* && "$out" != *"/wt "* ]] \
	&& echo "ok: from a worktree with no argument it checks the primary checkout" \
	|| { echo "FAIL: from a worktree: $code $out"; fail=1; }
expect "the worktree itself, given as the folder, is off main" off-main 11 "$tmp/wt"

expect "not a git folder" error 2 "$tmp"
expect "unknown option" error 2 --bogus "$tmp/main"
expect "two folders" error 2 "$tmp/main" "$tmp/other"
expect "empty folder argument" error 2 ""
expect "empty folder argument with --no-fetch" error 2 --no-fetch ""
q "$tmp/main" update-ref -d refs/remotes/origin/main
expect "no origin/main" error 2 --no-fetch "$tmp/main"
q "$tmp/main" fetch origin
printf 'not an index' > "$tmp/main/.git/index"
expect "git status fails on a broken index" error 2 --no-fetch "$tmp/main"
out="$(cd "$tmp" && bash "$check" 2> /dev/null)"
code=$?
[[ "$code" == 2 && "$out" == error* ]] && echo "ok: no argument outside a repository" \
	|| { echo "FAIL: no argument outside a repository: $code $out"; fail=1; }

exit $fail
