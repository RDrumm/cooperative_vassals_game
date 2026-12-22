#!/usr/bin/env bash
# Opt-in: installs a git pre-commit hook that runs tools/android/check_secrets.sh on what is staged, so a leak is
# stopped before it is committed (CI only sees it after the push, and this repository is public).
#
#   bash tools/secrets/install_hook.sh
#
# The hook is shared by every worktree of this clone. It never replaces a pre-commit hook it did not write. To remove
# it, delete the file this script names. `git commit --no-verify` skips it; CI still runs the check.
set -euo pipefail

marker="# cooperative_vassals_game secrets pre-commit hook"
hooks="$(git rev-parse --git-path hooks)"
hook="$hooks/pre-commit"

if [[ -e "$hook" ]] && ! grep -qxF "$marker" "$hook"; then
	echo "$hook already exists and is not this hook; left as it is." >&2
	exit 1
fi
mkdir -p "$hooks"
{
	echo '#!/usr/bin/env bash'
	echo "$marker"
	cat <<'HOOK'
set -euo pipefail
top="$(git rev-parse --show-toplevel)"
check="$top/tools/android/check_secrets.sh"
if [[ ! -f "$check" ]]; then
	echo "pre-commit: no secrets check in this checkout; skipped." >&2
	exit 0
fi
# The staged files, not the working copy: a secret staged and then edited out of the file is still committed.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git checkout-index -a --prefix="$tmp/"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
git -C "$tmp" init -q
git -C "$tmp" -c core.autocrlf=false add -A -f
bash "$check" --root "$tmp"
HOOK
} >"$hook"
chmod +x "$hook"
echo "Installed $hook"
