#!/usr/bin/env bash
# Installs the Godot build pinned in .godot-version and builds the import cache.
# Safe to run repeatedly: an installed build is reused and a re-import is a no-op.
set -euo pipefail

# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

BASE_URL="https://github.com/godotengine/godot-builds/releases/download/$GODOT_VERSION"

if [[ ! -x "$GODOT_BIN" ]]; then
	echo "Installing Godot $GODOT_VERSION..."
	tmp="$(mktemp -d)"
	trap 'rm -rf "$tmp"' EXIT

	curl -fsSL --retry 3 -o "$tmp/$GODOT_ASSET" "$BASE_URL/$GODOT_ASSET"
	curl -fsSL --retry 3 -o "$tmp/SHA512-SUMS.txt" "$BASE_URL/SHA512-SUMS.txt"
	(cd "$tmp" && grep " $GODOT_ASSET\$" SHA512-SUMS.txt | sha512sum -c - >/dev/null)

	rm -rf "$GODOT_DIR"
	mkdir -p "$GODOT_DIR"
	unzip -q -o "$tmp/$GODOT_ASSET" -d "$GODOT_DIR"
	chmod +x "$GODOT_BIN"
else
	echo "Godot $GODOT_VERSION already installed."
fi

echo "Building import cache..."
cd "$REPO_ROOT"
"$GODOT_BIN" --headless --path "$REPO_ROOT" --import >/dev/null 2>&1 || true
# The first import can exit non-zero while it registers new class names; the second must succeed.
"$GODOT_BIN" --headless --path "$REPO_ROOT" --import >/dev/null

echo "Godot ready: $GODOT_BIN"
