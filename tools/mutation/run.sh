#!/usr/bin/env bash
# Runs the saved mutation list, tools/mutation/mutants.json (issue #194; step 3 of the milestone
# close-out in docs/roadmap.md). Each mutant is applied, its tests are run, and the file is restored;
# several run side by side, each in its own copy of the folder.
# Usage: bash tools/mutation/run.sh [--since <ref>] [--only <id,...>] [--jobs <n>] [--list]
# Needs Node (.node-version). Server mutants need `npm ci` in server/ and TEST_DATABASE_URL; client
# mutants need Godot (bash tools/godot/ensure.sh).
# The list format, restore rules and exit codes are in the header of server/scripts/mutate.ts, which
# does the work (it lives there so `npm run lint` type-checks it).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Hand node this same bash: on Windows a plain "bash" may resolve to another one (WSL).
this_bash="$BASH"
if command -v cygpath > /dev/null 2>&1; then
	this_bash="$(cygpath -w "$BASH")"
fi
export MUTATION_BASH="${MUTATION_BASH:-$this_bash}"
exec node "$root/server/scripts/mutate.ts" "$@"
