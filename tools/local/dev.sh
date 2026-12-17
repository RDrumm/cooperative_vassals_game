#!/usr/bin/env bash
# The one entry point for running the game locally (database, server, players). See docs/local-run.md.
# Windows only (Git Bash): the Godot windows are opened and closed with Windows tools.
#
#   tools/local/dev.sh up [--players N]   Clean database, server, N signed-in Godot windows (N is 1 to 3, default 2),
#                                         in a 4-seat game. Running it again starts over.
#   tools/local/dev.sh down               Close the windows, stop the server and the database, delete the seeded sessions.
#   tools/local/dev.sh qa <command> ...   The QA CLI against the local server; the game id is filled in for
#                                         every command except list and create. `qa --help` lists the commands.
#   tools/local/dev.sh logs               Follow the server log.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
	sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}

# ---- up ---------------------------------------------------------------------------------------------------------

# Stops the client windows, the server and the seeded sessions this tooling started. Never touches anything else.
teardown() {
	stop_local_clients
	stop_local_server
	remove_recorded_sessions
}

# register <name>: prints "account_id token"
register() {
	local reply
	reply="$(curl -fsS -X POST "$CV_SERVER_URL/accounts" -H 'content-type: application/json' -d "{\"name\":\"$1\"}")"
	printf '%s %s\n' "$(json_get account_id <<<"$reply")" "$(json_get token <<<"$reply")"
}

# write_session <dir> <account id> <token>: saves the sign-in the client reads from its own user-data folder,
# with the server it belongs to (the client ignores an identity saved for another server, #61).
write_session() {
	local file="$1/$CV_CLIENT_SESSION_SUBPATH"
	mkdir -p "$(dirname "$file")"
	printf '{"account_id": "%s", "token": "%s", "server_url": "%s"}' "$2" "$3" "$CV_SERVER_URL" >"$file"
	echo "$file" >>"$CV_SESSIONS_FILE"
}

start_server() {
	export DATABASE_URL="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
	export QA_ENABLED="${QA_ENABLED:-true}"
	export QA_TOKEN="${QA_TOKEN:-$CV_LOCAL_QA_TOKEN}"
	# A new key per start unless one is set: the local database is new each time, so no code outlives its key.
	export INVITE_CODE_KEY="${INVITE_CODE_KEY:-$(node -p 'require("node:crypto").randomBytes(32).toString("base64")')}"
	# The default (10 registrations an hour per IP) gets in the way of repeated local runs.
	export REGISTRATION_RATE_LIMIT_PER_HOUR="${REGISTRATION_RATE_LIMIT_PER_HOUR:-1000}"
	# Local only by default; LISTEN_HOST=0.0.0.0 lets a phone on the home network connect (docs/android.md).
	export LISTEN_HOST="${LISTEN_HOST:-127.0.0.1}"
	check_qa_safety "$DATABASE_URL" "$QA_ENABLED" "$QA_TOKEN"
	check_qa_listen_safety "$LISTEN_HOST" "$QA_ENABLED" "$QA_TOKEN"
	if [[ ! -d "$REPO_ROOT/server/node_modules" ]]; then
		echo "Installing server dependencies (npm ci) ..."
		(cd "$REPO_ROOT/server" && npm ci)
	fi
	mkdir -p "$CV_RUN_DIR"
	# Runs node directly so the recorded pid is the server itself, not an npm wrapper.
	(cd "$REPO_ROOT/server" && exec node src/index.ts) >"$CV_LOG_FILE" 2>&1 &
	local pid=$!
	echo "$pid" >"$CV_PID_FILE"
	echo "Starting the server (pid $pid, log $CV_LOG_FILE) ..."
	local _
	for _ in $(seq 1 60); do
		# Check the child first: /health answering is only proof of OUR server while our process is alive.
		if ! kill -0 "$pid" 2>/dev/null; then
			echo "The server exited while starting. Last log lines:" >&2
			tail -n 20 "$CV_LOG_FILE" >&2
			rm -f "$CV_PID_FILE"
			return 1
		fi
		server_is_up && return 0
		sleep 0.5
	done
	echo "The server did not answer /health within 30 seconds. See $CV_LOG_FILE." >&2
	return 1
}

# launch_client <number> <count> <dir> <monitor info>: opens window <number> of <count>, one Godot window whose user-data
# folder is <dir>, so it keeps its own sign-in. The monitor info is the output of primary_monitor_info.
launch_client() {
	local number="$1" count="$2" dir="$3" version exe x y width height
	version="$(tr -d '[:space:]' <"$REPO_ROOT/.godot-version")"
	exe="$REPO_ROOT/.godot-engine/$version/Godot_v${version}_win64.exe"
	read -r x y width height <<<"$(tile_geometry "$number" "$count" "$4")"
	APPDATA="$(cygpath -w "$dir")" CV_SERVER_URL="$CV_SERVER_URL" \
		"$exe" --path "$(cygpath -w "$REPO_ROOT")" --resolution "${width}x${height}" --position "$x,$y" >/dev/null 2>&1 &
	echo $! >>"$CV_CLIENTS_PID_FILE"
	disown
}

cmd_up() {
	local players=2
	# A baked Android server URL left by a killed build would redirect the windows opened below (#122).
	(source "$REPO_ROOT/tools/android/common.sh" && warn_stale_baked_config) || true
	while [[ $# -gt 0 ]]; do
		case "$1" in
		--players)
			[[ $# -ge 2 ]] || {
				usage
				return 2
			}
			players="$2"
			shift 2
			;;
		--players=*)
			players="${1#--players=}"
			shift
			;;
		*)
			usage
			return 2
			;;
		esac
	done
	if ! is_count_in_range "$players" 3; then
		echo "--players must be a number from 1 to 3 (the game always has 4 seats)." >&2
		return 2
	fi
	players=$((10#$players))

	local url="${DATABASE_URL:-$CV_LOCAL_DATABASE_URL}"
	if ! is_compose_database_url "$url"; then
		echo "Refusing to reset: DATABASE_URL is not the compose database (127.0.0.1 or localhost, port $CV_DB_PORT, database cooperative_vassals). 'up' deletes the compose volume, so the URL must point at it." >&2
		return 1
	fi
	# The same QA-on-the-network refusal start_server makes, before anything is deleted.
	check_qa_listen_safety "${LISTEN_HOST:-127.0.0.1}" "${QA_ENABLED:-true}" "${QA_TOKEN:-$CV_LOCAL_QA_TOKEN}"
	# Something that answers on the port but is not the server recorded in the pid file would keep the port and talk to
	# the old data. Refuse before anything is deleted.
	if server_is_up && ! recorded_server_pid >/dev/null; then
		echo "Something already answers at $CV_SERVER_URL that dev.sh did not start (or its pid file is stale). Stop it first, or set PORT." >&2
		return 1
	fi
	if [[ "$(uname -s)" != MINGW* && "$(uname -s)" != MSYS* ]]; then
		echo "Opening the Godot windows is only supported in Git Bash on Windows." >&2
		return 1
	fi
	require_docker

	# Reading the monitor layout takes a moment (PowerShell), and nothing below needs it until the windows open, so it
	# runs alongside the database and server start.
	local monitor_file monitor_pid
	monitor_file="$(mktemp)"
	primary_monitor_info >"$monitor_file" &
	monitor_pid=$!

	teardown
	echo "Resetting the local database (all local data is deleted) ..."
	compose down --volumes
	compose up -d --wait postgres
	start_server

	mkdir -p "$CV_RUN_DIR"
	: >"$CV_SESSIONS_FILE"
	: >"$CV_CLIENTS_PID_FILE"
	local ids=() tokens=() n id token registered
	for n in $(seq 1 "$players"); do
		registered="$(register "Player${n}")"
		read -r id token <<<"$registered"
		if [[ -z "$id" || -z "$token" ]]; then
			echo "Registering an account failed." >&2
			return 1
		fi
		ids+=("$id")
		tokens+=("$token")
		write_session "$CV_CLIENTS_DIR/cv-client-$n" "$id" "$token"
	done
	local game game_id
	game="$(cmd_qa create "${ids[@]}" --seats 4)"
	game_id="$(json_get id <<<"$game")"
	echo "$game_id" >"$CV_GAME_FILE"

	wait "$monitor_pid" || true
	local monitor
	monitor="$(cat "$monitor_file")"
	rm -f "$monitor_file"
	for n in $(seq 1 "$players"); do
		launch_client "$n" "$players" "$CV_CLIENTS_DIR/cv-client-$n" "$monitor"
	done

	echo
	echo "Ready: $players player window(s), game $game_id, server $CV_SERVER_URL"
	print_seat_list "$CV_CLIENTS_DIR" "${ids[@]}"
	echo "Control time with: bash tools/local/dev.sh qa advance 10m   (pause, resume, speed, refresh, deliver, view, list)"
	echo "Stop everything with: bash tools/local/dev.sh down"
}

# ---- down, qa, logs ---------------------------------------------------------------------------------------------

cmd_down() {
	[[ $# -eq 0 ]] || {
		usage
		return 2
	}
	teardown
	echo "Windows and server stopped, seeded sessions deleted."
	if require_docker 2>/dev/null; then
		compose stop postgres
		echo "Postgres stopped."
	else
		echo "Docker is not running, so the database container was left alone."
	fi
}

cmd_qa() {
	export QA_URL="${QA_URL:-http://127.0.0.1:${PORT:-3000}}"
	export QA_TOKEN="${QA_TOKEN:-$CV_LOCAL_QA_TOKEN}"
	local args=("$@")
	if qa_command_needs_game "${1:-}"; then
		if [[ ! -s "$CV_GAME_FILE" ]]; then
			echo "No current game. Run: bash tools/local/dev.sh up" >&2
			return 1
		fi
		args=("$1" "$(cat "$CV_GAME_FILE")" "${@:2}")
	fi
	(cd "$REPO_ROOT/server" && exec npm run --silent qa -- "${args[@]}")
}

cmd_logs() {
	[[ -f "$CV_LOG_FILE" ]] || {
		echo "No server log yet. Run: bash tools/local/dev.sh up" >&2
		return 1
	}
	exec tail -n 50 -f "$CV_LOG_FILE"
}

command="${1:-}"
shift || true
case "$command" in
up) cmd_up "$@" ;;
down) cmd_down "$@" ;;
qa) cmd_qa "$@" ;;
logs) cmd_logs "$@" ;;
*)
	usage
	exit 2
	;;
esac
