#!/usr/bin/env bash
# Self-test for tools/android/check_plugin_upstream.sh (#62): runs it against a fake `gh` on PATH (no network) and
# checks the exit code and output for a healthy plugin, an archived one, a stale one, both, and every way the check can
# be unable to answer. Also checks that the pinned version comes from common.sh. Exits 1 on any mismatch; the
# throw-away directory is removed on exit.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/check_plugin_upstream.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# The fake answers from FAKE_ARCHIVED and FAKE_RELEASE; the value "error" makes that request fail like a gh API error.
# It rejects any other request, so a wrong repository or endpoint in the script fails the healthy case.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
case "$*" in
"api repos/godot-x/firebase --jq .archived") answer="$FAKE_ARCHIVED" ;;
"api repos/godot-x/firebase/releases/latest --jq .tag_name + \" \" + .published_at") answer="$FAKE_RELEASE" ;;
*) echo "fake gh: unexpected request: $*" >&2; exit 1 ;;
esac
[[ "$answer" == error ]] && { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
printf '%s\n' "$answer"
EOF
chmod +x "$tmp/bin/gh"

# when <GNU date offset>: an API-style timestamp relative to now.
when() { date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ; }

# check <label> <exit code> <archived> <release> <text the output must contain> [script]
check() {
	local label="$1" want="$2" text="$5" under="${6:-$script}" out got
	out="$(PATH="$tmp/bin:$PATH" FAKE_ARCHIVED="$3" FAKE_RELEASE="$4" bash "$under" 2>&1)"
	got=$?
	if [[ "$got" != "$want" || "$out" != *"$text"* ]]; then
		echo "FAIL: $label (expected exit $want with '$text', got $got)"
		echo "$out"
		fail=1
	else
		echo "ok: $label"
	fi
}

recent="$(when '10 days ago')"
old="$(when '2 years ago')"
pinned="$(sed -n 's/^FIREBASE_PLUGIN_VERSION="\([^"]*\)"\r\{0,1\}$/\1/p' "$here/common.sh")"
[[ -n "$pinned" ]] || { echo "FAIL: no pinned version in common.sh"; fail=1; }

check "healthy" 0 false "9.8.7 $recent" "OK:"
check "prints the pinned version" 0 false "9.8.7 $recent" "Pinned version:    $pinned"
check "prints the latest version" 0 false "9.8.7 $recent" "Latest version:    9.8.7"
check "prints the release date" 0 false "9.8.7 $recent" "Latest released:   $recent"
check "a day inside the threshold" 0 false "9.8.7 $(when '6 months ago + 1 day')" "OK:"
check "a day past the threshold" 1 false "9.8.7 $(when '6 months ago - 1 day')" "older than 6 months"
check "stale" 1 false "9.8.7 $old" "older than 6 months"
check "stale still prints the date" 1 false "9.8.7 $old" "Latest released:   $old"
check "archived" 1 true "9.8.7 $recent" "is archived"
check "archived and stale reports archived" 1 true "9.8.7 $old" "is archived"
check "archived and stale reports stale" 1 true "9.8.7 $old" "older than 6 months"
check "repository request fails" 2 error "9.8.7 $recent" "CANNOT CHECK"
check "release request fails (or no release)" 2 false error "CANNOT CHECK"
check "odd archived value" 2 "" "9.8.7 $recent" "CANNOT CHECK"
check "empty release answer" 2 false "" "CANNOT CHECK"
check "release without a date" 2 false "9.8.7 " "CANNOT CHECK"
check "release without a version" 2 false " $recent" "CANNOT CHECK"
check "unreadable date" 2 false "9.8.7 yesterday" "CANNOT CHECK"
check "impossible date" 2 false "9.8.7 2026-13-45T00:00:00Z" "CANNOT CHECK"

# Arguments are refused, so an imagined option never gets a default-based answer. A healthy fake shows the refusal
# comes from the argument alone.
out="$(PATH="$tmp/bin:$PATH" FAKE_ARCHIVED=false FAKE_RELEASE="9.8.7 $recent" bash "$script" --bogus 2>&1)"
got=$?
if [[ "$got" == 2 && "$out" == "Usage:"* && "$out" != *"OK:"* ]]; then
	echo "ok: refuses arguments"
else
	echo "FAIL: refuses arguments (expected exit 2 with usage only, got $got)"
	echo "$out"
	fail=1
fi

# The pinned version is read from the common.sh next to the script, not written into the script.
mkdir -p "$tmp/copy"
cp "$script" "$tmp/copy/"
echo 'FIREBASE_PLUGIN_VERSION="0.0.1-test"' >"$tmp/copy/common.sh"
check "reads the pin from common.sh" 0 false "9.8.7 $recent" "Pinned version:    0.0.1-test" "$tmp/copy/check_plugin_upstream.sh"
echo '# no pin here' >"$tmp/copy/common.sh"
check "no pinned version" 2 false "9.8.7 $recent" "no FIREBASE_PLUGIN_VERSION" "$tmp/copy/check_plugin_upstream.sh"

exit "$fail"
