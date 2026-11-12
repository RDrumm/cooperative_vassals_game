#!/usr/bin/env bash
# Prints a Markdown size and shape snapshot of the repository at HEAD: files and lines by area, declared test
# counts, the number of scripts under tools/ and, when gh works, open review-item and tracking issues (#145).
# Counts only: no thresholds, nothing fails on growth. The milestone close-out in docs/roadmap.md keeps one
# snapshot per milestone in docs/stats/.
#
# Usage: bash tools/stats/snapshot.sh [--no-gh] [--title TEXT] [repo dir], options in any order.
#   --no-gh       skip the issue counts (the self-test uses it; the section then says "skipped").
#   --title TEXT  added to the heading, for example "Milestone 3" (default: no label).
#   repo dir      the git repository to measure (default: the current directory).
# An unknown option, a second repo dir or a missing --title value prints the usage and exits 2.
#
# Method, so two snapshots compare like with like:
# - Only files committed at HEAD count (git ls-tree). Ignored, untracked and uncommitted files never count, so a
#   build cache or an uncommitted edit cannot change the numbers.
# - Lines are every line of a text file (blank and comment lines too), from git's own numstat against the empty
#   tree. A binary file counts as a file with 0 lines.
# - addons/ (vendored GUT) and lockfiles (package-lock.json, *.lock) get their own rows and are left out of the
#   total, so a GUT upgrade or a dependency bump does not look like growth.
# - Issue counts are live: they are taken when the script runs, not at the commit, and the output says so with
#   the run date (UTC).
# - Tests are counted from the sources, not by running them: GUT tests are lines starting "func test_" in
#   tests/*.gd; server tests are it( or test( calls (with .skip/.only/.todo) in server/test/*.test.ts.
set -euo pipefail

usage() {
	echo "usage: bash tools/stats/snapshot.sh [--no-gh] [--title TEXT] [repo dir]" >&2
	exit 2
}

use_gh=1
title=""
repo=""
while [[ $# -gt 0 ]]; do
	case "$1" in
		--no-gh) use_gh=0 ;;
		--title)
			[[ $# -ge 2 && -n "$2" ]] || usage
			title=": $2"
			shift
			;;
		-*) usage ;;
		*)
			[[ -z "$repo" ]] || usage
			repo="$1"
			;;
	esac
	shift
done
cd "${repo:-.}"
lockfiles='(^|/)package-lock[.]json$|[.]lock$'

empty_tree="$(git hash-object -t tree /dev/null)"
# One "added<TAB>deleted<TAB>path" line per file committed at HEAD; binary files show "-" for the counts.
numstat="$(git -c core.quotepath=off diff --numstat --no-renames "$empty_tree" HEAD)"

# area_row <label> <awk regex on the path> [exclude regex]: prints "| label | files | lines |".
area_row() {
	local label="$1" include="$2" exclude="${3:-^$}"
	awk -F'\t' -v inc="$include" -v exc="$exclude" -v label="$label" '
		$3 ~ inc && $3 !~ exc { files++; if ($1 != "-") lines += $1 }
		END { printf "| %s | %d | %d |\n", label, files, lines }' <<< "$numstat"
}

# count_lines <extended regex> <pathspec...>: number of matching lines in files committed at HEAD.
count_lines() {
	local pattern="$1"
	shift
	{ git grep -h -c -E "$pattern" HEAD -- "$@" || true; } | awk '{ n += $1 } END { print n + 0 }'
}

commit="$(git rev-parse --short=7 HEAD)"
commit_date="$(git log -1 --format=%cs HEAD)"

echo "# Repository snapshot$title"
echo
echo "Commit $commit ($commit_date). Method: \`tools/stats/snapshot.sh\` header. Files committed at HEAD only."
echo
echo "## Size by area"
echo
echo "| Area | Files | Lines |"
echo "|------|------:|------:|"
area_row '`scripts/` (GDScript)' '^scripts/.*[.]gd$'
area_row '`tests/`' '^tests/'
area_row '`server/src/`' '^server/src/'
area_row '`server/test/`' '^server/test/'
area_row '`tools/`' '^tools/'
area_row '`docs/`' '^docs/'
area_row '`.claude/skills/`' '^[.]claude/skills/'
area_row '`.github/workflows/`' '^[.]github/workflows/'
area_row 'All tracked files except `addons/` and lockfiles' '.' "^addons/|$lockfiles"
area_row '`addons/` (vendored, not in the total)' '^addons/'
area_row 'Lockfiles (`package-lock.json`, `*.lock`; not in the total)' "$lockfiles"
echo
echo "## Tests (declared in the sources, not run)"
echo
echo "| Kind | Count |"
echo "|------|------:|"
echo "| GUT test functions | $(count_lines '^func test_' 'tests/*.gd') |"
echo "| Server test cases | $(count_lines '^[[:space:]]*(it|test)(\.(skip|only|todo))?\(' 'server/test/*.test.ts') |"
echo
echo "## Tools"
echo
echo "| Kind | Count |"
echo "|------|------:|"
tool_scripts="$(git ls-tree -r --name-only HEAD -- tools | grep -E '\.(sh|py)$' || true)"
echo "| Scripts under \`tools/\` (\`.sh\`, \`.py\`) | $(grep -c . <<< "$tool_scripts" || true) |"
echo "| of which self-tests (\`*_test.sh\`) | $(grep -c '_test\.sh$' <<< "$tool_scripts" || true) |"
echo
echo "## Open issues (live when the script runs, not at the commit)"
echo
issue_count() {
	gh issue list --label "$1" --state open --limit 1000 --json number --jq length 2> /dev/null
}
if [[ $use_gh -eq 1 ]] && command -v gh > /dev/null 2>&1 \
	&& review_items="$(issue_count review-item)" && tracking="$(issue_count tracking)"; then
	echo "Counted on $(date -u +%Y-%m-%d) (UTC)."
	echo
	echo "| Label | Open |"
	echo "|-------|-----:|"
	echo "| \`review-item\` | $review_items |"
	echo "| \`tracking\` | $tracking |"
else
	echo "Skipped: gh not available, not signed in, or --no-gh."
fi
