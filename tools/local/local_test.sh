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

# json_get reads a dotted path and fails on a missing one.
out="$(echo '{"a":{"b":[{"c":"x"}]},"n":null}' | json_get a.b.0.c)"
[[ "$out" == "x" ]] || { echo "FAIL: json_get did not read a nested value"; fail=1; }
echo '{"n":null}' | json_get n >/dev/null 2>&1
expect "json_get fails on null" 1 $?
echo '{}' | json_get missing.deeper >/dev/null 2>&1
expect "json_get fails on a missing path" 1 $?

# is_count_in_range accepts 1..max only.
is_count_in_range 3 20
expect "count 3 accepted" 0 $?
is_count_in_range 20 20
expect "count at the maximum accepted" 0 $?
for bad in 0 21 -1 abc "" 1.5; do
	is_count_in_range "$bad" 20
	expect "count '$bad' refused" 1 $?
done

# The new scripts check their arguments and the server before touching anything. Port 59999 has no server.
out="$(PORT=59999 bash tools/local/seed.sh abc 2>&1)"
expect "seed refuses an unknown argument" 2 $?
[[ "$out" == *"Usage"* ]] || { echo "FAIL: seed usage message missing"; fail=1; }
out="$(PORT=59999 bash tools/local/seed.sh --sessions 2>&1)"
expect "seed refuses when no server answers" 1 $?
[[ "$out" == *"fresh.sh"* ]] || { echo "FAIL: seed no-server hint missing"; fail=1; }
out="$(bash tools/local/fresh.sh --nope 2>&1)"
expect "fresh refuses an unknown option" 2 $?
out="$(PORT=59999 DATABASE_URL="postgres://u:p@db.example.com/cooperative_vassals" bash tools/local/fresh.sh --yes 2>&1)"
expect "fresh refuses a remote database" 1 $?
[[ "$out" == *"Refusing to reset"* ]] || { echo "FAIL: fresh refusal message missing"; fail=1; }
out="$(bash tools/local/cleanup.sh --nope 2>&1)"
expect "cleanup refuses an unknown option" 2 $?

# The next checks must not touch a live .local-run (pid file, log, sessions list), so they use a temporary one.
tmp="$(mktemp -d)"
real_run_dir="$CV_RUN_DIR"
CV_RUN_DIR="$tmp/run"
CV_PID_FILE="$CV_RUN_DIR/server.pid"
CV_SESSIONS_FILE="$CV_RUN_DIR/sessions-written"
mkdir -p "$CV_RUN_DIR"

# remove_recorded_sessions deletes only the recorded session files (and only paths ending in the session sub-path),
# then .local-run.
mkdir -p "$tmp/cv-client-a/$(dirname "$CV_CLIENT_SESSION_SUBPATH")"
session="$tmp/cv-client-a/$CV_CLIENT_SESSION_SUBPATH"
other="$tmp/other.txt"
echo '{}' >"$session"
echo keep >"$other"
printf '%s\n%s\n' "$session" "$other" >"$CV_SESSIONS_FILE"
remove_recorded_sessions >/dev/null
[[ ! -e "$session" ]] || { echo "FAIL: cleanup left the recorded session file"; fail=1; }
[[ -e "$other" ]] || { echo "FAIL: cleanup deleted a file that is not a session file"; fail=1; }
[[ -d "$tmp/cv-client-a" ]] || { echo "FAIL: cleanup deleted a client folder"; fail=1; }
[[ ! -e "$CV_RUN_DIR" ]] || { echo "FAIL: cleanup left .local-run"; fail=1; }

# A malformed or stale pid file is deleted without killing anything.
mkdir -p "$CV_RUN_DIR"
echo "not-a-pid" >"$CV_PID_FILE"
stop_local_server
[[ ! -e "$CV_PID_FILE" ]] || { echo "FAIL: stop_local_server left a malformed pid file"; fail=1; }

# A pid reused by an unrelated live process is never killed: the pid file names this shell's own sleep, not the server.
sleep 30 &
unrelated=$!
echo "$unrelated" >"$CV_PID_FILE"
pid_is_local_server "$unrelated"
expect "an unrelated process is not the server" 1 $?
recorded_server_pid >/dev/null
expect "an unrelated pid is not a recorded server" 1 $?
stop_local_server
kill -0 "$unrelated" 2>/dev/null || { echo "FAIL: stop_local_server killed an unrelated process"; fail=1; }
[[ ! -e "$CV_PID_FILE" ]] || { echo "FAIL: stop_local_server kept the stale pid file"; fail=1; }
kill "$unrelated" 2>/dev/null

# A process running `node src/index.ts` is recognised, and stop_local_server stops it.
mkdir -p "$tmp/fake/src"
echo 'setTimeout(() => {}, 60000);' >"$tmp/fake/src/index.ts"
(cd "$tmp/fake" && exec node src/index.ts) &
fake=$!
sleep 1
pid_is_local_server "$fake"
expect "a node src/index.ts process is recognised" 0 $?
echo "$fake" >"$CV_PID_FILE"
stop_local_server
sleep 0.5
if kill -0 "$fake" 2>/dev/null; then
	echo "FAIL: stop_local_server did not stop the server process"
	kill -9 "$fake" 2>/dev/null
	fail=1
fi
pid_is_local_server abc
expect "a non-numeric pid is refused" 1 $?

CV_RUN_DIR="$real_run_dir"
CV_PID_FILE="$CV_RUN_DIR/server.pid"
CV_SESSIONS_FILE="$CV_RUN_DIR/sessions-written"
rm -rf "$tmp"

# The client session sub-path matches the project name (Godot puts user data under app_userdata/<config/name>/).
project_name="$(sed -n 's/^config\/name="\(.*\)"$/\1/p' project.godot)"
[[ "$CV_CLIENT_SESSION_SUBPATH" == "Godot/app_userdata/$project_name/session.json" ]] || { echo "FAIL: client session sub-path does not match config/name '$project_name'"; fail=1; }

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
