#!/usr/bin/env bash
# Deletes ALL data in the local database (drops the volume) and starts a fresh one. Asks first.
# Refuses unless DATABASE_URL (if set) names the compose database: local host, database cooperative_vassals and port
# CV_DB_PORT, because the volume deleted below is the compose one, whatever the URL says.
# Usage: tools/local/db-reset.sh [--yes]   (--yes skips the prompt, for scripts)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

url="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
if ! is_compose_database_url "$url"; then
	echo "Refusing to reset: DATABASE_URL is not the compose database (127.0.0.1 or localhost, port $CV_DB_PORT, database cooperative_vassals). The reset deletes the compose volume, so the URL must point at it." >&2
	exit 1
fi
echo "Will delete: Docker volume cv-pgdata (database cooperative_vassals, port $CV_DB_PORT, container cv-local-postgres)."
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
