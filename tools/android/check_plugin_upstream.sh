#!/usr/bin/env bash
# Early warning that the third-party push plugin may be abandoned (#62, docs/push.md): asks the GitHub API about the
# plugin's repository and fails when it is archived or its latest release is older than MAX_RELEASE_AGE_MONTHS. Prints
# the pinned version, the latest version and the latest release date. The weekly workflow
# .github/workflows/plugin-watch.yml runs it. Needs gh (GH_TOKEN in CI, your gh login locally) and GNU date; no secrets
# and no Android tooling.
#
# Exit 0: not archived and recently released. Exit 1: archived or stale. Exit 2: could not check (API error, no
# release, an unreadable answer or no pinned version) or arguments were given; never reported as healthy.
set -uo pipefail

if (($# > 0)); then
	echo "Usage: bash tools/android/check_plugin_upstream.sh (takes no arguments)" >&2
	exit 2
fi

PLUGIN_REPO="godot-x/firebase"
MAX_RELEASE_AGE_MONTHS=6

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

cannot_check() {
	echo "CANNOT CHECK: $1" >&2
	exit 2
}

# The pinned version is recorded once for the build, in common.sh.
pinned="$(sed -n 's/^FIREBASE_PLUGIN_VERSION="\([^"]*\)"\r\{0,1\}$/\1/p' "$dir/common.sh")"
[[ -n "$pinned" ]] || cannot_check "no FIREBASE_PLUGIN_VERSION=\"...\" line in $dir/common.sh."
echo "Plugin repository: $PLUGIN_REPO"
echo "Pinned version:    $pinned"

archived="$(gh api "repos/$PLUGIN_REPO" --jq .archived)" || cannot_check "the GitHub API request for $PLUGIN_REPO failed."
[[ "$archived" == true || "$archived" == false ]] || cannot_check "unexpected 'archived' value from the GitHub API."

# releases/latest leaves out drafts and prereleases, and answers 404 when there is no release.
latest="$(gh api "repos/$PLUGIN_REPO/releases/latest" --jq '.tag_name + " " + .published_at')" ||
	cannot_check "the GitHub API request for the latest release of $PLUGIN_REPO failed."
latest="${latest%$'\r'}"
published="${latest##* }"
version="${latest% *}"
[[ -n "$version" && "$published" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
	cannot_check "unexpected latest release answer from the GitHub API."
published_epoch="$(date -u -d "$published" +%s)" || cannot_check "unreadable release date."
cutoff_epoch="$(date -u -d "$MAX_RELEASE_AGE_MONTHS months ago" +%s)" || cannot_check "could not compute the cutoff date."

echo "Latest version:    $version"
echo "Latest released:   $published"

status=0
if [[ "$archived" == true ]]; then
	echo "FAIL: $PLUGIN_REPO is archived." >&2
	status=1
fi
if ((published_epoch < cutoff_epoch)); then
	echo "FAIL: the latest release is older than $MAX_RELEASE_AGE_MONTHS months." >&2
	status=1
fi
if ((status == 0)); then
	echo "OK: not archived, and released within the last $MAX_RELEASE_AGE_MONTHS months."
else
	echo "See 'Watching the plugin' in docs/push.md." >&2
fi
exit "$status"
