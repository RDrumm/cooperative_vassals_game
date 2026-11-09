#!/usr/bin/env bash
# Proves, with Gradle's own manifest merge and no signing key, that the debug build allows cleartext and the release
# build does not. It merges the manifests of both variants in android/build (the same step a real export runs) and
# looks for usesCleartextTraffic in each result. Needs the JDK, the Android SDK and the build template
# (bash tools/android/prepare_template.sh); the first run downloads Gradle. Not run in CI (no SDK there).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

bash "$ANDROID_TOOLS_DIR/prepare_template.sh"
build="$REPO_ROOT/android/build"
android_sdk="$(find_android_sdk)" || { echo "Android SDK not found (docs/android.md)." >&2; exit 1; }
java_home="$(find_java_home)" || { echo "JDK not found (docs/android.md)." >&2; exit 1; }
export JAVA_HOME="$java_home" ANDROID_HOME="$android_sdk"

# Godot writes src/release (a copy of the main manifest plus its own changes) on a release export; stand in for that.
# Before any export src/debug does not exist either, so seed both from the main manifest.
created=()
for set in debug release; do
	if [[ ! -f "$build/src/$set/AndroidManifest.xml" ]]; then
		mkdir -p "$build/src/$set"
		cp "$build/src/main/AndroidManifest.xml" "$build/src/$set/AndroidManifest.xml"
		created+=("$build/src/$set")
	fi
done
cleanup() { for dir in "${created[@]}"; do rm -rf "$dir"; done; }
trap cleanup EXIT

(cd "$build" && ./gradlew.bat --offline -q processStandardDebugManifest processStandardReleaseManifest \
	-Pexport_package_name="$ANDROID_PACKAGE" -Pexport_version_code=1 -Pexport_version_name=1 \
	-Pexport_enabled_abis=arm64-v8a -Pexport_edition=standard) 2>&1 | grep -v -i "java_options\|noverify" || true

status=0
for variant in Debug Release; do
	merged="$(find "$build/build/intermediates/merged_manifests/standard$variant" -name AndroidManifest.xml | head -n1)"
	[[ -f "$merged" ]] || { echo "FAIL: no merged $variant manifest was produced." >&2; status=1; continue; }
	if grep -q 'usesCleartextTraffic="\?true\|usesCleartextTraffic.*true' "$merged"; then found=1; else found=0; fi
	if [[ "$variant" == "Debug" && $found -eq 0 ]]; then echo "FAIL: the debug manifest does not allow cleartext." >&2; status=1; fi
	if [[ "$variant" == "Release" && $found -eq 1 ]]; then echo "FAIL: the RELEASE manifest allows cleartext." >&2; status=1; fi
done
((status == 0)) && echo "OK: the merged debug manifest allows cleartext and the merged release manifest does not."
exit "$status"
