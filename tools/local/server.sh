#!/usr/bin/env bash
# Starts the server against the local database with the QA API enabled (local use only).
# Any variable you set yourself (DATABASE_URL, PORT, QA_TOKEN, ...) wins over the local default.
# The server applies pending migrations at startup, so tools/local/migrate.sh is optional.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

export DATABASE_URL="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
export QA_ENABLED="${QA_ENABLED:-true}"
export QA_TOKEN="${QA_TOKEN:-$CV_LOCAL_QA_TOKEN}"
# Registrations are limited to 10 an hour per IP by default, which gets in the way of repeated local runs.
export REGISTRATION_RATE_LIMIT_PER_HOUR="${REGISTRATION_RATE_LIMIT_PER_HOUR:-1000}"

if ! is_local_database_url "$DATABASE_URL"; then
	echo "Warning: DATABASE_URL does not look like the local database; QA_ENABLED=$QA_ENABLED is still set." >&2
fi
cd "$REPO_ROOT/server"
if [[ ! -d node_modules ]]; then
	echo "Server dependencies are missing; run: cd server && npm ci" >&2
	exit 1
fi
exec npm start
