#!/usr/bin/env bash
# Shared helpers for locating the pinned Godot build. Source this, do not run it.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GODOT_VERSION="$(tr -d '[:space:]' < "$REPO_ROOT/.godot-version")"
GODOT_DIR="$REPO_ROOT/.godot-engine/$GODOT_VERSION"

case "$(uname -s)" in
	MINGW* | MSYS* | CYGWIN*)
		GODOT_ASSET="Godot_v${GODOT_VERSION}_win64.exe.zip"
		GODOT_BIN="$GODOT_DIR/Godot_v${GODOT_VERSION}_win64_console.exe"
		;;
	Linux)
		GODOT_ASSET="Godot_v${GODOT_VERSION}_linux.x86_64.zip"
		GODOT_BIN="$GODOT_DIR/Godot_v${GODOT_VERSION}_linux.x86_64"
		;;
	*)
		echo "Unsupported platform: $(uname -s)" >&2
		return 1 2>/dev/null || exit 1
		;;
esac
