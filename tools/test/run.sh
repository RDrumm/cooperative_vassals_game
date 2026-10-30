#!/usr/bin/env bash
# Runs a GUT test file and fails if it ran zero tests.
# Usage: tools/test/run.sh <res://tests/... or tests/... file>
# With no argument, runs every test under tests/ (used by CI).
# Set GUT_JUNIT_XML to a path to also write a JUnit report.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../godot/common.sh"

if [[ ! -x "$GODOT_BIN" ]]; then
	echo "Godot is not installed; run tools/godot/ensure.sh first." >&2
	exit 1
fi

args=(--headless --path "$REPO_ROOT" -s addons/gut/gut_cmdln.gd -gexit)
if [[ $# -ge 1 ]]; then
	file="${1#res://}"
	if [[ ! -f "$REPO_ROOT/$file" ]]; then
		echo "Test file not found: $1" >&2
		exit 1
	fi
	args+=("-gtest=res://$file")
else
	args+=(-gdir=res://tests -ginclude_subdirs)
fi
if [[ -n "${GUT_JUNIT_XML:-}" ]]; then
	mkdir -p "$(dirname "$GUT_JUNIT_XML")"
	args+=("-gjunit_xml_file=$(cd "$(dirname "$GUT_JUNIT_XML")" && pwd)/$(basename "$GUT_JUNIT_XML")")
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

status=0
"$GODOT_BIN" "${args[@]}" 2>&1 | tee "$log" || status=$?

# GUT prints "Tests   N" in its totals block.
count="$(tr -d '\r' < "$log" | sed -n 's/^[[:space:]]*Tests[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' | tail -n 1)"
if [[ -z "$count" || "$count" -eq 0 ]]; then
	echo "FAIL: no tests were run." >&2
	exit 1
fi
if [[ $status -ne 0 ]]; then
	exit "$status"
fi
