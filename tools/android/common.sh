#!/usr/bin/env bash
# Shared helpers for the Android scripts. Source this, do not run it. Git Bash on Windows (Linux works for the checks).

ANDROID_TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$ANDROID_TOOLS_DIR/../.." && pwd)"
source "$REPO_ROOT/tools/godot/common.sh"

ANDROID_PACKAGE="com.cooperativevassals.game"
BUILD_DIR="$REPO_ROOT/build/android"
DEBUG_APK="$BUILD_DIR/cooperative-vassals-debug.apk"
RELEASE_APK="$BUILD_DIR/cooperative-vassals-release.apk"
BAKED_CONFIG="$REPO_ROOT/build_config.generated.cfg"
# godot_export's log lives here (not in the system temp folder) so a later build can find and delete one a hard kill left.
EXPORT_LOG_DIR="$BUILD_DIR/tmp"
# The pinned push plugin (third_party/godotx-firebase/<version>/, docs/push.md) and Google's Gradle plugin it needs.
FIREBASE_PLUGIN_VERSION="3.1.0"
GOOGLE_SERVICES_PLUGIN_VERSION="4.4.4"
FIREBASE_CONFIG="$REPO_ROOT/google-services.json"
DEBUG_PRESET="Android Debug"
RELEASE_PRESET="Android Release"

# The Godot editor settings file, which holds the Java and Android SDK paths the editor was set up with.
editor_settings_file() {
	local dir file
	case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) dir="$(cygpath -u "${APPDATA:-}")/Godot" ;;
	Darwin) dir="$HOME/Library/Application Support/Godot" ;;
	*) dir="${XDG_CONFIG_HOME:-$HOME/.config}/godot" ;;
	esac
	# editor_settings-<major>.<minor>.tres, for example editor_settings-4.7.tres.
	file="$dir/editor_settings-$(echo "$GODOT_VERSION" | cut -d. -f1,2 | cut -d- -f1).tres"
	[[ -f "$file" ]] && echo "$file"
}

# Reads one string setting (for example export/android/android_sdk_path) from the editor settings, as a Unix path.
editor_setting_path() {
	local file raw
	file="$(editor_settings_file)" || return 1
	raw="$(sed -n "s|^$1 = \"\(.*\)\"\r\{0,1\}$|\1|p" "$file" | head -n1 | sed 's|\\|/|g')"
	[[ -n "$raw" ]] || return 1
	case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) cygpath -u "$raw" ;;
	*) echo "$raw" ;;
	esac
}

# Prints the Android SDK folder: ANDROID_HOME, then ANDROID_SDK_ROOT, then the Godot editor setting.
find_android_sdk() {
	local candidate
	for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}"; do
		if [[ -n "$candidate" && -d "$candidate" ]]; then
			echo "$candidate"
			return 0
		fi
	done
	candidate="$(editor_setting_path export/android/android_sdk_path)" || return 1
	[[ -d "$candidate" ]] && echo "$candidate"
}

# Prints the JDK folder: JAVA_HOME, then the Godot editor setting.
find_java_home() {
	if [[ -n "${JAVA_HOME:-}" && -d "$JAVA_HOME" ]]; then
		echo "$JAVA_HOME"
		return 0
	fi
	local candidate
	candidate="$(editor_setting_path export/android/java_sdk_path)" || return 1
	[[ -d "$candidate" ]] && echo "$candidate"
}

# Prints the path of adb: the SDK's platform-tools first (it is not on PATH by default), then PATH.
find_adb() {
	local sdk
	if sdk="$(find_android_sdk)"; then
		for exe in "$sdk/platform-tools/adb.exe" "$sdk/platform-tools/adb"; do
			if [[ -x "$exe" ]]; then
				echo "$exe"
				return 0
			fi
		done
	fi
	command -v adb
}

# Prints the newest build-tools copy of the named tool (for example aapt2), or fails when there is none.
find_build_tool() {
	local sdk dir exe
	sdk="$(find_android_sdk)" || return 1
	for dir in $(ls -d "$sdk"/build-tools/* 2>/dev/null | sort -rV); do
		for exe in "$dir/$1.exe" "$dir/$1"; do
			if [[ -x "$exe" ]]; then
				echo "$exe"
				return 0
			fi
		done
	done
	return 1
}

# The export templates folder for the pinned engine, for example .../Godot/export_templates/4.7.2.stable.
export_templates_dir() {
	local base
	case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*) base="$(cygpath -u "${APPDATA:-}")/Godot/export_templates" ;;
	Darwin) base="$HOME/Library/Application Support/Godot/export_templates" ;;
	*) base="${XDG_DATA_HOME:-$HOME/.local/share}/godot/export_templates" ;;
	esac
	echo "$base/$(echo "$GODOT_VERSION" | sed 's/-/./')"
}

# True for an http:// or https:// URL with a host, an optional port and an optional path, and nothing that could hide
# the host (user info, spaces, quotes, backslashes, query or fragment).
is_server_url() {
	[[ "$1" =~ ^https?://[A-Za-z0-9._-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ || "$1" =~ ^https?://\[[0-9A-Fa-f:]+\](:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]]
}

# True when an http:// URL names a host only your own network can reach: this machine, a private IPv4 range (10/8,
# 172.16/12, 192.168/16), link-local 169.254/16, or a .local name. https:// URLs are not judged here. A debug build sends
# the permanent account token in clear over http, so the URL must not point at the public internet.
is_private_http_host() {
	[[ "$1" =~ ^http:// ]] || return 0
	local host="${1#http://}"
	host="${host%%/*}"
	if [[ "$host" == \[* ]]; then
		[[ "$host" =~ ^\[::1\] ]]
		return
	fi
	host="${host%%:*}"
	[[ "$host" == "localhost" || "$host" == *.local ]] && return 0
	local a b
	if [[ "$host" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
		a=${BASH_REMATCH[1]} b=${BASH_REMATCH[2]}
		((10#$a == 10 || 10#$a == 127)) && return 0
		((10#$a == 192 && 10#$b == 168)) && return 0
		((10#$a == 169 && 10#$b == 254)) && return 0
		((10#$a == 172 && 10#$b >= 16 && 10#$b <= 31)) && return 0
	fi
	return 1
}

# Checks a built APK's manifest with aapt2. Arguments: APK, cleartext|none. Status 3 when aapt2 cannot be found (never 0, so a
# skipped inspection is not mistaken for a pass), status 1 when the manifest is wrong.
verify_apk_manifest() {
	if [[ -z "${CV_AAPT2:-}" ]] && ! find_build_tool aapt2 >/dev/null; then
		echo "aapt2 not found (install Android build-tools 36.1.0, docs/android.md): the APK manifest could not be inspected." >&2
		return 3
	fi
	bash "$ANDROID_TOOLS_DIR/check_cleartext.sh" --apk "$1" --expect "$2"
}

# Writes the generated, git-ignored config the game reads (ServerConfig). Arguments: server URL, build label.
write_baked_config() {
	printf '[build]\nserver_url="%s"\nlabel="%s"\n' "$1" "$2" >"$BAKED_CONFIG"
}

# Deletes what a hard-killed build leaves behind (a kill skips the EXIT trap, also in Git Bash on Windows): the baked
# config, which would redirect desktop runs and manual editor exports to the LAN server, and godot_export's logs, which
# hold the full Godot output. Call it at the start of every build, before write_baked_config.
clean_stale_build_files() {
	if [[ -e "$BAKED_CONFIG" ]]; then
		echo "Removing a stale $(basename "$BAKED_CONFIG") left by an interrupted build." >&2
		rm -f "$BAKED_CONFIG"
	fi
	rm -f "$EXPORT_LOG_DIR"/godot_export.* 2>/dev/null || true
}

# Warns when the baked config exists outside a build (a killed build left it), because it silently redirects a desktop
# run or a manual editor export to its server URL. Never fails.
warn_stale_baked_config() {
	if [[ -e "$BAKED_CONFIG" ]]; then
		echo "WARNING: $BAKED_CONFIG exists but no build is running. It redirects desktop runs and editor exports to the server URL inside it. Delete it (a killed build_debug.sh left it) or run a build, which removes it." >&2
	fi
	return 0
}

# Fails, saying what to do, when the Firebase config the Android build needs is missing.
require_firebase_config() {
	[[ -s "$FIREBASE_CONFIG" ]] && return 0
	echo "Missing $FIREBASE_CONFIG: push needs the Firebase project's Android config in the project root (git-ignored; docs/push.md, 'Designer steps')." >&2
	return 1
}

# "<version> <short commit>[-dirty] <build type> <UTC time>", for --check-server.
build_label() {
	local version commit dirty=""
	version="$(sed -n 's/^config\/version="\(.*\)"$/\1/p' "$REPO_ROOT/project.godot" | head -n1)"
	commit="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)"
	[[ -n "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null)" ]] && dirty="-dirty"
	echo "${version:-0.0.0} ${commit}${dirty} $1 $(date -u +%Y-%m-%dT%H:%MZ)"
}

# Workaround. Remove when: a newer pinned Godot exits by itself after a headless Gradle export (retest on each Godot
# bump; #148).
# Runs the pinned Godot in headless export mode. Arguments: --export-debug|--export-release, preset name, output path.
# Godot 4.7.2 prints "[ DONE ] export" and writes the APK, but with the Gradle build its headless process then does not
# exit (observed on Windows; the Gradle daemon and adb keep it alive). So this waits for that line, gives Godot a few
# seconds to exit by itself, and then stops it. Status 1 when the export failed or the output file is missing.
godot_export() {
	local log pid status=0 done_at=0 waited=0 limit=1200
	mkdir -p "$EXPORT_LOG_DIR"
	log="$(mktemp "$EXPORT_LOG_DIR/godot_export.XXXXXX")"
	"$GODOT_BIN" --headless --path "$REPO_ROOT" "$1" "$2" "$3" >"$log" 2>&1 &
	pid=$!
	while kill -0 "$pid" 2>/dev/null; do
		if ((done_at == 0)) && grep -aq "DONE.*export" "$log"; then
			done_at=$waited
		fi
		if grep -aq "Project export for preset.*failed" "$log" || ((done_at > 0 && waited - done_at >= 15)) || ((waited >= limit)); then
			local winpid
			winpid="$(cat "/proc/$pid/winpid" 2>/dev/null || echo "$pid")"
			taskkill //F //PID "$winpid" >/dev/null 2>&1 || kill "$pid" 2>/dev/null || true
			break
		fi
		sleep 1
		waited=$((waited + 1))
	done
	wait "$pid" 2>/dev/null || true
	# The log has terminal colour codes and progress lines; keep the lines that matter.
	sed -e "s/[[0-9;]*m//g" "$log" | grep -a -E "ERROR|WARNING|SCRIPT|DONE.*export|Exception|FAILED|BUILD" || true
	if grep -aq "ERROR: " "$log" && grep -aq "export for preset.*failed" "$log"; then
		status=1
	fi
	rm -f "$log"
	[[ -s "$3" ]] || status=1
	return "$status"
}
