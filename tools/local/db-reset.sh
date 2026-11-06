#!/usr/bin/env bash
# Deletes ALL data in the local database (drops the volume) and starts a fresh one. Asks first.
# Refuses unless DATABASE_URL (if set) names the local cooperative_vassals database.
# Usage: tools/local/db-reset.sh [--yes]   (--yes skips the prompt, for scripts)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

url="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
if ! is_local_database_url "$url"; then
	echo "Refusing to reset: DATABASE_URL does not look like the local database (127.0.0.1/localhost, database cooperative_vassals)." >&2
	exit 1
fi
if [[ "${1:-}" != "--yes" ]]; then
	read -r -p "This deletes every account, game and message in the local database. Type 'reset' to continue: " answer
	if [[ "$answer" != "reset" ]]; then
		echo "Cancelled."
		exit 1
	fi
fi
require_docker
compose down --volumes
compose up -d --wait postgres
echo "Local database reset. The server creates the tables when it starts (or run tools/local/migrate.sh)."
