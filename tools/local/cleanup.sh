#!/usr/bin/env bash
# Cleans up after a click-through: stops the server fresh.sh started, deletes the saved sessions seed.sh wrote, removes
# .local-run/ and stops the database container (its data is kept). With --wipe it also deletes the database volume,
# with the same prompt and refusals as db-reset.sh (asked before anything is stopped).
# Usage: tools/local/cleanup.sh [--wipe] [--yes]   (--yes only skips the --wipe prompt)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

wipe=0
yes=()
for arg in "$@"; do
	case "$arg" in
	--wipe) wipe=1 ;;
	--yes) yes=(--yes) ;;
	*)
		echo "Usage: tools/local/cleanup.sh [--wipe] [--yes]" >&2
		exit 2
		;;
	esac
done

# With --wipe, ask (and check the database) first, so a cancelled prompt leaves everything running.
if [[ $wipe -eq 1 ]]; then
	bash "$(dirname "${BASH_SOURCE[0]}")/db-reset.sh" "${yes[@]}"
fi

stop_local_server
echo "Server stopped (if fresh.sh had started one)."

remove_recorded_sessions
bash "$(dirname "${BASH_SOURCE[0]}")/db-down.sh"
