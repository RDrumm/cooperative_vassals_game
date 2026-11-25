#!/usr/bin/env bash
# Builds a SIGNED release APK. The signing key never enters the repository: its path and passwords come from these
# environment variables (the names Godot reads itself):
#   GODOT_ANDROID_KEYSTORE_RELEASE_PATH, GODOT_ANDROID_KEYSTORE_RELEASE_USER, GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD
# Set them in your Windows user environment or in the shell you run this from, never in a file in this repository.
#
# A release build refuses cleartext (Android's default), so its server URL must be https://. Milestone 9 points release
# builds at the hosted HTTPS server; until then this script exists so the release path and its checks keep working.
# Remove when: Milestone 9 (First deployment, docs/roadmap.md) points release builds at the hosted server; then drop the
# "until then" wording above.
#
#   tools/android/build_release.sh --server-url https://game.example.com
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

url="${CV_ANDROID_SERVER_URL:-}"
if [[ "${1:-}" == "--server-url" && $# -ge 2 ]]; then
	url="$2"
elif [[ $# -gt 0 ]]; then
	echo "Usage: tools/android/build_release.sh --server-url https://<hosted server>" >&2
	exit 2
fi
if [[ ! "$url" =~ ^https:// ]] || ! is_server_url "$url"; then
	echo "A release build needs an https:// server URL (got '${url:-nothing}'): cleartext is refused in a release build." >&2
	exit 2
fi
missing=()
for name in GODOT_ANDROID_KEYSTORE_RELEASE_PATH GODOT_ANDROID_KEYSTORE_RELEASE_USER GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD; do
	[[ -n "${!name:-}" ]] || missing+=("$name")
done
if ((${#missing[@]} > 0)); then
	echo "Release signing is not configured. Set: ${missing[*]}" >&2
	exit 1
fi
if [[ ! -f "$GODOT_ANDROID_KEYSTORE_RELEASE_PATH" ]]; then
	echo "The keystore file named by GODOT_ANDROID_KEYSTORE_RELEASE_PATH does not exist." >&2
	exit 1
fi
if [[ ! -x "$GODOT_BIN" ]]; then
	echo "Godot is not installed; run: bash tools/godot/ensure.sh" >&2
	exit 1
fi
android_sdk="$(find_android_sdk)" || {
	echo "Android SDK not found (docs/android.md)." >&2
	exit 1
}
java_home="$(find_java_home)" || {
	echo "JDK not found (docs/android.md)." >&2
	exit 1
}
export JAVA_HOME="$java_home" ANDROID_HOME="$android_sdk"

require_firebase_config || exit 1
bash "$ANDROID_TOOLS_DIR/prepare_template.sh"
bash "$ANDROID_TOOLS_DIR/check_cleartext.sh"
mkdir -p "$BUILD_DIR"
rm -f "$RELEASE_APK"
clean_stale_build_files
trap 'rm -f "$BAKED_CONFIG"' EXIT
write_baked_config "$url" "$(build_label release)"
"$GODOT_BIN" --headless --path "$REPO_ROOT" --import >/dev/null 2>&1 || true
godot_export --export-release "$RELEASE_PRESET" "$RELEASE_APK"
[[ -s "$RELEASE_APK" ]] || {
	echo "The export did not produce $RELEASE_APK." >&2
	exit 1
}
# A release build must not ship unless its manifest was inspected: a missing aapt2 fails here.
verify_apk_manifest "$RELEASE_APK" none || {
	rm -f "$RELEASE_APK"
	exit 1
}
echo "Built $RELEASE_APK (server URL $url)"
