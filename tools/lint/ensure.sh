#!/usr/bin/env bash
# Installs gdlint at the version pinned in requirements-lint.txt. Safe to run repeatedly.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$(dirname "${BASH_SOURCE[0]}")/python.sh"

pinned="$(sed -n 's/^gdtoolkit==\(.*\)$/\1/p' "$REPO_ROOT/requirements-lint.txt" | tr -d '[:space:]')"
installed="$("${PYTHON[@]}" -m pip show gdtoolkit 2>/dev/null | sed -n 's/^Version: //p' | tr -d '\r' || true)"

if [[ "$installed" == "$pinned" ]]; then
	echo "gdlint $pinned already installed."
else
	echo "Installing gdlint $pinned..."
	"${PYTHON[@]}" -m pip install -q --no-warn-script-location -r "$REPO_ROOT/requirements-lint.txt"
fi
