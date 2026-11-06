#!/usr/bin/env bash
# Shared settings for the local-run scripts. Source this, do not run it.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/docker-compose.yml"

# Local-only defaults; every one can be overridden from the environment.
CV_DB_PORT="${CV_DB_PORT:-5432}"
CV_LOCAL_DATABASE_URL="postgres://postgres:postgres@127.0.0.1:${CV_DB_PORT}/cooperative_vassals"
# Not a secret: it only works against a server you started on this machine. 16 characters is the server's minimum.
CV_LOCAL_QA_TOKEN="local-dev-qa-token"

export CV_DB_PORT

# True when the URL names a host on this machine and the database this setup creates.
is_local_database_url() {
	[[ "$1" =~ ^postgres(ql)?://[^@/]*@(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/cooperative_vassals([?].*)?$ ]]
}

require_docker() {
	if ! command -v docker >/dev/null 2>&1; then
		echo "Docker is not installed or not on PATH. Install Docker Desktop (Windows) or Docker Engine (Linux)." >&2
		return 1
	fi
	if ! docker info >/dev/null 2>&1; then
		echo "Docker is installed but not running. Start Docker Desktop and try again." >&2
		return 1
	fi
}

compose() {
	docker compose -f "$COMPOSE_FILE" "$@"
}
