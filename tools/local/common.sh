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

# Where dev.sh keeps the background server's pid and log, the client pids, the current game id and the session files it
# wrote (git-ignored).
CV_RUN_DIR="${CV_RUN_DIR:-$REPO_ROOT/.local-run}"
CV_PID_FILE="$CV_RUN_DIR/server.pid"
CV_LOG_FILE="$CV_RUN_DIR/server.log"
CV_SESSIONS_FILE="$CV_RUN_DIR/sessions-written"
CV_CLIENTS_PID_FILE="$CV_RUN_DIR/clients.pids"
CV_GAME_FILE="$CV_RUN_DIR/game"
CV_SERVER_URL="http://127.0.0.1:${PORT:-3000}"
# The two client data folders (see docs/local-run.md); the seed can write signed-in sessions into them.
CV_CLIENTS_DIR="${CV_CLIENTS_DIR:-$HOME}"
CV_CLIENT_SESSION_SUBPATH="Godot/app_userdata/Cooperative Vassals Game/session.json"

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

# True when the server answers /health.
server_is_up() {
	curl -fsS -m 2 "$CV_SERVER_URL/health" >/dev/null 2>&1
}

# True when the process is a node process running the server (`node src/index.ts`, as dev.sh starts it). Reads the
# command line, so a pid that was reused by an unrelated process is not mistaken for the server.
pid_is_local_server() {
	[[ "$1" =~ ^[0-9]+$ ]] || return 1
	local cmd=""
	if [[ -r "/proc/$1/cmdline" ]]; then
		cmd="$(xargs -0 echo <"/proc/$1/cmdline" 2>/dev/null || true)"
	else
		cmd="$(ps -p "$1" -o command= 2>/dev/null || true)"
	fi
	[[ "$cmd" == *node* && "$cmd" == *src/index.ts* ]]
}

# Prints the recorded server pid and returns 0 only when the pid file names a live process that is the server.
recorded_server_pid() {
	[[ -f "$CV_PID_FILE" ]] || return 1
	local pid
	pid="$(cat "$CV_PID_FILE")"
	pid_is_local_server "$pid" || return 1
	echo "$pid"
}

# Stops the server dev.sh started, if the pid file still names it. A stale pid file (the process is gone or the pid
# now belongs to something else) is only deleted; no other process is ever touched.
stop_local_server() {
	local pid
	if pid="$(recorded_server_pid)"; then
		kill "$pid" 2>/dev/null || true
		local _
		for _ in 1 2 3 4 5 6 7 8 9 10; do
			kill -0 "$pid" 2>/dev/null || break
			sleep 0.5
		done
		pid_is_local_server "$pid" && kill -9 "$pid" 2>/dev/null
	fi
	rm -f "$CV_PID_FILE"
	return 0
}

# Reads JSON on stdin and prints the value at a dotted path (for example seats.0.accountId). Exit 1 when absent.
json_get() {
	node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v==null?v:v[k];if(v==null)process.exit(1);console.log(String(v))})' "$1"
}

# True when the argument is a whole number from 1 to the second argument.
is_count_in_range() {
	[[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= $2))
}

# Deletes the session files dev.sh recorded (only paths ending in the client session sub-path, never folders), then the
# run files dev.sh keeps in the run directory by name and the directory itself if that leaves it empty. It never deletes
# anything else there, so a wrong CV_RUN_DIR cannot cost you a folder.
remove_recorded_sessions() {
	if [[ -f "$CV_SESSIONS_FILE" ]]; then
		local file
		while IFS= read -r file; do
			if [[ "$file" == */"$CV_CLIENT_SESSION_SUBPATH" && -f "$file" ]]; then
				rm -f "$file"
				echo "Deleted saved session: $file"
			fi
		done <"$CV_SESSIONS_FILE"
	fi
	rm -f "$CV_PID_FILE" "$CV_LOG_FILE" "$CV_SESSIONS_FILE" "$CV_CLIENTS_PID_FILE" "$CV_GAME_FILE"
	rmdir "$CV_RUN_DIR" 2>/dev/null || true
}

# True when the process is a Godot client window. Reads the command line, so a reused pid is not mistaken for one.
pid_is_godot_client() {
	[[ "$1" =~ ^[0-9]+$ ]] || return 1
	local cmd=""
	if [[ -r "/proc/$1/cmdline" ]]; then
		cmd="$(xargs -0 echo <"/proc/$1/cmdline" 2>/dev/null || true)"
	fi
	[[ "$cmd" == *Godot_v* ]]
}

# Closes the Godot windows dev.sh opened (the pids in the clients file that are still Godot), then deletes the file.
stop_local_clients() {
	if [[ -f "$CV_CLIENTS_PID_FILE" ]]; then
		local pid winpid
		while IFS= read -r pid; do
			pid_is_godot_client "$pid" || continue
			winpid="$(cat "/proc/$pid/winpid" 2>/dev/null || echo "$pid")"
			taskkill //F //PID "$winpid" >/dev/null 2>&1 || kill "$pid" 2>/dev/null || true
		done <"$CV_CLIENTS_PID_FILE"
	fi
	rm -f "$CV_CLIENTS_PID_FILE"
	return 0
}

# True for the QA commands whose first argument is a game id, which dev.sh qa fills in.
qa_command_needs_game() {
	case "$1" in
	pause | resume | speed | advance | view | deliver) return 0 ;;
	*) return 1 ;;
	esac
}

# Prints "X Y": where the primary monitor's top-left corner is in the coordinates Godot's --position uses. Godot's
# origin is the top-left of the whole multi-monitor desktop, not of the primary monitor, so with a monitor to the left of
# (or above) the primary one, a plain --position 10,60 lands on that other monitor, possibly with its title bar off the
# screen. Prints "0 0" when it cannot tell (one monitor, or no PowerShell).
primary_monitor_origin() {
	local script out
	script='Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class M {
	[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
	[DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
}
"@
[void][M]::SetProcessDPIAware()
(-[M]::GetSystemMetrics(76)).ToString() + " " + (-[M]::GetSystemMetrics(77)).ToString()'
	out="$(powershell -NoProfile -Command "$script" 2>/dev/null | tr -d '\r')"
	if [[ "$out" =~ ^(-?[0-9]+)\ (-?[0-9]+)$ ]]; then
		echo "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
	else
		echo "0 0"
	fi
}
