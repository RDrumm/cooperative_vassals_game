#!/usr/bin/env bash
# Applies pending migrations to the local database. DATABASE_URL overrides the local default.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

export DATABASE_URL="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
cd "$REPO_ROOT/server"
if [[ ! -d node_modules ]]; then
	echo "Server dependencies are missing; run: cd server && npm ci" >&2
	exit 1
fi
npm run migrate
