#!/usr/bin/env bash
# Fails when a workflow or action file uses outside code that is not pinned to an exact version (#209).
# Usage: bash tools/ci/check_action_pins.sh [repository root]. The rules are at the top of check_action_pins.py.
# Needs Python with PyYAML, which tools/lint/ensure.sh installs along with gdlint.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../lint/python.sh"
"${PYTHON[@]}" "$here/check_action_pins.py" "${1:-$here/../..}"
