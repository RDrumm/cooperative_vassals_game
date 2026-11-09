#!/usr/bin/env bash
# Installs the Android Gradle build template into android/build (git-ignored) from the export templates of the pinned
# Godot version, and puts the debug-only cleartext manifest overlay next to it. Safe to run again.
#
# Why a Gradle build: the prebuilt template APK has no way to allow cleartext. With Gradle, the overlay in
# tools/android/overlay/standardDebug/ lands in src/standardDebug/, the source set of the debug variant only, so a
# release export never gets it. (Not src/debug: Godot rewrites src/debug and src/release on every export.) Needs the export templates for the pinned version (see docs/android.md).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

templates="$(export_templates_dir)"
zip="$templates/android_source.zip"
version_name="$(basename "$templates")"
target="$REPO_ROOT/android"

if [[ ! -f "$zip" ]]; then
	echo "Android export templates for $GODOT_VERSION not found: $zip is missing." >&2
	echo "Install them in the Godot editor (Editor > Manage Export Templates), version $version_name. See docs/android.md." >&2
	exit 1
fi

if [[ ! -f "$target/.build_version" || "$(cat "$target/.build_version")" != "$version_name" || ! -f "$target/build/build.gradle" ]]; then
	rm -rf "$target/build"
	mkdir -p "$target/build"
	unzip -q -o "$zip" -d "$target/build"
	# Keeps the editor's file scan (and the tests) out of the Gradle project.
	: >"$target/build/.gdignore"
	printf '%s' "$version_name" >"$target/.build_version"
	echo "Installed the Android build template ($version_name) into android/build."
fi

rm -rf "$target/build/src/standardDebug"
mkdir -p "$target/build/src/standardDebug"
cp "$ANDROID_TOOLS_DIR/overlay/standardDebug/AndroidManifest.xml" "$target/build/src/standardDebug/AndroidManifest.xml"
# No other variant gets an overlay.
rm -rf "$target/build/src/standardRelease" "$target/build/src/monoDebug" "$target/build/src/monoRelease"
