#!/usr/bin/env bash
# FROZEN COPY of tools/android/check_cleartext.sh as it was on main before M2-T1-RI4 (#121). Test data, not a tool: do not edit.
# android_test.sh runs every cleartext case against this copy AND the live script: the old cases must pass on both
# (nothing weakened), the new target-SDK cases must be MISSED here (proof each one guards something).
# Remove when: the target-SDK rule has been in main for a milestone and the self-test no longer needs the comparison (#121).
# Fails if a RELEASE export could allow cleartext (plain http), or if a DEBUG export could not.
#
#   tools/android/check_cleartext.sh [--root DIR]
#       Checks the sources: the only cleartext setting is the debug-only manifest overlay
#       (tools/android/overlay/standardDebug/AndroidManifest.xml, copied to android/build/src/standardDebug/), and nothing a release
#       build picks up (the main manifest, a release overlay, a network security config, a custom template) allows it.
#   tools/android/check_cleartext.sh --apk FILE --expect cleartext|none
#       Checks a built APK's manifest with aapt2: "cleartext" for a debug build, "none" for a release build.
#       CV_AAPT2 overrides the aapt2 path (the self-test uses a stub).
#
# Cleartext is enforced at export, not in game code: Android refuses plain http unless the manifest allows it.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common.sh"

root="$REPO_ROOT"
apk=""
expect=""
while [[ $# -gt 0 ]]; do
	case "$1" in
	--root) root="${2:?--root needs a folder}"; shift 2 ;;
	--apk) apk="${2:?--apk needs a file}"; shift 2 ;;
	--expect) expect="${2:?--expect needs cleartext or none}"; shift 2 ;;
	*) echo "Unknown argument: $1" >&2; exit 2 ;;
	esac
done

failed=0
fail() {
	echo "FAIL: $*" >&2
	failed=1
}

# The words that turn cleartext on or point Android at a network security config.
PATTERN='usesCleartextTraffic|cleartextTrafficPermitted|networkSecurityConfig'

if [[ -n "$apk" ]]; then
	[[ "$expect" == "cleartext" || "$expect" == "none" ]] || { echo "--expect must be cleartext or none." >&2; exit 2; }
	[[ -f "$apk" ]] || { echo "No such APK: $apk" >&2; exit 2; }
	aapt2="${CV_AAPT2:-$(find_build_tool aapt2 || true)}"
	[[ -n "$aapt2" ]] || { echo "aapt2 not found (Android build-tools; docs/android.md)." >&2; exit 2; }
	manifest="$("$aapt2" dump xmltree --file AndroidManifest.xml "$apk" | tr -d '\r')"
	allows=0
	grep -Eq 'usesCleartextTraffic[^=]*=(true|\(type 0x12\)0xffffffff)' <<<"$manifest" && allows=1
	configured=0
	grep -q 'networkSecurityConfig' <<<"$manifest" && configured=1
	if [[ "$expect" == "cleartext" ]]; then
		((allows == 1)) || fail "$apk does not allow cleartext, but a debug build must (the phone talks plain http to the PC)."
	else
		((allows == 0)) || fail "$apk ALLOWS cleartext, but a release build must not."
		((configured == 0)) || fail "$apk names a network security config, which could allow cleartext in a release build."
	fi
	if ((failed == 0)); then
		echo "OK: $apk manifest matches --expect $expect."
	fi
	exit "$failed"
fi

overlay="$root/tools/android/overlay"
debug_manifest="$overlay/standardDebug/AndroidManifest.xml"

# 1. Debug allows it.
if [[ ! -f "$debug_manifest" ]] || ! grep -Eq 'android:usesCleartextTraffic="true"' "$debug_manifest"; then
	fail "the debug overlay $debug_manifest must set android:usesCleartextTraffic=\"true\" (a debug build needs plain http to the PC)."
fi

# 2. Nothing but the debug manifest overlay exists.
if [[ -d "$overlay" ]]; then
	while IFS= read -r file; do
		[[ "$file" == "$debug_manifest" ]] || fail "unexpected overlay file $file (only standardDebug/AndroidManifest.xml is allowed; a release overlay could change release behaviour)."
	done < <(find "$overlay" -type f)
fi

# 3. Nothing a release build picks up mentions cleartext: the export presets, and the generated build template
#    outside the standardDebug source set (Godot itself writes src/debug and src/release there on every export).
scan=()
[[ -f "$root/export_presets.cfg" ]] && scan+=("$root/export_presets.cfg")
if [[ -d "$root/android/build" ]]; then
	while IFS= read -r file; do
		scan+=("$file")
	done < <(find "$root/android/build" -type f \( -name '*.xml' -o -name '*.gradle' -o -name '*.kts' -o -name '*.properties' \) -not -path "$root/android/build/src/standardDebug/*" -not -path "$root/android/build/build/*" -not -path "$root/android/build/.gradle/*")
fi
for file in "${scan[@]}"; do
	if grep -Eq "$PATTERN" "$file"; then
		fail "$file mentions cleartext or a network security config; only the debug overlay may."
	fi
done

# 4. Every Android preset builds with Gradle (otherwise the debug overlay is never applied) and uses no custom template.
presets="$root/export_presets.cfg"
if [[ ! -f "$presets" ]]; then
	fail "export_presets.cfg is missing."
else
	grep -q '^gradle_build/use_gradle_build=true$' "$presets" || fail "export_presets.cfg must set gradle_build/use_gradle_build=true."
	if grep -q '^gradle_build/use_gradle_build=false' "$presets"; then
		fail "an Android preset has gradle_build/use_gradle_build=false; the cleartext rules only work with the Gradle build."
	fi
	for key in custom_template/debug custom_template/release gradle_build/android_source_template; do
		if grep -Eq "^${key}=\".+\"" "$presets"; then
			fail "export_presets.cfg sets $key; a custom template could change cleartext. Leave it empty."
		fi
	done
fi

if ((failed == 0)); then
	echo "OK: cleartext is allowed only in the debug build."
fi
exit "$failed"
