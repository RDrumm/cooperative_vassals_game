#!/usr/bin/env bash
# Installs the Android Gradle build template into android/build (git-ignored) from the export templates of the pinned
# Godot version, and puts the debug-only cleartext manifest overlay next to it. It also adds what push needs: the
# google-services Gradle plugin and the vendored Firebase libraries. Safe to run again.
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

# Firebase push (docs/push.md): Google's google-services Gradle plugin turns google-services.json into the app's
# Firebase settings. The plugin's export script copies that file into android/build on every export, so a copy left by
# an earlier build is removed first.
gradle="$target/build/build.gradle"
if ! grep -q "com.google.gms.google-services" "$gradle"; then
	sed -i "0,/^plugins {/s//&\n    id 'com.google.gms.google-services' version '$GOOGLE_SERVICES_PLUGIN_VERSION'/" "$gradle"
	grep -q "com.google.gms.google-services" "$gradle" || {
		echo "Could not add the google-services Gradle plugin: $gradle has no 'plugins {' line." >&2
		exit 1
	}
fi
rm -f "$target/build/google-services.json"

# The vendored push plugin (its libraries, and the export scripts in addons/godotx_firebase/ that run on every export) is
# checked against its recorded checksums first; the libraries then go where the export script looks.
vendor="$REPO_ROOT/third_party/godotx-firebase/$FIREBASE_PLUGIN_VERSION"
(cd "$vendor" && sha256sum --check --quiet --strict SHA256SUMS) || {
	echo "The vendored push plugin in $vendor does not match its SHA256SUMS." >&2
	exit 1
}
for module in firebase_core firebase_messaging; do
	rm -rf "${target:?}/$module"
	cp -r "$vendor/android/$module" "$target/$module"
done
