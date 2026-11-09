#!/usr/bin/env bash
# The Android export checks that need no SDK: cleartext only in debug builds, and no signing key or password in the
# repository. CI runs this; build_debug.sh runs the cleartext check too.
set -uo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
status=0
bash "$dir/check_cleartext.sh" || status=1
bash "$dir/check_secrets.sh" || status=1
exit "$status"
