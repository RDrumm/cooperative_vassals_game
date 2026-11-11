#!/usr/bin/env bash
# Fails if a RELEASE export could allow cleartext (plain http), or if a DEBUG export could not.
#
#   tools/android/check_cleartext.sh [--root DIR]
#       Checks the sources: the only cleartext setting is the debug-only manifest overlay
#       (tools/android/overlay/standardDebug/AndroidManifest.xml, copied to android/build/src/standardDebug/), and nothing a release
#       build picks up (the main manifest, a release overlay, a network security config, a custom template) allows it.
#   tools/android/check_cleartext.sh --apk FILE --expect cleartext|none
#       Checks a built APK's manifest with aapt2: "cleartext" for a debug build, "none" for a release build.
#       For "none" it also reads targetSdkVersion: at API 27 or lower Android's default is cleartext ALLOWED, so a release
#       build must target 28 or higher. A missing or unreadable value fails (unknown fails closed).
#       CV_AAPT2 overrides the aapt2 path (the self-test uses a stub).
#
# The source check also requires every Android preset to pin gradle_build/target_sdk="<28 or higher>" (#121; docs/android.md).
# Failure messages name the file and the rule, never the value found.
#
# Cleartext is enforced at export, not in game code: Android refuses plain http unless the manifest allows it.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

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
		# Every targetSdkVersion in the manifest must be a number of 28 or more: decimal, or hex as aapt2 prints some integers.
		sdk_lines="$(grep 'targetSdkVersion' <<<"$manifest" || true)"
		if [[ -z "$sdk_lines" ]]; then
			fail "$apk has no targetSdkVersion; a release build must target API 28 or higher (below that Android allows cleartext by default)."
		else
			while IFS= read -r line; do
				raw="${line##*=}"
				raw="${raw//[[:space:]]/}"
				if [[ "$raw" =~ ^[0-9]{1,4}$ ]]; then
					level=$((10#$raw))
				elif [[ "$raw" =~ ^\(type0x10\)0x[0-9a-fA-F]{1,4}$ ]]; then
					level=$((16#${raw##*0x}))
				else
					level=-1
				fi
				((level >= 28)) || fail "$apk has a targetSdkVersion that is below 28 or unreadable; a release build must target API 28 or higher (below that Android allows cleartext by default)."
			done <<<"$sdk_lines"
		fi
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

# 5. Every Android preset pins the target SDK to 28 or higher. At API 27 or lower Android's default for
#    usesCleartextTraffic is true, so a release build could allow cleartext without any manifest line. The value must be
#    pinned (not "" for the template default, which Gradle also uses for any non-number), quoted, and decimal digits only,
#    so there is no "unknown" that passes. Debug and release share the preset, so both are covered.
#    awk prints the id of each Android preset (platform="Android", or any options section with a gradle_build/ key) whose
#    [preset.N.options] section lacks exactly one valid line, so a value in another section does not count. Godot's
#    ConfigFile parser skips leading spaces and tabs before a header and a key, so the headers here allow them too; any
#    other line that starts a section ("[" first) ends the current one, and any line mentioning target_sdk outside the
#    options section of an Android preset makes the check fail (printed as "stray"), so nothing hides in a section this
#    pattern did not recognise. A header line that is not exactly "[preset.N]" or "[preset.N.options]" (plus spaces or
#    tabs) is unrecognised: if it is a preset header or mentions platform, gradle_build/ or target_sdk it fails closed, even
#    with a harmless comment after the bracket.
if [[ -f "$presets" ]]; then
	bad_presets="$(tr -d '\r' <"$presets" | awk '
		/^[ \t]*\[preset\.[0-9]+\][ \t]*$/ { id = $0; gsub(/[^0-9]/, "", id); section = "preset"; next }
		/^[ \t]*\[preset\.[0-9]+\.options\][ \t]*$/ { id = $0; sub(/\.options.*/, "", id); gsub(/[^0-9]/, "", id); section = "options"; next }
		/^[ \t]*\[/ {
			# Not a clean preset header. A header carrying text (a key, a comment) is read by Godot in ways this pattern
			# does not follow, so it fails closed when it is a preset header or mentions what the rule is about.
			if (index($0, "platform") || index($0, "gradle_build/") || index($0, "target_sdk") || $0 ~ /^[ \t]*\[preset/) stray = 1
			section = "other"; next
		}
		section == "preset" && /^[ \t]*platform[ \t]*=[ \t]*"Android"[ \t]*$/ { android[id] = 1 }
		section == "options" && /^[ \t]*gradle_build\// { android[id] = 1 }
		index($0, "target_sdk") && section != "options" { stray = 1 }
		section == "options" && index($0, "target_sdk") {
			mention[id] = 1
			if ($0 ~ /^[ \t]*gradle_build\/target_sdk[ \t]*=[ \t]*"[0-9]+"[ \t]*$/) {
				v = $0; sub(/^[^"]*"/, "", v); sub(/".*$/, "", v); sub(/^0+/, "", v)
				seen[id]++
				if (length(v) > 3 || v + 0 < 28) low[id] = 1
			} else {
				invalid[id] = 1
			}
		}
		END {
			for (i in mention) if (!(i in android)) stray = 1
			for (i in android) if (seen[i] != 1 || low[i] || invalid[i]) print i
			if (stray) print "stray"
		}
	' | sort -n)"
	if [[ -z "$bad_presets" ]] && ! grep -Eq '^platform="Android"' "$presets"; then
		fail "export_presets.cfg has no Android preset, so the target SDK could not be checked."
	fi
	for id in $bad_presets; do
		if [[ "$id" == stray ]]; then
			fail "export_presets.cfg mentions target_sdk outside the [preset.N.options] section of an Android preset (a stray or indented section); the target SDK must be set only there. See docs/android.md."
			continue
		fi
		fail "export_presets.cfg: Android preset $id must set gradle_build/target_sdk=\"<28 or higher>\" exactly once in [preset.$id.options] (a quoted whole number; empty, missing, unreadable or below 28 fails, because below 28 Android allows cleartext by default). See docs/android.md."
	done
fi

if ((failed == 0)); then
	echo "OK: cleartext is allowed only in the debug build."
fi
exit "$failed"
