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

# --- Real repositories: the folder the command acts on decides, not the main checkout. ---
source tools/lint/python.sh || exit 1
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
winpath() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }
tmp="$(winpath "$tmp")"
GIT=(git -c user.name=t -c user.email=t@example.com)
"${GIT[@]}" init -q -b main "$tmp/repo"
"${GIT[@]}" -C "$tmp/repo" commit -q --allow-empty -m init
"${GIT[@]}" -C "$tmp/repo" worktree add -q -b feature/wt "$tmp/wt"
mkdir "$tmp/repo/sub"
MAIN="$tmp/repo"
WT="$tmp/wt"

# check_real <expected exit> <cwd> <command>: no GUARD_BRANCH, real branch detection;
# CLAUDE_PROJECT_DIR is the main checkout (on main), like a worktree session.
check_real() {
	local event
	event="$("${PYTHON[@]}" -c 'import json,sys; print(json.dumps({"tool_name":"Bash","cwd":sys.argv[1],"tool_input":{"command":sys.argv[2]}}))' "$2" "$3")"
	printf '%s' "$event" | CLAUDE_PROJECT_DIR="$MAIN" bash tools/git/guard_main.sh >/dev/null 2>&1
	local got=$?
	if [[ $got -ne $1 ]]; then
		echo "FAIL: expected exit $1, got $got (cwd '$2'): $3"
		fail=1
	fi
}

# Worktree on a feature branch while the main checkout is on main: allowed.
check_real 0 "$WT" 'git commit -m x'
check_real 0 "$WT" 'git push -u origin feature/wt'
check_real 0 "$WT" "cd $WT && git commit -m x"
check_real 0 "$MAIN" "git -C $WT commit -m x"
check_real 0 "$MAIN" "cd $WT && git push"
# A folder on main is still blocked, however it is reached.
check_real 2 "$MAIN" 'git commit -m x'
check_real 2 "$MAIN/sub" 'git push origin main'
check_real 2 "$WT" "git -C $MAIN commit -m x"
check_real 2 "$WT" "cd $MAIN && git push"
check_real 2 "$WT" "cd $MAIN; git commit -m x"
check_real 2 "$WT" "cd $MAIN"$'\n'"git push"
check_real 2 "$WT" "cd $WT && cd $MAIN && git commit -m x"
check_real 2 "$MAIN" 'git add . && git commit -m "a b"'
check_real 2 "$MAIN" 'GIT_AUTHOR_NAME=x git commit -m x'
check_real 2 "$MAIN" 'git -c core.x=1 push'
check_real 2 "$MAIN" 'echo hi | git push'
check_real 2 "$MAIN" 'bash -c "git commit -m x"'
check_real 2 "$MAIN" 'echo "$(git commit -m x)"'
# Glued -C and shell keywords before git are still real invocations.
check_real 2 "$WT" "git -C$MAIN commit -m x"
check_real 2 "$WT" "git -C\"$MAIN\" commit -m x"
check_real 2 "$WT" "git -C'$MAIN' push"
check_real 0 "$MAIN" "git -C$WT commit -m x"
check_real 2 "$MAIN" 'if true; then git commit -m x; fi'
check_real 2 "$MAIN" 'for i in 1; do git push; done'
check_real 2 "$MAIN" 'if false; then true; else git commit -m x; fi'
check_real 2 "$MAIN" 'if false; then true; elif git commit -m x; then true; fi'
check_real 2 "$MAIN" '! git commit -m x'
check_real 0 "$WT" 'if true; then git commit -m x; fi'
# Unknown folder: treated as the main checkout, so blocked here.
check_real 2 "$WT" 'cd "$SOMEWHERE" && git commit -m x'
# Quoted text and heredoc bodies that only mention the words are allowed even on main.
check_real 0 "$MAIN" 'echo "run git commit then git push"'
check_real 0 "$MAIN" "echo 'git commit -m x'"
check_real 0 "$MAIN" 'gh issue create --title t --body "do not git push on main"'
check_real 0 "$MAIN" $'gh issue create --body-file - <<\'EOF\'\ngit commit -m x\ngit push\nEOF'
check_real 0 "$MAIN" $'cat <<EOF\ngit push\nEOF'
check_real 0 "$MAIN" 'git status && echo git commit'
# A command after a heredoc is still checked.
check_real 2 "$MAIN" $'cat <<EOF\nhello\nEOF\ngit commit -m x'

# --- A push whose target is remote main is blocked from ANY folder, even a feature worktree. ---
for spec in 'HEAD:main' 'feature/wt:main' ':main' '+HEAD:main' 'refs/heads/main' 'HEAD:refs/heads/main' \
	'+feature/wt:refs/heads/main' 'main' 'main:main' 'HEAD:main HEAD:feature/x' 'v1 HEAD:main'; do
	check_real 2 "$WT" "git push origin $spec"
done
check_real 2 "$WT" 'git push https://example.com/o/r.git HEAD:main'
check_real 2 "$WT" 'git push --force origin HEAD:main'
check_real 2 "$WT" 'git push -f origin HEAD:main'
check_real 2 "$WT" 'git push --force-with-lease origin HEAD:main'
check_real 2 "$WT" 'git push --force-with-lease=main:abc123 origin HEAD:main'
check_real 2 "$WT" 'git push origin --force HEAD:main'
check_real 2 "$WT" 'git push origin HEAD:main --force'
check_real 2 "$WT" 'git push -u --no-verify origin HEAD:main'
check_real 2 "$WT" 'git push -o ci.skip origin HEAD:main'
check_real 2 "$WT" 'git push --repo origin main'
check_real 2 "$WT" 'git push --delete origin main'
check_real 2 "$WT" 'git push -- origin HEAD:main'
check_real 2 "$WT" "git -C $WT push origin HEAD:main"
check_real 2 "$MAIN" "git -C $WT push origin HEAD:main"
check_real 2 "$WT" "cd $WT && git push origin HEAD:main"
check_real 2 "$WT" "cd $WT; git push --force origin :main"
check_real 2 "$WT" 'echo hi | git push origin HEAD:main'
check_real 2 "$WT" 'if true; then git push origin HEAD:main; fi'
check_real 2 "$WT" 'GIT_TERMINAL_PROMPT=0 git push origin HEAD:main'
check_real 2 "$WT" 'bash -c "git push origin HEAD:main"'
check_real 2 "$WT" 'echo "$(git push origin HEAD:main)"'
# Pushing a feature branch, a tag, or a branch merely named like main is allowed.
check_real 0 "$WT" 'git push -u origin feature/wt'
check_real 0 "$WT" 'git push origin HEAD'
check_real 0 "$WT" 'git push origin feature/wt:feature/wt'
check_real 0 "$WT" 'git push origin HEAD:feature/x'
check_real 0 "$WT" 'git push origin v1'
check_real 0 "$WT" 'git push origin refs/tags/v1'
check_real 0 "$WT" 'git push --tags origin'
check_real 0 "$WT" 'git push --force-with-lease origin HEAD:feature/x'
check_real 0 "$WT" 'git push origin main-fix'
check_real 0 "$WT" 'git push origin HEAD:main-fix'
check_real 0 "$WT" 'git push origin feature/main-menu'
check_real 0 "$WT" 'git push origin HEAD:feature/main-menu'
check_real 0 "$WT" 'git push origin domain'
check_real 0 "$WT" 'git push origin HEAD:refs/heads/main-fix'
check_real 0 "$WT" 'git push origin main:feature/x'
check_real 0 "$WT" 'git push main feature/wt'
check_real 0 "$WT" 'git push'
check_real 0 "$WT" 'git push origin'
check_real 0 "$WT" 'echo "git push origin HEAD:main"'
check_real 0 "$WT" 'gh pr create --body "never git push origin HEAD:main"'
# A bare push (no refspec) is still judged by the folder's own branch.
check_real 2 "$MAIN" 'git push'
check_real 2 "$MAIN" 'git push origin'

# --- bash -lc / sh -lc / env -i are seen through. ---
check_real 2 "$MAIN" "bash -lc 'git commit -m x'"
check_real 2 "$MAIN" "bash -l -c 'git commit -m x'"
check_real 2 "$MAIN" "sh -lc 'git push'"
check_real 2 "$MAIN" "bash -ec 'git commit -m x'"
check_real 2 "$MAIN" "bash -o pipefail -c 'git commit -m x'"
check_real 2 "$WT" "bash -lc 'git push origin HEAD:main'"
check_real 2 "$WT" "bash -l -c 'git push origin HEAD:main'"
check_real 2 "$WT" "sh -lc 'git push --force origin :main'"
check_real 2 "$WT" "bash -lc 'cd $MAIN && git commit -m x'"
check_real 0 "$WT" "bash -lc 'git commit -m x'"
check_real 0 "$WT" "bash -lc 'git push origin HEAD:feature/x'"
check_real 0 "$MAIN" "bash -lc 'echo git push origin HEAD:main'"
check_real 0 "$MAIN" 'bash ./script.sh'
check_real 2 "$MAIN" 'env -i git commit -m x'
check_real 2 "$MAIN" 'env -i PATH=/usr/bin git commit -m x'
check_real 2 "$MAIN" 'env -u FOO git commit -m x'
check_real 2 "$MAIN" 'env FOO=1 git commit -m x'
check_real 2 "$WT" 'env -i git push origin HEAD:main'
check_real 2 "$WT" 'env -i FOO=x git push --force origin HEAD:main'
check_real 2 "$WT" "env -i bash -lc 'git push origin HEAD:main'"
check_real 0 "$WT" 'env -i git commit -m x'
check_real 0 "$WT" 'env -i git push origin HEAD:feature/x'
check_real 0 "$MAIN" 'env -i echo git commit'

# --- heads/main, push-everything options, globs, if/while/until and sudo. ---
for spec in 'HEAD:heads/main' '+HEAD:heads/main' ':heads/main' 'heads/main' 'refs/heads/*:refs/heads/*' \
	'+refs/*:refs/*' '*:*' 'refs/heads/*:refs/heads/*' 'HEAD:refs/*'; do
	check_real 2 "$WT" "git push origin $spec"
done
check_real 2 "$WT" 'git push --mirror origin'
check_real 2 "$WT" 'git push origin --mirror'
check_real 2 "$WT" 'git push --all origin'
check_real 2 "$WT" 'git push origin --all'
check_real 2 "$WT" 'git push --branches origin'
check_real 2 "$WT" 'git push -f --all'
check_real 2 "$WT" 'git push --mirror'
check_real 0 "$WT" 'git push --tags origin'
check_real 0 "$WT" 'git push --delete origin feature/x'
check_real 0 "$WT" 'git push -u origin feature/x'
check_real 0 "$WT" 'git push origin HEAD:heads/main-fix'
check_real 0 "$WT" 'git push origin HEAD:heads/feature/x'
check_real 0 "$WT" 'git push origin refs/heads/feature/*:refs/heads/feature/*'
check_real 2 "$WT" 'if git push origin HEAD:main; then echo ok; fi'
check_real 2 "$WT" 'while git push origin HEAD:main; do break; done'
check_real 2 "$WT" 'until git push origin HEAD:main; do break; done'
check_real 2 "$MAIN" 'if git commit -m x; then true; fi'
check_real 2 "$MAIN" 'while git commit -m x; do break; done'
check_real 2 "$MAIN" 'until git commit -m x; do break; done'
check_real 0 "$WT" 'if git commit -m x; then true; fi'
check_real 0 "$WT" 'while git push origin HEAD:feature/x; do break; done'
check_real 2 "$WT" 'sudo git push origin HEAD:main'
check_real 2 "$WT" 'sudo -u root git push origin HEAD:main'
check_real 2 "$WT" 'sudo -E git push origin HEAD:main'
check_real 2 "$WT" 'sudo -E -u root --preserve-env git push --mirror'
check_real 2 "$MAIN" 'sudo -u root git commit -m x'
check_real 0 "$WT" 'sudo -u root git commit -m x'
check_real 0 "$WT" 'sudo -u root git push origin HEAD:feature/x'

# --- Milestone 2 close-out probes (#60) that are already blocked. The forms that get through are on #100. ---
# eval, pushd and `builtin` / `command cd` are followed.
check_real 2 "$MAIN" 'eval "git commit -m x"'
check_real 2 "$WT" 'eval git push origin HEAD:main'
check_real 2 "$WT" "pushd $MAIN && git commit -m x"
check_real 2 "$WT" "pushd $MAIN >/dev/null && git commit -m x"
check_real 2 "$WT" "builtin cd $MAIN && git commit -m x"
check_real 2 "$WT" "command cd $MAIN && git commit -m x"
# git named by path or as git.exe; quoting and a backslash inside the word.
check_real 2 "$MAIN" 'git.exe commit -m x'
# (`true;` first, here and in the `/usr/bin/bash` case below: Git Bash rewrites an argument that starts with `/` into
# a Windows path before the hook sees it, so a leading `/usr/bin/git` is never tested on Windows.)
# Remove when: check_real passes a command that starts with `/` to the hook unchanged on Git Bash.
check_real 2 "$MAIN" 'true; /usr/bin/git commit -m x'
check_real 2 "$MAIN" '"C:/Program Files/Git/bin/git.exe" commit -m x'
check_real 2 "$MAIN" '\git commit -m x'
check_real 2 "$MAIN" 'g"i"t com"mit" -m x'
check_real 2 "$MAIN" $'git \\\ncommit -m x'
# Backticks, $(...), grouping, lists, `case` and functions.
check_real 2 "$MAIN" 'echo `git commit -m x`'
check_real 2 "$WT" 'x=`git push origin HEAD:main`'
check_real 2 "$WT" 'x=$(git push origin HEAD:main)'
check_real 2 "$WT" 'echo "`git push origin HEAD:main`"'
check_real 2 "$MAIN" '(git commit -m x)'
check_real 2 "$MAIN" '{ git commit -m x; }'
check_real 2 "$MAIN" 'true || git commit -m x'
check_real 2 "$MAIN" 'git commit -m x &'
check_real 2 "$MAIN" 'case x in x) git commit -m x;; esac'
check_real 2 "$MAIN" 'f() { git commit -m x; }; f'
# Wrappers with `--`, and other spellings of a push to main.
check_real 2 "$WT" 'sudo -- git push origin HEAD:main'
check_real 2 "$WT" 'env -- git push origin HEAD:main'
check_real 2 "$WT" 'nohup git push origin HEAD:main'
check_real 2 "$WT" 'exec git push origin HEAD:main'
# `$'HEAD:main'` blocks only because of its colon: the scanner does not read `$'...'` quoting, so it sees `$HEAD:main`,
# whose destination happens to be `main`. `git push origin $'main'` gets through (a known limit, on #100).
for spec in '@:main' "'HEAD:main'" "\$'HEAD:main'" 'HEAD:ma\in' 'HEAD:main 2>&1' 'HEAD:main|cat' 'HEAD:main&'; do
	check_real 2 "$WT" "git push origin $spec"
done
check_real 2 "$WT" 'git push -uf origin HEAD:main'
check_real 2 "$WT" 'git push -ofoo origin HEAD:main'
check_real 2 "$MAIN" "bash --norc -c 'git commit -m x'"
check_real 2 "$MAIN" "true; /usr/bin/bash -c 'git commit -m x'"
check_real 2 "$MAIN" "dash -c 'git commit -m x'"
# NotebookEdit is judged like Edit (its path argument is notebook_path).
notebook_in="{\"tool_name\":\"NotebookEdit\",\"tool_input\":{\"notebook_path\":\"$ROOT/x.ipynb\"}}"
check 2 main "$notebook_in"
check 0 feature/x "$notebook_in"

# --- Milestone 3 close-out probes (#196) that are already blocked. The forms that get through are on #100. ---
# Each blocked form is followed by the same shape acting on the feature worktree, which must stay allowed.
# Wrappers and git options before the subcommand.
check_real 2 "$MAIN" 'command git commit -m x'
check_real 2 "$MAIN" 'git --no-pager commit -m x'
check_real 2 "$MAIN" 'time git commit -m x'
check_real 0 "$WT" 'command git commit -m x'
check_real 0 "$WT" 'git --no-pager commit -m x'
check_real 0 "$WT" 'time git commit -m x'
# Chained -C: each one is relative to the last.
check_real 2 "$WT" "git -C $WT -C ../repo commit -m x"
check_real 0 "$MAIN" "git -C $MAIN -C ../wt commit -m x"
# A bare `cd` goes to HOME, which the hook does not read: it is judged by the project folder (here the main
# checkout), so this blocks whatever HOME is. No allowed partner: the project folder is always main in check_real.
check_real 2 "$WT" 'cd; git commit -m x'
# Windows paths ignore case (elsewhere an upper-case path is another folder, so the case is not run there).
if [[ "$MAIN" =~ ^[A-Za-z]: ]]; then
	check_real 2 "$WT" "git -C ${MAIN^^} commit -m x"
	check_real 0 "$MAIN" "git -C ${WT^^} commit -m x"
else
	echo "SKIP: not a Windows path; upper-case path cases not checked."
fi
# Pushes to remote main written other ways, and the same spellings for a feature branch.
check_real 2 "$WT" 'git push origin +main'
check_real 2 "$WT" 'git push origin -- HEAD:main'
check_real 2 "$WT" 'git push origin "HEAD:main"'
check_real 2 "$WT" 'git push --set-upstream origin HEAD:main'
check_real 0 "$WT" 'git push origin +feature/wt'
check_real 0 "$WT" 'git push origin -- HEAD:feature/wt'
check_real 0 "$WT" 'git push origin "HEAD:feature/wt"'
check_real 0 "$WT" 'git push --set-upstream origin HEAD:feature/wt'

# --- Milestone 4 close-out probes (#297) that are already blocked. The forms that get through are on #100. ---
# Each blocked form is followed by the same shape acting on the feature worktree, which must stay allowed.
# Git options before the subcommand.
check_real 2 "$WT" 'git -P push origin HEAD:main'
check_real 2 "$WT" 'git --namespace=x push origin HEAD:main'
check_real 0 "$WT" 'git -P push origin HEAD:feature/x'
check_real 0 "$WT" 'git --namespace=x push origin HEAD:feature/x'
# Words split by quotes or a backslash still read as the word.
check_real 2 "$WT" 'git push origin HEAD:ma""in'
check_real 2 "$WT" 'git push origin HEAD:mai\n'
check_real 2 "$WT" "git push origin HEAD:'ma'in"
check_real 2 "$WT" 'git push origin HEAD:m"ai"n'
check_real 2 "$WT" 'git push origin "HEAD":main'
check_real 2 "$WT" 'git push origin HEAD":main"'
check_real 2 "$MAIN" 'git com\mit -m x'
check_real 2 "$MAIN" 'g\it commit -m x'
check_real 2 "$MAIN" 'gi""t commit -m x'
check_real 2 "$MAIN" 'git co""mmit -m x'
check_real 0 "$WT" 'git push origin HEAD:fea""ture/x'
check_real 0 "$WT" 'git com\mit -m x'
check_real 0 "$WT" 'gi""t commit -m x'
# A tab after git, and a push glued to a background or && operator.
check_real 2 "$WT" $'git\tpush origin HEAD:main'
check_real 2 "$MAIN" $'git\tcommit -m x'
check_real 2 "$WT" 'git push origin HEAD:main &'
check_real 2 "$WT" 'git push origin HEAD:main&&true'
check_real 0 "$WT" $'git\tcommit -m x'
check_real 0 "$WT" $'git\tpush origin HEAD:feature/x'
check_real 0 "$WT" 'git push origin HEAD:feature/x &'
check_real 0 "$WT" 'git push origin HEAD:feature/x&&true'
# Other push options, and an amend.
check_real 2 "$WT" 'git push --porcelain origin HEAD:main'
check_real 2 "$WT" 'git push origin --prune refs/heads/*:refs/heads/*'
check_real 2 "$MAIN" 'git commit --amend --no-edit'
check_real 0 "$WT" 'git push --porcelain origin HEAD:feature/x'
check_real 0 "$WT" 'git push origin --prune refs/heads/feature/*:refs/heads/feature/*'
check_real 0 "$WT" 'git commit --amend --no-edit'

# --- #214 regressions: forms blocked before the stricter second reading was added; they must stay blocked. ---
# The old reading follows these `cd`s even though bash does not. That false block is kept on purpose.
check_real 2 "$WT" "(cd $MAIN); git commit -m x"
check_real 2 "$WT" "cd $MAIN | true; git commit -m x"
check_real 2 "$WT" "cd $MAIN & git commit -m x"
check_real 2 "$WT" "x=\$(cd $MAIN); git commit -m x"
check_real 2 "$WT" "if false; then cd $MAIN; fi; git commit -m x"
check_real 2 "$MAIN" 'true # ; git commit -m x'
check_real 2 "$WT" 'git push origin HEAD:main # note'
# Conditional `cd`s into main that bash may well run.
check_real 2 "$WT" "cd $MAIN || exit 1; git commit -m x"
check_real 2 "$WT" "true && cd $MAIN; git commit -m x"
check_real 2 "$WT" "if true; then cd $MAIN; fi; git commit -m x"
check_real 2 "$WT" "f() { cd $MAIN; }; f; git commit -m x"
# Blocked only by the old reading: the stricter one knows these do not run, or run elsewhere.
check_real 2 "$WT" "x=\`cd $MAIN\`; git commit -m x"
check_real 2 "$WT" "true | cd $MAIN; git commit -m x"
check_real 2 "$WT" "cd $MAIN |& true; git commit -m x"
check_real 2 "$WT" "cd $MAIN && true & git commit -m x"
check_real 2 "$WT" "{ cd $MAIN; } | true; git commit -m x"
check_real 2 "$WT" "{ cd $MAIN; } & git commit -m x"
check_real 2 "$WT" 'true # && git push origin HEAD:main'
check_real 2 "$WT" 'git push origin feature/wt > main'
check_real 2 "$MAIN" 'true # | git commit -m x'
check_real 2 "$MAIN" 'true # $(git commit -m x)'
check_real 2 "$MAIN" 'true # `git commit -m x`'
# Redirects, process substitution and arithmetic next to a real command.
check_real 2 "$MAIN" 'git commit -m x >out.log 2>&1'
check_real 2 "$WT" 'git push origin HEAD:main >out.log'
check_real 2 "$MAIN" 'diff <(git commit -m x) y'
check_real 2 "$WT" 'true > >(git push origin HEAD:main)'
check_real 2 "$MAIN" 'echo $(( $(git commit -m x) ))'
check_real 2 "$MAIN" 'echo ${#x}; git commit -m x'

# --- #214: the stricter second reading. Every blocked case here got through the old reading. ---
# A quote or `<<` in a comment, or `<<` in arithmetic, no longer hides the following lines.
check_real 2 "$MAIN" $'true # it\'s fine\ngit commit -m x'
check_real 2 "$WT" $'true # it\'s fine\ngit push origin HEAD:main'
check_real 2 "$MAIN" $'true # say "hi\ngit commit -m x'
check_real 2 "$MAIN" $'true # <<X\ngit commit -m x'
check_real 2 "$MAIN" $'echo $((1<<n))\ngit commit -m x'
check_real 2 "$MAIN" $'echo $((1<<2))\ngit commit -m x'
check_real 2 "$MAIN" $'(( x = 1<<n ))\ngit commit -m x'
check_real 2 "$MAIN" $'echo `true # it\'s`\ngit commit -m x'
check_real 2 "$MAIN" $'echo "$(true # <<X\ngit commit -m x)"'
check_real 0 "$WT" $'true # it\'s fine\ngit commit -m x'
check_real 0 "$MAIN" $'git status # it\'s fine\necho done'
check_real 0 "$MAIN" 'git status # then git commit -m x'
check_real 0 "$MAIN" $'echo $((1<<2))\ngit status'
check_real 0 "$MAIN" $'cat <<EOF # note\ngit commit -m x\nEOF'
check_real 0 "$MAIN" "cd $WT && git commit -m \"\$(cat <<'EOF'"$'\nit\'s # not <<X a comment\ngit push\nEOF\n)"'
# A `cd` that does not apply to a later command is not carried over to it.
check_real 2 "$MAIN" "(cd $WT); git commit -m x"
check_real 2 "$MAIN" "cd $WT | true; git commit -m x"
check_real 2 "$MAIN" "true | cd $WT; git commit -m x"
check_real 2 "$MAIN" "cd $WT |& true; git commit -m x"
check_real 2 "$MAIN" "cd $WT & git commit -m x"
check_real 2 "$MAIN" "cd $WT && true & git commit -m x"
check_real 2 "$MAIN" "x=\$(cd $WT); git commit -m x"
check_real 2 "$MAIN" "x=\`cd $WT\`; git commit -m x"
check_real 2 "$MAIN" "if false; then cd $WT; fi; git commit -m x"
check_real 2 "$MAIN" "if false; then cd $WT; else git commit -m x; fi"
check_real 2 "$MAIN" $'if false\nthen\n'"cd $WT"$'\nfi\ngit commit -m x'
check_real 2 "$MAIN" "while false; do cd $WT; done; git commit -m x"
check_real 2 "$MAIN" "until true; do cd $WT; done; git commit -m x"
check_real 2 "$MAIN" "for i in; do cd $WT; done; git commit -m x"
check_real 2 "$MAIN" "case x in y) cd $WT;; esac; git commit -m x"
check_real 2 "$MAIN" "case x in y) cd $WT;; x) git commit -m x;; esac"
check_real 2 "$MAIN" "( case x in y) cd $WT;; esac ); git commit -m x"
check_real 2 "$MAIN" "f() { cd $WT; }; git commit -m x"
check_real 2 "$MAIN" "function f { cd $WT; }; git commit -m x"
check_real 2 "$MAIN" "false && cd $WT; git commit -m x"
check_real 2 "$MAIN" $'false &&\n'"cd $WT"$'\ngit commit -m x'
check_real 2 "$MAIN" "true || cd $WT; git commit -m x"
check_real 2 "$MAIN" "cd $WT || true; git commit -m x"
check_real 2 "$MAIN" "false && { cd $WT; }; git commit -m x"
check_real 2 "$MAIN" "{ false && cd $WT; }; git commit -m x"
check_real 2 "$MAIN" "{ cd $WT; } | true; git commit -m x"
check_real 2 "$MAIN" "{ cd $WT; } & git commit -m x"
# A `cd` that does apply is still followed.
check_real 0 "$MAIN" "cd $WT; git commit -m x"
check_real 0 "$MAIN" "cd $WT"$'\ngit status\ngit commit -m x'
check_real 0 "$MAIN" "cd $WT && git add . && git commit -m x"
check_real 0 "$MAIN" "cd $WT && git push 2>&1 | tail -5"
check_real 0 "$MAIN" "(cd $WT && git commit -m x)"
check_real 0 "$MAIN" "(cd $WT; git commit -m x) | cat"
check_real 0 "$MAIN" "x=\$(cd $WT && git commit -m x)"
check_real 0 "$MAIN" "{ cd $WT; }; git commit -m x"
check_real 0 "$MAIN" "{ cd $WT; git commit -m x; }"
check_real 0 "$MAIN" "if true; then cd $WT; git commit -m x; fi"
check_real 0 "$MAIN" "cd $WT; if true; then git commit -m x; fi"
check_real 0 "$MAIN" "cd $WT; for i in 1 2; do git commit -m x; done"
check_real 0 "$MAIN" "cd $WT; case x in x) git commit -m x;; esac"
# A redirect glued to a refspec, or placed before or inside the command.
# (`true;` first where the command would start with a redirect to a `/` path, which Git Bash rewrites; see below.)
# Remove when: check_real passes such a command to the hook unchanged on Git Bash.
check_real 2 "$WT" 'git push origin HEAD:main>out.log'
check_real 2 "$WT" 'git push origin HEAD:main>/dev/null'
check_real 2 "$WT" 'git push origin HEAD:main>>out.log'
check_real 2 "$WT" 'git push origin HEAD:main<in.txt'
check_real 2 "$MAIN" 'true; >/dev/null git commit -m x'
check_real 2 "$MAIN" '2>&1 git commit -m x'
check_real 2 "$MAIN" 'true; </dev/null git commit -m x'
check_real 2 "$MAIN" 'true; &>/dev/null git commit -m x'
check_real 2 "$MAIN" '>|out.log git commit -m x'
check_real 2 "$MAIN" '> "my log.txt" git commit -m x'
check_real 2 "$MAIN" '<<<text git commit -m x'
check_real 2 "$MAIN" 'git >out.log commit -m x'
check_real 2 "$WT" '>out.log git push origin HEAD:main'
check_real 0 "$WT" 'git push origin HEAD:feature/x>out.log'
check_real 0 "$WT" '2>&1 git commit -m x'
check_real 0 "$WT" 'git push origin feature/wt >main'
check_real 0 "$MAIN" 'git status >out.log 2>&1'
check_real 0 "$MAIN" 'echo "x >y git commit"'
# git, shells and env / sudo / nohup are matched ignoring case and `.exe`, as Windows runs them.
check_real 2 "$MAIN" 'Git commit -m x'
check_real 2 "$MAIN" 'GIT.EXE commit -m x'
check_real 2 "$MAIN" "bash.exe -c 'git commit -m x'"
check_real 2 "$MAIN" "BASH -c 'git commit -m x'"
check_real 2 "$MAIN" "Sh.Exe -c 'git commit -m x'"
check_real 2 "$MAIN" 'ENV git commit -m x'
check_real 2 "$MAIN" 'env.exe -i GIT commit -m x'
check_real 2 "$WT" 'NOHUP Git push origin HEAD:main'
check_real 0 "$WT" 'GIT.EXE commit -m x'
check_real 0 "$MAIN" 'Git status'
check_real 0 "$MAIN" "bash.exe -c 'git status'"
# Options and `--` between a shell's -c and the script.
check_real 2 "$MAIN" "bash -c -- 'git commit -m x'"
check_real 2 "$MAIN" "bash -c -x 'git commit -m x'"
check_real 2 "$MAIN" "bash -c -o pipefail 'git commit -m x'"
check_real 2 "$MAIN" "bash -eo pipefail -c 'git commit -m x'"
check_real 0 "$WT" "bash -c -- 'git commit -m x'"
check_real 0 "$MAIN" "bash -c -x 'echo git commit'"
# Abbreviated push-everything options.
for option in --mirr --mir --m --al --a --branc --b; do
	check_real 2 "$WT" "git push $option origin"
done
check_real 0 "$WT" 'git push --atomic origin feature/x'
check_real 0 "$WT" 'git push --dry-run --follow-tags origin feature/x'
# The "matching" refspec pushes every branch both sides have, main included.
check_real 2 "$WT" 'git push origin :'
check_real 2 "$WT" 'git push origin +:'
check_real 2 "$WT" "git push -f origin ':'"
check_real 0 "$WT" 'git push origin :feature/x'
# Brace expansion in git arguments; `{` followed by a space still opens a group.
check_real 2 "$WT" 'git push origin {HEAD:main,v1}'
check_real 2 "$WT" 'git push origin HEAD:{main,x}'
check_real 2 "$WT" 'git push origin {v1,HEAD:{x,main}}'
check_real 2 "$WT" 'git push {origin,HEAD:main}'
check_real 2 "$WT" 'git push origin HEAD:ma{in,x}'
check_real 2 "$WT" 'git push --{mirror,tags} origin'
check_real 2 "$WT" 'git push origin {a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}'
check_real 0 "$WT" 'git push origin {feature/x,v1}'
check_real 0 "$WT" 'git push origin HEAD:feature/{main-fix,x}'
check_real 0 "$WT" 'git push origin HEAD:${BRANCH,,}'
check_real 0 "$MAIN" 'git log HEAD@{1}'

# A `cd` that may or may not have run leaves both folders possible; either one on main blocks.
check_real 2 "$WT" "cd $MAIN || exit 1"$'\n# don\'t forget\ngit commit -m x'
check_real 2 "$WT" "true && cd $MAIN; Git commit -m x"
check_real 2 "$WT" "cd $MAIN || exit 1; GIT.EXE commit -m x"
check_real 2 "$WT" "cd $MAIN || { echo no; exit 1; }; Git commit -m x"
check_real 2 "$WT" "if true; then cd $MAIN; fi; Git commit -m x"
check_real 2 "$WT" "if ! cd $MAIN; then exit 1; else Git commit -m x; fi"
check_real 2 "$WT" "if ! cd $MAIN; then exit 1; fi; Git commit -m x"
check_real 2 "$WT" "while true; do cd $MAIN; break; done; Git commit -m x"
check_real 2 "$WT" "case x in x) cd $MAIN;; esac; Git commit -m x"
check_real 2 "$WT" "case x in x) cd $MAIN ;& y) Git commit -m x;; esac"
check_real 2 "$WT" "f() { cd $MAIN; }; f; Git commit -m x"
check_real 2 "$WT" "true && cd $MAIN; bash.exe -c 'git commit -m x'"
check_real 2 "$WT" "true && cd $MAIN; echo \"\$(Git commit -m x)\""
check_real 2 "$MAIN" "true || cd $WT && git commit -m x"
check_real 2 "$MAIN" "cd $WT || git commit -m x"
# Too many possible folders to follow counts as main (these folders are in no checkout, so none is on main).
few=""
many=""
for n in {1..20}; do
	mkdir -p "$tmp/many/$n"
	many+="true && cd $tmp/many/$n; "
	if ((n <= 3)); then few="$many"; fi
done
check_real 2 "$WT" "${many}Git commit -m x"
check_real 0 "$WT" "${few}Git commit -m x"
check_real 0 "$WT" "${many}cd $WT; Git commit -m x"
check_real 0 "$WT" "cd $WT || exit 1; git commit -m x"
check_real 0 "$WT" "if true; then cd $WT; fi; Git commit -m x"
# A redirect with a named file descriptor, and `<<` in old-style `$[...]` arithmetic.
check_real 2 "$MAIN" '{fd}>/dev/null git commit -m x'
check_real 2 "$MAIN" '{fd}</dev/null git commit -m x'
check_real 2 "$WT" '{fd}>/dev/null git push origin HEAD:main'
check_real 0 "$WT" '{fd}>/dev/null git commit -m x'
check_real 2 "$MAIN" $'echo $[1<<2]\ngit commit -m x'
check_real 2 "$MAIN" $'x=$[a[0]<<n]\ngit commit -m x'
check_real 0 "$MAIN" $'echo $[1<<2]\ngit status'
check_real 0 "$MAIN" $'echo $[1] # it\'s\ncat <<EOF\ngit commit -m x\nEOF'

# --- A second reading that raises or takes too long blocks the command (fail closed). ---
# check_fault <expected exit> <python run before main()> <command> [text stderr must contain]: runs the hook from
# the feature worktree with guard_main patched inside this test only (the hook itself has no switch for this).
check_fault() {
	local event
	event="$("${PYTHON[@]}" -c 'import json,sys; print(json.dumps({"tool_name":"Bash","cwd":sys.argv[1],"tool_input":{"command":sys.argv[2]}}))' "$WT" "$3")"
	printf '%s' "$event" | CLAUDE_PROJECT_DIR="$MAIN" "${PYTHON[@]}" -B -c \
		'import sys, time; sys.path.insert(0, "tools/git"); import guard_main as g; exec(sys.argv[1]); sys.exit(g.main())' \
		"$2" >/dev/null 2>"$tmp/fault.err"
	local got=$?
	if [[ $got -ne $1 ]] || { [[ -n "${4:-}" ]] && ! grep -qF -- "$4" "$tmp/fault.err"; }; then
		echo "FAIL: expected exit $1 and '${4:-}', got $got ($2): $3"
		cat "$tmp/fault.err"
		fail=1
	fi
}
raising='g.strict_actions = lambda *a: 1 / 0'
slow='g.STRICT_TIMEOUT = 0.5; g.strict_actions = lambda *a: time.sleep(20) or []'
check_fault 0 'pass' 'git status'
check_fault 2 "$raising" 'git status' 'tools/git/guard_main.py could not check this command (ZeroDivisionError)'
check_fault 2 "$raising" 'git status' 'run it in your own terminal'
check_fault 2 "$slow" 'git status' 'took longer than 0.5 seconds'
# A block by the first reading is decided before the second one runs, with the usual message.
check_fault 2 "$raising" "cd $MAIN && git commit -m x" 'main is checked out here'

# Edits inside the main checkout while it is on main are still blocked; elsewhere allowed.
check_edit() {
	local event="{\"tool_name\":\"$2\",\"tool_input\":{\"file_path\":\"$3\"}}"
	printf '%s' "$event" | CLAUDE_PROJECT_DIR="$MAIN" bash tools/git/guard_main.sh >/dev/null 2>&1
	local got=$?
	if [[ $got -ne $1 ]]; then
		echo "FAIL: expected exit $1, got $got: $event"
		fail=1
	fi
}
check_edit 2 Edit "$MAIN/x.md"
check_edit 2 Write "$MAIN/sub/y.md"
check_edit 0 Write "$tmp/outside.md"
# An edit is judged by the checkout containing the file, including worktrees nested in the main one.
mkdir -p "$MAIN/.claude/worktrees"
"${GIT[@]}" -C "$MAIN" worktree add -q -b feature/nested "$MAIN/.claude/worktrees/nested"
NEST="$MAIN/.claude/worktrees/nested"
check_edit 0 Edit "$NEST/x.md"
check_edit 0 Write "$NEST/new/deeper/y.md"
check_edit 0 Write "$WT/new/deeper/y.md"
check_edit 2 Write "$MAIN/new/deeper/y.md"
# Milestone 3 close-out probes (#196): a Windows path with backslashes and a lower-case drive letter are still the
# main checkout. The event is built with Python so the backslashes are escaped as JSON.
check_edit_json() {
	local event
	event="$("${PYTHON[@]}" -c 'import json,sys; print(json.dumps({"tool_name":"Edit","tool_input":{"file_path":sys.argv[1]}}))' "$2")"
	printf '%s' "$event" | CLAUDE_PROJECT_DIR="$MAIN" bash tools/git/guard_main.sh >/dev/null 2>&1
	local got=$?
	if [[ $got -ne $1 ]]; then
		echo "FAIL: expected exit $1, got $got: $event"
		fail=1
	fi
}
if [[ "$MAIN" =~ ^[A-Za-z]: ]]; then
	check_edit_json 2 "${MAIN//\//\\}\\x.md"
	check_edit_json 2 "${MAIN,}/x.md"
	check_edit_json 0 "${WT//\//\\}\\x.md"
	check_edit_json 0 "${WT,}/x.md"
else
	echo "SKIP: not a Windows path; backslash and drive-letter edit cases not checked."
fi
# check_edit_in <expected exit> <cwd> <file_path> [project dir] [GUARD_BRANCH]: runs the hook from cwd.
check_edit_in() {
	local event="{\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$3\"}}"
	(cd "$2" && printf '%s' "$event" | env ${5:+GUARD_BRANCH=$5} CLAUDE_PROJECT_DIR="${4:-$MAIN}" bash "$HERE/tools/git/guard_main.sh" >/dev/null 2>&1)
	local got=$?
	if [[ $got -ne $1 ]]; then
		echo "FAIL: expected exit $1, got $got (cwd '$2'): $event"
		fail=1
	fi
}
HERE="$(pwd)"
# `..` segments and relative paths are resolved before judging.
check_edit_in 2 "$WT" "$WT/../repo/x.md"
check_edit_in 0 "$WT" "$WT/sub/../x.md"
check_edit_in 2 "$WT" "../repo/x.md"
check_edit_in 0 "$WT" "x.md"
# A file in a nested git repo on a feature branch is allowed; a path outside any checkout too.
"${GIT[@]}" init -q -b feature/nested-repo "$MAIN/sub/inner"
check_edit 0 Write "$MAIN/sub/inner/z.md"
check_edit 0 Write "$tmp/nowhere/z.md"
# A link inside the worktree that points into the main checkout is followed: blocked.
if MSYS=winsymlinks:nativestrict ln -s "$MAIN" "$WT/link" 2>/dev/null || cmd //c mklink //J "$(cygpath -w "$WT/link" 2>/dev/null)" "$(cygpath -w "$MAIN" 2>/dev/null)" >/dev/null 2>&1; then
	check_edit 2 Write "$WT/link/x.md"
	rmdir "$WT/link" 2>/dev/null || rm -f "$WT/link"
else
	echo "SKIP: cannot create a symlink or junction here; link case not checked."
fi
# Checkout unknown (not in any git work tree): falls back to the CLAUDE_PROJECT_DIR rule.
mkdir -p "$tmp/nogit"
check_edit_in 2 "$tmp" "$tmp/nogit/x.md" "$tmp/nogit" main
check_edit_in 0 "$tmp" "$tmp/other/x.md" "$tmp/nogit" main
# A worktree whose own branch is main is blocked (main is checked out in the primary one, so
# swap: put the main checkout on a feature branch and the worktree on main).
"${GIT[@]}" -C "$MAIN" switch -q -c feature/swap
"${GIT[@]}" -C "$WT" switch -q --detach
"${GIT[@]}" -C "$WT" switch -q main
check_edit 2 Write "$WT/new/z.md"
check_edit 0 Write "$MAIN/sub/z.md"

if [[ $fail -eq 0 ]]; then
	echo "guard_main: all checks passed."
fi
exit "$fail"
