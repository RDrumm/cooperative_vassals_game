#!/usr/bin/env bash
# Checks the local-run scripts without Docker: the local-database check, the reset refusal and cancel paths,
# and the pinned Postgres version and named volume in docker-compose.yml. Exits 1 on any mismatch.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
source tools/local/common.sh
fail=0

# expect <description> <expected exit> <actual exit>
expect() {
	if [[ "$2" -ne "$3" ]]; then
		echo "FAIL: $1 (expected exit $2, got $3)"
		fail=1
	fi
}

# The local-database check accepts only this setup's database on this machine.
for url in \
	"postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals" \
	"postgresql://postgres:postgres@localhost:5433/cooperative_vassals" \
	"$CV_LOCAL_DATABASE_URL"; do
	is_local_database_url "$url"
	expect "local url accepted: $url" 0 $?
done
for url in \
	"postgres://u:p@db.example.com:5432/cooperative_vassals" \
	"postgres://u:p@127.0.0.1.example.com/cooperative_vassals" \
	"postgres://u:p@evil.com/x@127.0.0.1/cooperative_vassals" \
	"postgres://postgres:postgres@127.0.0.1:5432/postgres" \
	"postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals_prod" \
	"not a url" \
	""; do
	is_local_database_url "$url"
	expect "non-local url refused: $url" 1 $?
done

# db-reset.sh refuses a non-local DATABASE_URL before it asks anything or touches Docker.
out="$(DATABASE_URL="postgres://u:p@db.example.com/cooperative_vassals" bash tools/local/db-reset.sh --yes 2>&1)"
expect "reset refuses a remote database" 1 $?
[[ "$out" == *"Refusing to reset"* ]] || { echo "FAIL: reset refusal message missing"; fail=1; }

# Anything other than typing 'reset' cancels, again before Docker is touched.
out="$(printf 'no\n' | bash tools/local/db-reset.sh 2>&1)"
expect "reset cancels on a wrong answer" 1 $?
[[ "$out" == *"Cancelled."* ]] || { echo "FAIL: cancel message missing"; fail=1; }
out="$(bash tools/local/db-reset.sh < /dev/null 2>&1)"
expect "reset cancels on closed input" 1 $?

# The compose-database check also needs the compose port; another local Postgres on a different port is refused.
is_compose_database_url "postgres://postgres:postgres@127.0.0.1:${CV_DB_PORT}/cooperative_vassals"
expect "compose url accepted" 0 $?
is_compose_database_url "postgres://postgres:postgres@127.0.0.1:6543/cooperative_vassals"
expect "other-port local url refused as compose database" 1 $?
out="$(DATABASE_URL="postgres://postgres:postgres@127.0.0.1:6543/cooperative_vassals" bash tools/local/db-reset.sh --yes 2>&1)"
expect "reset refuses a local database on another port" 1 $?
[[ "$out" == *"Refusing to reset"* ]] || { echo "FAIL: port-mismatch refusal message missing"; fail=1; }

# server.sh refuses QA with the public token on a non-local database, unless explicitly overridden.
remote="postgres://u:p@db.example.com/cooperative_vassals"
check_qa_safety "$remote" true "$CV_LOCAL_QA_TOKEN" 2>/dev/null
expect "QA with public token on remote database refused" 1 $?
CV_ALLOW_QA_ON_NONLOCAL=1 check_qa_safety "$remote" true "$CV_LOCAL_QA_TOKEN"
expect "override allows it" 0 $?
check_qa_safety "$CV_LOCAL_DATABASE_URL" true "$CV_LOCAL_QA_TOKEN"
expect "QA on local database allowed" 0 $?
check_qa_safety "$remote" false "$CV_LOCAL_QA_TOKEN"
expect "QA disabled allowed" 0 $?
check_qa_safety "$remote" true "my-own-long-qa-token"
expect "custom token allowed" 0 $?
out="$(DATABASE_URL="$remote" bash tools/local/server.sh 2>&1)"
expect "server.sh refuses to start" 1 $?
[[ "$out" == *"Refusing to start"* ]] || { echo "FAIL: server refusal message missing"; fail=1; }

# The compose file pins a major Postgres version, binds to loopback only and keeps data in a named volume.
grep -Eq '^[[:space:]]+image: postgres:[0-9]+$' docker-compose.yml || { echo "FAIL: postgres image is not pinned to a major version"; fail=1; }
grep -q '"127.0.0.1:' docker-compose.yml || { echo "FAIL: database port is not bound to 127.0.0.1"; fail=1; }
grep -Eq '^volumes:' docker-compose.yml && grep -Eq '^  cv-pgdata:' docker-compose.yml || { echo "FAIL: named volume missing"; fail=1; }

# The local QA token meets the server's minimum length (MIN_QA_TOKEN_LENGTH in server/src/config.ts).
[[ ${#CV_LOCAL_QA_TOKEN} -ge 16 ]] || { echo "FAIL: local QA token is shorter than 16 characters"; fail=1; }

if [[ $fail -eq 0 ]]; then
	echo "local: all checks passed."
fi
exit "$fail"
