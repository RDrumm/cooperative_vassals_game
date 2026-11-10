#!/usr/bin/env bash
# Fails if a signing key or a password is, or could easily become, part of the repository.
#
#   tools/android/check_secrets.sh [--root DIR]
#
# It looks at every file git tracks or would add (not the ignored ones) and fails on:
#   - a keystore or key file (*.keystore, *.jks, *.p12, *.pfx) or export_credentials.cfg;
#   - a keystore path, user or password set in export_presets.cfg (the release key comes from environment variables);
#   - a keystore password or user assigned a literal value (GODOT_ANDROID_KEYSTORE_*, -storepass/-keypass);
#   - a .gitignore that does not ignore those key files and the generated build config.
#
# Stopgap: a hand-written first cut, not a general scanner.
# Remove when: the scope widens beyond these Android signing files, or a pinned scanner is adopted (#147).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
while [[ $# -gt 0 ]]; do
	case "$1" in
	--root) root="$(cd "${2:?--root needs a folder}" && pwd)"; shift 2 ;;
	*) echo "Unknown argument: $1" >&2; exit 2 ;;
	esac
done

failed=0
fail() {
	echo "FAIL: $*" >&2
	failed=1
}

cd "$root"
if git rev-parse --git-dir >/dev/null 2>&1; then
	files="$(git ls-files -co --exclude-standard)"
else
	files="$(find . -type f -not -path './.git/*' -not -path './.godot*/*' -not -path './addons/*' -not -path './server/node_modules/*' | sed 's|^\./||')"
fi

while IFS= read -r file; do
	[[ -n "$file" && -f "$file" ]] || continue
	case "$file" in
	*.keystore | *.jks | *.p12 | *.pfx | */export_credentials.cfg | export_credentials.cfg)
		fail "$file is a signing key or credentials file; it must never be committed (keep it outside the repository)."
		;;
	esac
done <<<"$files"

if [[ -f export_presets.cfg ]]; then
	if grep -Eq '^keystore/[a-z_]+="[^"]+"' export_presets.cfg; then
		fail "export_presets.cfg sets a keystore path, user or password. Leave every keystore/* value empty; the release key comes from environment variables (docs/android.md)."
	fi
fi

# A literal value after the name; "$NAME" or "${NAME}" style references and empty values are fine.
QUOTES="[\"']"
LITERAL_PASSWORD="(GODOT_ANDROID_KEYSTORE_[A-Z_]*(PASSWORD|USER)=|(-storepass|-keypass)[ =]+)${QUOTES}?[A-Za-z0-9!@#%^&*_+-]"
while IFS= read -r file; do
	[[ -n "$file" && -f "$file" ]] || continue
	case "$file" in
	addons/* | server/package-lock.json | tools/android/check_secrets.sh | tools/android/android_test.sh) continue ;;
	esac
	if grep -Iq . "$file" 2>/dev/null && grep -Eq "$LITERAL_PASSWORD" "$file"; then
		fail "$file assigns a literal keystore password or user. Read it from the environment instead."
	fi
done <<<"$files"

for pattern in '*.keystore' '*.jks' '*.p12' '*.pfx' 'export_credentials.cfg' 'build_config.generated.cfg'; do
	if [[ ! -f .gitignore ]] || ! grep -Fxq "$pattern" .gitignore; then
		fail ".gitignore must list $pattern."
	fi
done

if ((failed == 0)); then
	echo "OK: no signing key or password in the repository."
fi
exit "$failed"
