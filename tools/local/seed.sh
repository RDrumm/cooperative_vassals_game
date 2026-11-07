#!/usr/bin/env bash
# Registers 3 new accounts and creates ONE sandbox game with them. Needs the server running (tools/local/fresh.sh or
# server.sh). Prints the game id and each seat's account id; seat 3 is the observer. Run it again for another game.
# With --sessions, seats 1 and 2 are also written as saved sessions into the two client data folders
# ($CV_CLIENTS_DIR/cv-client-a and cv-client-b, default $HOME), so clients started with that APPDATA open already
# signed in. This overwrites any session already saved there.
# Usage: tools/local/seed.sh [--sessions]
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

sessions=0
for arg in "$@"; do
	case "$arg" in
	--sessions) sessions=1 ;;
	*)
		echo "Usage: tools/local/seed.sh [--sessions]" >&2
		exit 2
		;;
	esac
done

if ! server_is_up; then
	echo "No server answers at $CV_SERVER_URL. Start one with: bash tools/local/fresh.sh" >&2
	exit 1
fi

# register <name>: prints "account_id token"
register() {
	local reply
	reply="$(curl -fsS -X POST "$CV_SERVER_URL/accounts" -H 'content-type: application/json' -d "{\"name\":\"$1\"}")"
	printf '%s %s\n' "$(json_get account_id <<<"$reply")" "$(json_get token <<<"$reply")"
}

# write_session <client dir name> <account id> <token>
write_session() {
	local file="$CV_CLIENTS_DIR/$1/$CV_CLIENT_SESSION_SUBPATH"
	mkdir -p "$(dirname "$file")"
	printf '{"account_id": "%s", "token": "%s"}' "$2" "$3" >"$file"
	mkdir -p "$CV_RUN_DIR"
	echo "$file" >>"$CV_SESSIONS_FILE"
	echo "  wrote session for $1: $file"
}

if [[ $sessions -eq 1 ]]; then
	mkdir -p "$CV_RUN_DIR"
	touch "$CV_SESSIONS_FILE"
fi

ids=()
tokens=()
for seat in 1 2 3; do
	registered="$(register "Seat${seat}-$(date +%H%M%S)")"
	read -r id token <<<"$registered"
	if [[ -z "$id" || -z "$token" ]]; then
		echo "Registering an account failed." >&2
		exit 1
	fi
	ids+=("$id")
	tokens+=("$token")
done
game="$(bash "$(dirname "${BASH_SOURCE[0]}")/qa.sh" create "${ids[@]}")"
echo "Game: $(json_get id <<<"$game")"
for i in 0 1 2; do
	echo "  seat $((i + 1)): account ${ids[$i]}"
done
if [[ $sessions -eq 1 ]]; then
	write_session cv-client-a "${ids[0]}" "${tokens[0]}"
	write_session cv-client-b "${ids[1]}" "${tokens[1]}"
fi
