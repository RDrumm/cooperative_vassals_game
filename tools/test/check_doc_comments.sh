#!/usr/bin/env bash
# Fails if a GUT test function has no `##` doc comment directly above it (AGENTS.md: every test has a doc
# comment). Covers every `func test_*` (also `static`, and in inner classes) in test_*.gd files.
# "Directly above" means the previous line, ignoring annotation lines such as @warning_ignore, is a `##`
# line at the same indentation, and that run of `##` lines has some text. A blank line or a plain `#`
# comment in between fails. It checks that the comment exists, not what it says.
# Server tests are checked by server/scripts/check-test-docs.ts.
# Usage: bash tools/test/check_doc_comments.sh [<directory or file> ...]  (default: tests)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ $# -eq 0 ]]; then
	cd "$REPO_ROOT"
	set -- tests
fi

files=()
for path in "$@"; do
	if [[ -f "$path" ]]; then
		files+=("$path")
	elif [[ -d "$path" ]]; then
		while IFS= read -r f; do
			files+=("$f")
		done < <(find "$path" -name 'test_*.gd' | sort)
	else
		echo "FAIL: no such file or directory: $path" >&2
		exit 1
	fi
done
if [[ ${#files[@]} -eq 0 ]]; then
	echo "FAIL: no test_*.gd files found in $*." >&2
	exit 1
fi

# Prints "<file>:<line>: <name>" per undocumented test, then "COUNT <tests seen>".
out="$(awk '
	{ sub(/\r$/, "") }
	FNR == 1 { doc = 0; text = 0; indent = "" }
	{
		match($0, /^[ \t]*/)
		lead = substr($0, 1, RLENGTH)
		body = substr($0, RLENGTH + 1)
	}
	body ~ /^##/ {
		if (!doc || lead != indent) { text = 0 }
		doc = 1
		indent = lead
		if (body ~ /^##+[ \t]*[^# \t]/) { text = 1 }
		next
	}
	body ~ /^(@[A-Za-z_]+(\([^)]*\))?[ \t]+)*(static[ \t]+)?func[ \t]+test_/ {
		count++
		if (!doc || !text || lead != indent) {
			name = body
			sub(/^.*func[ \t]+/, "", name)
			sub(/[ \t]*\(.*$/, "", name)
			print FILENAME ":" FNR ": " name
		}
		doc = 0
		next
	}
	body ~ /^@[A-Za-z_]+(\([^)]*\))?[ \t]*$/ { next }
	{ doc = 0 }
	END { print "COUNT " count + 0 }
' "${files[@]}")"

count="$(sed -n 's/^COUNT //p' <<< "$out")"
missing="$(grep -v '^COUNT ' <<< "$out" || true)"
if [[ -n "$missing" ]]; then
	echo "FAIL: these tests have no ## doc comment directly above them:" >&2
	sed 's/^/  /' <<< "$missing" >&2
	exit 1
fi
if [[ "$count" -eq 0 ]]; then
	echo "FAIL: no test functions found in $*." >&2
	exit 1
fi
echo "ok: $count GUT test functions have a doc comment."
