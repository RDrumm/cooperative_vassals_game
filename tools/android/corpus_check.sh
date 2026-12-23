#!/usr/bin/env bash
# Runs one set of the check_secrets.sh regression corpus (tools/android/secrets_corpus/) against a check script.
#
#   tools/android/corpus_check.sh <check script> <set folder> <flag|pass>
#
# flag: every case must make the script exit 1 (be flagged). pass: every case must exit 0.
# Each case runs in a scratch folder that is not a git repository (the script then lists files with find) and holds a
# copy of the real .gitignore. Prints one FAIL line per mismatching case and exits 1 if there is any.
set -uo pipefail

script="${1:?check script}"
set_dir="${2:?set folder}"
want="${3:?flag or pass}"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bad=0

# run_dir <dir>: 0 when the script exits as wanted.
run_dir() {
	local got
	cp "$repo/.gitignore" "$1/.gitignore"
	bash "$script" --root "$1" >/dev/null 2>&1
	got=$?
	if [[ "$want" == flag ]]; then [[ "$got" -eq 1 ]]; else [[ "$got" -eq 0 ]]; fi
}

# The data files hold no text the scanner looks for: names and markers are encoded as @@PW@@ and so on, so the corpus
# folder needs no exemption from the scan. decode puts the real text back when a scratch case is built.
decode() {
	local s="$1"
	s="${s//@@PW@@/GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD}"
	s="${s//@@USER@@/GODOT_ANDROID_KEYSTORE_RELEASE_USER}"
	s="${s//@@DBGPW@@/GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD}"
	s="${s//@@PATH@@/GODOT_ANDROID_KEYSTORE_RELEASE_PATH}"
	s="${s//@@SP@@/-storepass}"
	s="${s//@@KP@@/-keypass}"
	s="${s//@@BEGIN@@/-----BEGIN}"
	s="${s//@@LPW@@/godot_android_keystore_release_password}"
	s="${s//@@SPU@@/-STOREPASS}"
	s="${s//@@DSP@@/-deststorepass}"
	s="${s//@@DKP@@/-destkeypass}"
	s="${s//@@KSP@@/--ks-pass}"
	s="${s//@@KEYP@@/--key-pass}"
	s="${s//@@GSP@@/storePassword}"
	s="${s//@@GKP@@/keyPassword}"
	s="${s//@@INV@@/INVITE_CODE_KEY}"
	s="${s//@@QA@@/QA_TOKEN}"
	s="${s//@@GHP@@/ghp_}"
	s="${s//@@PG@@/postgres:\/\/}"
	s="${s//@@PGQL@@/postgresql:\/\/}"
	printf '%s' "$s"
}

# put_line <dir> <index> <line>, put_name <dir> <path> <content>: write one case into a scratch folder.
put_line() { printf '%s
' "$(decode "$3")" >"$1/line_$2.txt"; }
put_name() {
	local path
	path="$(decode "$2")"
	mkdir -p "$1/$(dirname -- "$path")"
	printf '%b' "$(decode "$3")" >"$1/$path"
}

# cases <callback> <file>: calls the callback for each case of a data file.
each_line() {
	local line n=0
	[[ -f "$1" ]] || return 0
	while IFS= read -r line || [[ -n "$line" ]]; do
		[[ -z "$line" || "$line" == "#"* ]] && continue
		n=$((n + 1))
		"$2" "$n" "$line"
	done <"$1"
}
each_name() {
	local line path content n=0
	[[ -f "$1" ]] || return 0
	while IFS=$'\t' read -r path content || [[ -n "$path" ]]; do
		[[ -z "$path" ]] && continue
		n=$((n + 1))
		"$2" "$n" "$path" "$content"
	done <"$1"
}

# Guard: a weaker script must not pass by deleting cases. The set must exist, be non-empty, and have at least the number
# of cases recorded in min_cases.txt (raise the number when you add cases; never lower it).
count_case() { cases=$((cases + 1)); }
cases=0
each_line "$set_dir/lines.txt" count_case
each_name "$set_dir/names.txt" count_case
set_name="$(basename "$set_dir")"
min="$(awk -v s="$set_name" '$1 == s { print $2 }' "$(dirname "$set_dir")/min_cases.txt" 2>/dev/null || true)"
if [[ -z "$min" || "$cases" -eq 0 || "$cases" -lt "$min" ]]; then
	echo "FAIL: corpus set '$set_name' has $cases case(s), at least ${min:-?} are recorded in min_cases.txt"
	exit 1
fi

# For "pass" one run over every case together is enough; only if it flags something do we look at each case.
all_cases() {
	local d="$1"
	each_line "$set_dir/lines.txt" put_all_line
	each_name "$set_dir/names.txt" put_all_name
}
put_all_line() { put_line "$tmp/all" "$1" "$2"; }
put_all_name() { put_name "$tmp/all/n$1" "$2" "$3"; }
# Each case is its own run of the script; several run at once. A failing one leaves a file behind.
jobs_at_once="$(nproc 2>/dev/null || echo 4)"
mkdir "$tmp/failed"
# start <function> <args...>: runs it in the background, waiting first when enough are running.
start() {
	while (($(jobs -rp | wc -l) >= jobs_at_once)); do wait -n || true; done
	"$@" &
}
check_line() {
	local d="$tmp/c_l$1"
	mkdir -p "$d"
	put_line "$d" "$1" "$2"
	run_dir "$d" || echo "FAIL: ($want) line case '$2'" >"$tmp/failed/l$1"
}
check_name() {
	local d="$tmp/c_n$1"
	mkdir -p "$d"
	put_name "$d" "$2" "$3"
	run_dir "$d" || echo "FAIL: ($want) file case '$2'" >"$tmp/failed/n$1"
}
single_line() { start check_line "$@"; }
single_name() { start check_name "$@"; }

if [[ "$want" == pass ]]; then
	mkdir -p "$tmp/all"
	all_cases "$tmp/all"
	if run_dir "$tmp/all"; then exit 0; fi
fi
each_line "$set_dir/lines.txt" single_line
each_name "$set_dir/names.txt" single_name
wait
for f in "$tmp/failed"/*; do
	[[ -f "$f" ]] || continue
	cat "$f"
	bad=1
done
exit "$bad"
