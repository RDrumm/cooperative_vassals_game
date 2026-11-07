#!/usr/bin/env bash
# Starts over: resets the local database (deletes ALL local data), stops the server this tooling started earlier and
# starts a new one in the background, waiting until /health answers. Log: .local-run/server.log.
# Same refusals and prompt as db-reset.sh. Usage: tools/local/fresh.sh [--yes]   (--yes skips the prompt)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [[ "${1:-}" != "" && "${1:-}" != "--yes" ]]; then
	echo "Usage: tools/local/fresh.sh [--yes]" >&2
	exit 2
fi

# Something that answers on the port but is not the server recorded in the pid file would keep the port and talk to the
# old data (and a stale pid file must not hide that). Refuse before anything is deleted.
if server_is_up && ! recorded_server_pid >/dev/null; then
	echo "Something already answers at $CV_SERVER_URL that fresh.sh did not start (or its pid file is stale). Stop it first, or set PORT." >&2
	exit 1
fi

# Reset first: it asks, and refuses a database that is not the compose one, before anything is stopped.
bash "$(dirname "${BASH_SOURCE[0]}")/db-reset.sh" "$@"

stop_local_server
mkdir -p "$CV_RUN_DIR"
bash "$(dirname "${BASH_SOURCE[0]}")/server.sh" >"$CV_LOG_FILE" 2>&1 &
echo $! >"$CV_PID_FILE"
pid="$(cat "$CV_PID_FILE")"

echo "Starting the server (pid $pid, log $CV_LOG_FILE) ..."
for _ in $(seq 1 60); do
	# Check the child first: /health answering is only proof of OUR server while our process is alive.
	if ! kill -0 "$pid" 2>/dev/null; then
		echo "The server exited while starting. Last log lines:" >&2
		tail -n 20 "$CV_LOG_FILE" >&2
		rm -f "$CV_PID_FILE"
		exit 1
	fi
	if server_is_up; then
		echo "Server is up at $CV_SERVER_URL on a fresh database."
		exit 0
	fi
	sleep 0.5
done
echo "The server did not answer /health within 30 seconds. See $CV_LOG_FILE." >&2
exit 1
