#!/usr/bin/env bash
# Runs gdlint over project code (addons are excluded by .gdlintrc).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$(dirname "${BASH_SOURCE[0]}")/python.sh"

cd "$REPO_ROOT"
"${PYTHON[@]}" -m gdtoolkit.linter scripts tests tools
