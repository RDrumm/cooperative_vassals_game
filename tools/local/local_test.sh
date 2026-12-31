#!/usr/bin/env bash
# Checks the local-run scripts without Docker: the local-database check, dev.sh's argument and database refusals,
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

# A fake password for remote hosts, kept out of the URL text so the secrets check does not flag these fixtures.
fake_pw=p

# The local-database check accepts only this setup's database on this machine.
for url in \
	"postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals" \
	"postgresql://postgres:postgres@localhost:5433/cooperative_vassals" \
	"$CV_LOCAL_DATABASE_URL"; do
	is_local_database_url "$url"
	expect "local url accepted: $url" 0 $?
done
for url in \
	"postgres://u:$fake_pw@db.example.com:5432/cooperative_vassals" \
	"postgres://u:$fake_pw@127.0.0.1.example.com/cooperative_vassals" \
	"postgres://u:$fake_pw@evil.com/x@127.0.0.1/cooperative_vassals" \
	"postgres://postgres:postgres@127.0.0.1:5432/postgres" \
	"postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals_prod" \
	"not a url" \
	""; do
	is_local_database_url "$url"
	expect "non-local url refused: $url" 1 $?
done

# The compose-database check also needs the compose port; another local Postgres on a different port is refused.
is_compose_database_url "postgres://postgres:postgres@127.0.0.1:${CV_DB_PORT}/cooperative_vassals"
expect "compose url accepted" 0 $?
is_compose_database_url "postgres://postgres:postgres@127.0.0.1:6543/cooperative_vassals"
expect "other-port local url refused as compose database" 1 $?

# The server start refuses QA with the public token on a non-local database, unless explicitly overridden.
remote="postgres://u:$fake_pw@db.example.com/cooperative_vassals"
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

# The QA API with the public token is refused while the server listens on the network; loopback, a private token and QA off pass.
for host in 0.0.0.0 :: 192.168.1.20 127x0x0x1; do
	check_qa_listen_safety "$host" true "$CV_LOCAL_QA_TOKEN" 2>/dev/null
	expect "QA with public token on LISTEN_HOST=$host refused" 1 $?
done
for host in "" 127.0.0.1 localhost ::1; do
	check_qa_listen_safety "$host" true "$CV_LOCAL_QA_TOKEN"
	expect "QA with public token on loopback host  allowed" 0 $?
done
check_qa_listen_safety 0.0.0.0 true "my-own-long-qa-token"
expect "private token allowed on the network" 0 $?
check_qa_listen_safety 0.0.0.0 false "$CV_LOCAL_QA_TOKEN"
expect "QA off allowed on the network" 0 $?
# The public token here and the one the server refuses must be the same string, or the guard protects nothing.
grep -q "PUBLIC_DEV_QA_TOKEN = \"$CV_LOCAL_QA_TOKEN\"" server/src/config.ts
expect "server/src/config.ts names the same public QA token as common.sh" 0 $?
# json_get reads a dotted path and fails on a missing one.
out="$(echo '{"a":{"b":[{"c":"x"}]},"n":null}' | json_get a.b.0.c)"
[[ "$out" == "x" ]] || { echo "FAIL: json_get did not read a nested value"; fail=1; }
echo '{"n":null}' | json_get n >/dev/null 2>&1
expect "json_get fails on null" 1 $?
echo '{}' | json_get missing.deeper >/dev/null 2>&1
expect "json_get fails on a missing path" 1 $?

# A new invite key reaches the server as it was made (#494). Git Bash rewrites an environment value that starts with "/",
# and plain base64 starts with it for some bytes: all 0xFF bytes give that key, so the random source is replaced with them.
stub_dir="$(mktemp -d)"
echo 'require("node:crypto").randomBytes = (size) => Buffer.alloc(size, 255);' >"$stub_dir/all-ones.cjs"
key="$(
	node() { command node --require "$stub_dir/all-ones.cjs" "$@"; }
	new_invite_code_key
)"
[[ "$key" =~ ^[A-Za-z0-9_-]{43}$ ]] || { echo "FAIL: the new invite key for all 0xFF bytes is not 43 base64url characters"; fail=1; }
INVITE_CODE_KEY="$key" node -e 'process.exit(Buffer.from(process.env.INVITE_CODE_KEY, "base64").equals(Buffer.alloc(32, 255)) ? 0 : 1)'
expect "the server's process reads the new invite key as the same 32 bytes" 0 $?
rm -rf "$stub_dir"
# Without the stub the key is random: two calls differ.
[[ "$(new_invite_code_key)" != "$(new_invite_code_key)" ]] || { echo "FAIL: two new invite keys are the same"; fail=1; }
grep -q '^[[:space:]]*export INVITE_CODE_KEY="${INVITE_CODE_KEY:-$(new_invite_code_key)}"$' tools/local/dev.sh || { echo "FAIL: dev.sh does not make its invite key with new_invite_code_key"; fail=1; }

# is_count_in_range accepts 1..max only.
is_count_in_range 3 20
expect "count 3 accepted" 0 $?
is_count_in_range 20 20
expect "count at the maximum accepted" 0 $?
for bad in 0 21 -1 abc "" 1.5; do
	is_count_in_range "$bad" 20
	expect "count '$bad' refused" 1 $?
done

# dev.sh checks its arguments and the database before touching Docker, the server or any file. Port 59999 has no server,
# and CV_RUN_DIR points at an empty temporary folder so a live .local-run is never read.
none="$(mktemp -d)"
dev() { PORT=59999 CV_RUN_DIR="$none/run" bash tools/local/dev.sh "$@" 2>&1; }
out="$(dev)"
expect "dev.sh without a command prints usage" 2 $?
[[ "$out" == *"dev.sh up"* ]] || { echo "FAIL: dev.sh usage message missing"; fail=1; }
out="$(dev nope)"
expect "dev.sh refuses an unknown command" 2 $?
for bad in 0 4 abc ""; do
	out="$(dev up --players "$bad")"
	expect "up refuses --players '$bad'" 2 $?
done
out="$(dev up --players)"
expect "up refuses --players without a value" 2 $?
out="$(dev up --nope)"
expect "up refuses an unknown option" 2 $?
out="$(dev down --nope)"
expect "down refuses an unknown option" 2 $?
out="$(DATABASE_URL="postgres://u:$fake_pw@db.example.com/cooperative_vassals" dev up)"
expect "up refuses a remote database" 1 $?
[[ "$out" == *"Refusing to reset"* ]] || { echo "FAIL: up refusal message missing"; fail=1; }
out="$(DATABASE_URL="postgres://postgres:postgres@127.0.0.1:6543/cooperative_vassals" dev up)"
expect "up refuses a local database on another port" 1 $?
[[ "$out" == *"Refusing to reset"* ]] || { echo "FAIL: port-mismatch refusal message missing"; fail=1; }
out="$(LISTEN_HOST=0.0.0.0 dev up)"
expect "up refuses the public QA token while listening on the network" 1 $?
[[ "$out" == *"Refusing to start"* ]] || { echo "FAIL: network QA refusal message missing"; fail=1; }
out="$(dev qa pause)"
expect "qa refuses a game command without a current game" 1 $?
[[ "$out" == *"dev.sh up"* ]] || { echo "FAIL: qa no-game hint missing"; fail=1; }
out="$(dev logs)"
expect "logs refuses without a log" 1 $?
rm -rf "$none"

# tile_geometry puts the windows side by side, offset by where the primary monitor starts in the desktop's coordinates.
# Monitor info is "X Y WIDTH HEIGHT": here the primary monitor starts 1920 pixels right of the desktop's left edge.
expect_tile() {
	local got
	got="$(tile_geometry "$1" "$2" "$3")"
	[[ "$got" == "$4" ]] || { echo "FAIL: tile_geometry $1 $2 '$3' gave '$got', expected '$4'"; fail=1; }
}
expect_tile 1 3 "1920 0 2560 1440" "1930 60 620 720"
expect_tile 2 3 "1920 0 2560 1440" "2560 60 620 720"
expect_tile 3 3 "1920 0 2560 1440" "3190 60 620 720"
# Two windows use the same width and gap, starting at the same place.
expect_tile 1 2 "1920 0 2560 1440" "1930 60 620 720"
# A primary monitor that starts 366 pixels below the top of the desktop (another monitor is above it) moves the row down.
expect_tile 1 1 "0 366 1920 1080" "10 426 620 720"
# A narrow monitor shrinks the windows so all three fit: (1366 - 4 * 10) / 3 = 442.
expect_tile 1 3 "0 0 1366 768" "10 60 442 618"
expect_tile 3 3 "0 0 1366 768" "914 60 442 618"
# Never smaller than the minimum size, even on a tiny monitor.
expect_tile 1 3 "0 0 800 600" "10 60 400 450"
expect_tile 1 3 "0 0 800 400" "10 60 400 400"

# The list `up` ends with uses the game's seat numbers, counted from 0 (#208): PlayerN is in seat N-1, so the printed
# number is the one `qa view <seat>` takes. Account names and data folders stay numbered from 1.
got="$(print_seat_list /data id-a id-b id-c)"
want="  seat 0: Player1 (account id-a, data in /data/cv-client-1)
  seat 1: Player2 (account id-b, data in /data/cv-client-2)
  seat 2: Player3 (account id-c, data in /data/cv-client-3)"
[[ "$got" == "$want" ]] || { echo "FAIL: print_seat_list gave:"; echo "$got"; fail=1; }
grep -q '^[[:space:]]*print_seat_list "$CV_CLIENTS_DIR" "${ids\[@\]}"' tools/local/dev.sh || { echo "FAIL: dev.sh up does not print the seats with print_seat_list"; fail=1; }
# That call must be the only seat list: dev.sh itself prints no line with "seat <variable>" or "Player<variable>", so
# an old loop kept beside the call (a second, 1-based list) fails here.
if grep -niE '(echo|printf).*(seat[[:space:]]*[$%]|player\$)' tools/local/dev.sh; then
	echo "FAIL: dev.sh prints seats itself, beside print_seat_list (lines above)"
	fail=1
fi

# Only the QA commands that take a game id get one filled in.
# Read from the QA CLI's help, so a new command that takes a game cannot be left out (#556).
game_commands="$(sed -n 's/^  \([a-z][a-z-]*\) <game>.*/\1/p' server/src/qa-cli.ts | sort -u)"
for cmd in pause wagon town; do
	grep -qx "$cmd" <<<"$game_commands" || { echo "FAIL: the QA help was not read: no $cmd in it"; fail=1; }
done
for cmd in $game_commands; do
	qa_command_needs_game "$cmd"
	expect "qa $cmd takes the current game" 0 $?
done
for cmd in list create --help ""; do
	qa_command_needs_game "$cmd"
	expect "qa '$cmd' does not take the current game" 1 $?
done

# The next checks must not touch a live .local-run (pid file, log, game id, sessions list), so they use a temporary one.
tmp="$(mktemp -d)"
real_run_dir="$CV_RUN_DIR"
CV_RUN_DIR="$tmp/run"
CV_PID_FILE="$CV_RUN_DIR/server.pid"
CV_LOG_FILE="$CV_RUN_DIR/server.log"
CV_SESSIONS_FILE="$CV_RUN_DIR/sessions-written"
CV_CLIENTS_PID_FILE="$CV_RUN_DIR/clients.pids"
CV_GAME_FILE="$CV_RUN_DIR/game"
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

# A run directory holding anything dev.sh did not write keeps that file and itself: no recursive delete.
mkdir -p "$CV_RUN_DIR"
echo keep >"$CV_RUN_DIR/precious.txt"
echo 1 >"$CV_GAME_FILE"
remove_recorded_sessions >/dev/null
[[ -e "$CV_RUN_DIR/precious.txt" ]] || { echo "FAIL: cleanup deleted a file dev.sh did not write"; fail=1; }
[[ ! -e "$CV_GAME_FILE" ]] || { echo "FAIL: cleanup left the game file"; fail=1; }
rm -rf "$CV_RUN_DIR"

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

# Only Godot processes are recognised as client windows, and a clients file naming anything else is left alone.
pid_is_godot_client abc
expect "a non-numeric client pid is refused" 1 $?
sleep 30 &
unrelated=$!
pid_is_godot_client "$unrelated"
expect "an unrelated process is not a client window" 1 $?
echo "$unrelated" >"$CV_CLIENTS_PID_FILE"
stop_local_clients
kill -0 "$unrelated" 2>/dev/null || { echo "FAIL: stop_local_clients killed an unrelated process"; fail=1; }
[[ ! -e "$CV_CLIENTS_PID_FILE" ]] || { echo "FAIL: stop_local_clients kept the clients file"; fail=1; }
kill "$unrelated" 2>/dev/null

CV_RUN_DIR="$real_run_dir"
CV_PID_FILE="$CV_RUN_DIR/server.pid"
CV_LOG_FILE="$CV_RUN_DIR/server.log"
CV_SESSIONS_FILE="$CV_RUN_DIR/sessions-written"
CV_CLIENTS_PID_FILE="$CV_RUN_DIR/clients.pids"
CV_GAME_FILE="$CV_RUN_DIR/game"
rm -rf "$tmp"

# The client session sub-path matches the project name (Godot puts user data under app_userdata/<config/name>/).
project_name="$(sed -n 's/^config\/name="\(.*\)"$/\1/p' project.godot)"
[[ "$CV_CLIENT_SESSION_SUBPATH" == "Godot/app_userdata/$project_name/session.json" ]] || { echo "FAIL: client session sub-path does not match config/name '$project_name'"; fail=1; }

# Seeded sessions record the server the windows use; the client ignores an identity saved for another server (#61).
grep -q '"server_url": "%s"}'"'"' "$2" "$3" "$CV_SERVER_URL"' tools/local/dev.sh || { echo "FAIL: write_session does not save server_url"; fail=1; }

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
