#!/usr/bin/env bash
# Runs the QA command-line tool against the local server: tools/local/qa.sh create <id1> <id2> <id3>
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

export QA_URL="${QA_URL:-http://127.0.0.1:${PORT:-3000}}"
export QA_TOKEN="${QA_TOKEN:-$CV_LOCAL_QA_TOKEN}"
cd "$REPO_ROOT/server"
exec npm run --silent qa -- "$@"
