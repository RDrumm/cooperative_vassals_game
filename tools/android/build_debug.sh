#!/usr/bin/env bash
# Builds a debug APK of the game with the server URL baked in. Git Bash on Windows. See docs/android.md.
#
#   tools/android/build_debug.sh --server-url http://192.168.1.50:3000
#   CV_ANDROID_SERVER_URL=http://192.168.1.50:3000 tools/android/build_debug.sh
#
# The URL is the only per-environment value; an https:// URL works the same. It is written to build_config.generated.cfg
# (git-ignored), exported into the APK, and the file is deleted again afterwards so a desktop run is not affected.
# A plain http URL must name a host on your own network (192.168.x.x, 10.x.x.x, 172.16-31.x.x, .local, localhost).
# Output: build/android/cooperative-vassals-debug.apk, signed with the Godot editor's debug keystore.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
	sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}

url="${CV_ANDROID_SERVER_URL:-}"
allow_public_http=0
while [[ $# -gt 0 ]]; do
	case "$1" in
	--server-url)
		[[ $# -ge 2 ]] || {
			usage
			exit 2
		}
		url="$2"
		shift 2
		;;
	--allow-public-http)
		allow_public_http=1
		shift
		;;
	--server-url=*)
		url="${1#--server-url=}"
		shift
		;;
	*)
		usage
		exit 2
		;;
	esac
done
if [[ -z "$url" ]]; then
	echo "No server URL. Pass --server-url http://<your PC LAN address>:3000 (or set CV_ANDROID_SERVER_URL)." >&2
	echo "Find the address with 'ipconfig': the IPv4 address of your Wi-Fi or Ethernet adapter (see docs/android.md)." >&2
	exit 2
fi
if ! is_server_url "$url"; then
	echo "Not a usable server URL: '$url'. Use http://host:port or https://host (no user name, spaces or quotes)." >&2
	exit 2
fi
if ! is_private_http_host "$url"; then
	echo "Refusing: $url is plain http to a host that is not on your own network. A debug build sends the account token in clear text, so anyone on the path could read it." >&2
	if ((allow_public_http == 0)); then
		echo "Use your PC's LAN address, or an https:// URL. Only if you know why: --allow-public-http." >&2
		exit 2
	fi
	echo "WARNING: continuing because of --allow-public-http." >&2
fi
if [[ ! -x "$GODOT_BIN" ]]; then
	echo "Godot is not installed; run: bash tools/godot/ensure.sh" >&2
	exit 1
fi
android_sdk="$(find_android_sdk)" || {
	echo "Android SDK not found. Set ANDROID_HOME, or set it in the Godot editor (Editor Settings > Export > Android). See docs/android.md." >&2
	exit 1
}
java_home="$(find_java_home)" || {
	echo "JDK not found. Set JAVA_HOME or the Godot editor's Java SDK path. See docs/android.md." >&2
	exit 1
}
export JAVA_HOME="$java_home" ANDROID_HOME="$android_sdk"

require_firebase_config || exit 1
bash "$ANDROID_TOOLS_DIR/prepare_template.sh"
bash "$ANDROID_TOOLS_DIR/check_cleartext.sh"

mkdir -p "$BUILD_DIR"
rm -f "$DEBUG_APK"
clean_stale_build_files
trap 'rm -f "$BAKED_CONFIG"' EXIT
write_baked_config "$url" "$(build_label debug)"

# A fresh checkout has no import cache; the export needs one.
"$GODOT_BIN" --headless --path "$REPO_ROOT" --import >/dev/null 2>&1 || true
godot_export --export-debug "$DEBUG_PRESET" "$DEBUG_APK"

if [[ ! -s "$DEBUG_APK" ]]; then
	echo "The export did not produce $DEBUG_APK." >&2
	exit 1
fi
# The debug APK must allow cleartext (the phone talks plain http to the PC).
status=0
verify_apk_manifest "$DEBUG_APK" cleartext || status=$?
((status != 3)) || echo "WARNING: the APK manifest was not inspected." >&2
((status == 0 || status == 3)) || exit 1
echo
echo "Built $DEBUG_APK"
echo "Server URL baked in: $url"
echo "Install it with: bash tools/android/install.sh"
