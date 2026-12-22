#!/usr/bin/env bash
# Frozen copy of check_secrets.sh as it was before gitleaks (#147). Test data only; never edit it.
# Fails if a signing key or a password is, or could easily become, part of the repository.
#
#   tools/android/check_secrets.sh [--root DIR]
#
# Stopgap: a hand-written scanner for the few secrets this project has. Remove when a pinned scanner replaces it
# (#147); tools/android/secrets_corpus/ is the acceptance test for that replacement.
#
# It looks at every file git tracks or would add (not the ignored ones) and fails on:
#   - a keystore or key file, matched case-insensitively: *.keystore, *.jks, *.p12, *.pfx, *.pem, *.key, *.p8,
#     export_credentials.cfg, an extensionless file whose name contains "keystore", any file that starts with the
#     JKS or JCEKS magic bytes, and any file with a PEM "-----BEGIN ... PRIVATE KEY-----" line;
#   - a keystore path, user or password set in export_presets.cfg (the release key comes from environment variables);
#   - a keystore password or user assigned a literal value (GODOT_ANDROID_KEYSTORE_*, -storepass/-keypass), written
#     NAME=x, NAME = x, NAME: x, "NAME": "x" or $env:NAME = "x". Every assignment on a line is judged on its own. Only
#     a pure variable reference is allowed as the value: $VAR, ${VAR}, $env:VAR, $1 or a GitHub Actions
#     ${{ secrets.NAME }} (optionally quoted, optionally followed by closing quotes or brackets, a comma or a semicolon;
#     after a ${{ }} only a trailing # comment may follow, other text is a literal: YAML joins it into the value).
#     Anything glued to it is a literal: NAME=$X"text", NAME="$X"text, NAME=${X}text, NAME=$X;text.
#     $(command), ${VAR:-default}, $VAR-suffix and a placeholder like <password> are not references: write
#     PW="$(pass show x)" under another name first and assign "$PW". The failure message names the file and the
#     variable, never the value;
#   - a .gitignore that does not ignore those key files and the generated build config.
# Not covered (deferred): more password spellings and value formats (#150), UTF-16 and NUL files (#151), scan scope such as
# google-services.json, service-account keys and .env (#152).
#
# Needs bash 4 or newer (Git Bash and Ubuntu have it). Forks are kept to a handful per run, not several per file.
# No folder is exempt from the password and PEM scans except addons/, server/package-lock.json and the two files that
# have to spell the patterns out (this script and android_test.sh); the corpus under tools/android/secrets_corpus/
# stores its data encoded and is scanned like everything else.
if (("${CHECK_SECRETS_BASH_MAJOR:-${BASH_VERSINFO[0]}}" < 4)); then
	echo "check_secrets.sh needs bash 4 or newer (this is bash ${BASH_VERSION}); on macOS install a newer bash." >&2
	exit 2
fi
set -euo pipefail
export LC_ALL=C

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
# File names come NUL-separated so names with spaces, quotes, newlines or non-ASCII bytes are not skipped.
files=()
if git rev-parse --git-dir >/dev/null 2>&1; then
	while IFS= read -r -d '' f; do files+=("$f"); done < <(git ls-files -co -z --exclude-standard)
else
	while IFS= read -r -d '' f; do files+=("${f#./}"); done < <(find . -type f -not -path './.git/*' -not -path './.godot*/*' -not -path './addons/*' -not -path './server/node_modules/*' -print0)
fi

# Key files by name and by first bytes (no process is started per file); the rest are collected for the content scan.
scan=()
for file in "${files[@]}"; do
	[[ -f "$file" ]] || continue
	base="${file##*/}"
	lower="${base,,}"
	case "$lower" in
	*.keystore | *.jks | *.p12 | *.pfx | *.pem | *.key | *.p8 | export_credentials.cfg)
		fail "$file is a signing key or credentials file; it must never be committed (keep it outside the repository)."
		continue
		;;
	esac
	if [[ "$lower" != *.* && "$lower" == *keystore* ]]; then
		fail "$file looks like a keystore; it must never be committed (keep it outside the repository)."
		continue
	fi
	magic=""
	IFS= read -r -N4 magic <"$file" 2>/dev/null || true
	if [[ "$magic" == $'\xfe\xed\xfe\xed' || "$magic" == $'\xce\xce\xce\xce' ]]; then
		fail "$file is a Java keystore (JKS/JCEKS); it must never be committed (keep it outside the repository)."
		continue
	fi
	case "$file" in
	addons/* | server/package-lock.json | tools/android/check_secrets.sh | tools/android/android_test.sh) ;;
	*) scan+=("$file") ;;
	esac
done

if [[ -f export_presets.cfg ]]; then
	if grep -Eq '^keystore/[a-z_]+="[^"]+"' export_presets.cfg; then
		fail "export_presets.cfg sets a keystore path, user or password. Leave every keystore/* value empty; the release key comes from environment variables (docs/android.md)."
	fi
fi

# A password or user assignment: the name (JSON may close its quote first), then = or : with optional spaces, or for
# keytool a space or = after -storepass/-keypass; then a value starting with a letter, digit, symbol, $, ( or ~.
# The value token runs to the next space, so text glued to a reference stays part of it. A GitHub Actions
# ${{ secrets.NAME }} (it has spaces) is matched together with any text after it up to a # comment; a comment is scanned again for assignments. An empty value or a <placeholder> never matches.
Q="[\"']"
PREFIX="(GODOT_ANDROID_KEYSTORE_[A-Z_]*(PASSWORD|USER)${Q}?[[:blank:]]*[=:][[:blank:]]*|(-storepass|-keypass)[ =]+)${Q}?"
ACTIONS='\$\{\{[[:blank:]]*secrets\.[A-Za-z_][A-Za-z0-9_]*[[:blank:]]*\}\}'
ASSIGN="${PREFIX}(${ACTIONS}[^[:space:]]*([[:blank:]]+[^#[:blank:]][^#]*)?|[A-Za-z0-9!@#%^&*_+~(\$-][^[:space:]]*)"
# The only allowed values: $VAR, ${VAR}, $env:VAR, $1 and ${{ secrets.NAME }}, then only closing quotes or brackets,
# commas and semicolons (JSON, YAML, subshells, "cmd; other").
PURE='\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9]|env:[A-Za-z_][A-Za-z0-9_]*)'
TRAIL="[]\"';,)}]*"
PEM='-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----'

# Judges each assignment on its own: one reference on a line must not hide a literal on the same line.
check_assignments() {
	local m
	while IFS= read -r m; do
		if ! [[ "$m" =~ ^${PREFIX}(${PURE}${TRAIL}|${ACTIONS}${TRAIL})$ ]]; then
			# Name the variable only: the value is a secret and CI logs are public to everyone with access.
			[[ "$m" =~ (GODOT_ANDROID_KEYSTORE_[A-Z_]*(PASSWORD|USER)|-storepass|-keypass) ]] || true
			fail "$1 assigns a literal value to ${BASH_REMATCH[1]:-a keystore password or user}. Read it from an environment variable instead, assigned as \$VAR or \${VAR}."
			return
		fi
	done < <(grep -IoE -e "$ASSIGN" -- "$1" || true)
}

# One grep per chunk of files lists the candidates (names NUL-separated); only those are looked at one by one.
for ((i = 0; i < ${#scan[@]}; i += 200)); do
	chunk=("${scan[@]:i:200}")
	while IFS= read -r -d '' f; do
		check_assignments "$f"
	done < <(grep -IlZE -e "$ASSIGN" -- "${chunk[@]}" || true)
	while IFS= read -r -d '' f; do
		fail "$f contains a PEM private key; it must never be committed (keep it outside the repository)."
	done < <(grep -IlZE -e "$PEM" -- "${chunk[@]}" || true)
done

for pattern in '*.keystore' '*.jks' '*.p12' '*.pfx' '*.pem' '*.key' '*.p8' 'keystore' 'export_credentials.cfg' 'build_config.generated.cfg'; do
	if [[ ! -f .gitignore ]] || ! grep -Fxq "$pattern" .gitignore; then
		fail ".gitignore must list $pattern."
	fi
done

if ((failed == 0)); then
	echo "OK: no signing key or password in the repository."
fi
exit "$failed"
