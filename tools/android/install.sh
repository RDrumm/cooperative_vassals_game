#!/usr/bin/env bash
# Installs the debug APK on the phone over USB with adb and starts the game. See docs/android.md.
#
#   tools/android/install.sh [--serial <device serial>] [--apk <file>]
#
# adb is found through ANDROID_HOME / ANDROID_SDK_ROOT or the Godot editor's Android SDK path, because
# platform-tools is not on PATH by default.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
	sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}

apk="$DEBUG_APK"
serial="${ANDROID_SERIAL:-}"
while [[ $# -gt 0 ]]; do
	case "$1" in
	--serial | --apk)
		[[ $# -ge 2 ]] || {
			usage
			exit 2
		}
		if [[ "$1" == "--serial" ]]; then serial="$2"; else apk="$2"; fi
		shift 2
		;;
	*)
		usage
		exit 2
		;;
	esac
done

adb="$(find_adb)" || {
	echo "adb not found. Install the Android SDK platform-tools (docs/android.md) or set ANDROID_HOME." >&2
	exit 1
}
[[ -f "$apk" ]] || {
	echo "No APK at $apk. Build one first: bash tools/android/build_debug.sh --server-url ..." >&2
	exit 1
}

devices="$("$adb" devices | tr -d '\r' | sed '1d' | awk 'NF')"
ready="$(echo "$devices" | awk '$2 == "device" { print $1 }')"
if [[ -z "$ready" ]]; then
	echo "No phone ready for adb. 'adb devices' says:" >&2
	echo "${devices:-(nothing listed)}" >&2
	echo "Check: a USB cable that carries data, USB debugging on, and 'Allow USB debugging' accepted on the phone (an 'unauthorized' entry means it was not). See docs/android.md." >&2
	exit 1
fi
adb_args=()
if [[ -n "$serial" ]]; then
	adb_args=(-s "$serial")
elif (($(echo "$ready" | wc -l) > 1)); then
	echo "More than one device is connected; choose one with --serial:" >&2
	echo "$ready" >&2
	exit 1
fi

"$adb" "${adb_args[@]}" install -r "$apk"
"$adb" "${adb_args[@]}" shell monkey -p "$ANDROID_PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null
echo "Installed and started $ANDROID_PACKAGE. In the app, press 'Check server' to test the connection to the PC."
echo "(From the PC, with the phone attached: adb logcat -s godot)"
