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

# True when the URL is the compose database: local host, database cooperative_vassals and port CV_DB_PORT.
is_compose_database_url() {
	is_local_database_url "$1" && [[ "$1" =~ :${CV_DB_PORT}/cooperative_vassals([?].*)?$ ]]
}

# Refuses (status 1) the combination of QA_ENABLED=true, the public local QA token and a database that is not the
# local one. CV_ALLOW_QA_ON_NONLOCAL=1 overrides it. Arguments: database URL, QA_ENABLED, QA_TOKEN.
check_qa_safety() {
	if [[ "$2" == "true" && "$3" == "$CV_LOCAL_QA_TOKEN" && "${CV_ALLOW_QA_ON_NONLOCAL:-}" != "1" ]] && ! is_local_database_url "$1"; then
		echo "Refusing to start: DATABASE_URL is not the local database, but the QA API is enabled with the public local QA token (anyone who knows it could use the QA routes). Set your own QA_TOKEN or QA_ENABLED=false. Only if you know why: CV_ALLOW_QA_ON_NONLOCAL=1." >&2
		return 1
	fi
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
