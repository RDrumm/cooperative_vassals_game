#!/usr/bin/env bash
# Fails if a secret is, or could easily become, part of the repository.
#
#   tools/android/check_secrets.sh [--root DIR]
#
# It looks at every file git tracks or would add (not the ignored ones). Contents are scanned by the pinned gitleaks
# (tools/secrets/ensure.sh, installed on first use) twice: with this project's rules (.gitleaks.toml, described
# there) and with gitleaks' default rules. gitleaks:allow comments and .gitleaksignore files are ignored.
# What stays in this script, because gitleaks cannot do it:
#   - key and credential files by name, matched case-insensitively (gitleaks skips empty and archive-like files):
#     *.keystore, *.jks, *.p12, *.pfx, *.pem, *.key, *.p8, export_credentials.cfg, keystore.properties,
#     google-services*.json, *service-account*.json, *service_account*.json, *firebase-adminsdk*.json, .env and .env.* (but not *.example),
#     and an extensionless file whose name contains "keystore";
#   - any file that starts with the JKS or JCEKS magic bytes;
#   - making gitleaks read every file: it silently skips files by name and by first bytes and cuts large ones, so it
#     is given neutrally named, padded pieces (scan_copy.pl), with NUL bytes removed so UTF-16 text is read;
#   - a .gitignore that does not ignore the key files and the generated build config.
# A failure names the file, the line, the rule and the variable or option, never the value.
# Not covered: git history, APKs and other compressed files, secrets in a form no rule knows, anything outside the
# repository. Content is not scanned in addons/, server/package-lock.json and the two files that have to spell the
# patterns out (this script and android_test.sh); their names and magic bytes are still checked. The corpus under
# tools/android/secrets_corpus/ stores its data encoded and is scanned like everything else.
#
# Needs bash 4 or newer and perl (Git Bash and Ubuntu have them).
if (("${CHECK_SECRETS_BASH_MAJOR:-${BASH_VERSINFO[0]}}" < 4)); then
	echo "check_secrets.sh needs bash 4 or newer (this is bash ${BASH_VERSION}); on macOS install a newer bash." >&2
	exit 2
fi
set -euo pipefail
export LC_ALL=C

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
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
	while IFS= read -r -d '' f; do files+=("${f#./}"); done < <(find . -type f -not -path './.git/*' -not -path './.godot*/*' -not -path './.gitleaks/*' -not -path './addons/*' -not -path './server/node_modules/*' -print0)
fi

# Key files by name and by first bytes (no process is started per file); the rest are collected for the content scan.
scan=()
for file in "${files[@]}"; do
	[[ -f "$file" ]] || continue
	base="${file##*/}"
	lower="${base,,}"
	case "$lower" in
	*.keystore | *.jks | *.p12 | *.pfx | *.pem | *.key | *.p8 | export_credentials.cfg | keystore.properties)
		fail "$file is a signing key or credentials file; it must never be committed (keep it outside the repository)."
		continue
		;;
	*.example) ;;
	google-services*.json | *service-account*.json | *service_account*.json | *firebase-adminsdk*.json | .env | .env.*)
		fail "$file is a credentials file; it must never be committed (keep it outside the repository)."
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

tools="$here/../secrets"
# winpath <path>: a path the Windows binary understands (unchanged elsewhere).
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
# ensure.sh checks the binary's checksum on every run and prints its path.
gitleaks="$(bash "$tools/ensure.sh")" || { echo "FAIL: the secrets scanner could not be installed." >&2; exit 2; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tree"
: >"$tmp/map"
# A copy of exactly the files to scan, so ignored build output is not read, made so that gitleaks reads all of it.
if ((${#scan[@]} > 0)); then
	printf '%s\0' "${scan[@]}" | perl "$here/scan_copy.pl" "$(winpath "$tmp/tree")" "$(winpath "$tmp/map")" || {
		echo "FAIL: the files to scan could not be copied." >&2
		exit 2
	}
fi
# The path and line offset of each piece, by its number.
paths=()
offsets=()
while IFS=$'\t' read -r number offset path; do
	paths[number]="$path"
	offsets[number]="$offset"
done <"$tmp/map"
# The default rules alone; the project's rules are a separate pass so no default skip list applies to them.
printf '[extend]\nuseDefault = true\n' >"$tmp/default.toml"
# Only the rule, line and file are written out, so a secret never reaches the log.
printf '{{range .}}{{.RuleID}}\t{{.StartLine}}\t{{.File}}\n{{end}}' >"$tmp/report.tpl"
: >"$tmp/ignore"

# The name of the variable or option in a flagged line: never anything of the value.
NAMES='GODOT_ANDROID_KEYSTORE_[A-Z_]*(PASSWORD|USER)|-(src|dest)?(store|key)pass|--(ks|key)-pass|storePassword|keyPassword|INVITE_CODE_KEY|QA_TOKEN|DATABASE_URL|postgres(ql)?://|keystore/[a-z_]+'


declare -A seen=()

# run_scan <config>
run_scan() {
	local status=0 rule line file name number at
	(cd "$tmp/tree" && "$gitleaks" dir . --config "$(winpath "$1")" --ignore-gitleaks-allow \
		--gitleaks-ignore-path "$(winpath "$tmp/ignore")" --redact --exit-code 10 --no-banner --log-level error \
		--report-format template --report-template "$(winpath "$tmp/report.tpl")" --report-path - >"$tmp/found") || status=$?
	if ((status != 0 && status != 10)); then
		echo "FAIL: gitleaks did not run (exit $status)." >&2
		exit 2
	fi
	while IFS=$'\t' read -r rule line file; do
		file="${file#./}"
		name=""
		number="${file%%/*}"
		if [[ "$number" =~ ^[0-9]+$ && "$line" =~ ^[0-9]+$ && -n "${paths[number]:-}" ]]; then
			name="$(sed -n "${line},$((line + 1))p" "$tmp/tree/$file" | grep -aoiE -e "$NAMES" | head -n 1 || true)"
			at=$((line + offsets[number]))
			file="${paths[number]}"
		else
			at="$line"
		fi
		# The overlap between two pieces can report one secret twice.
		[[ -z "${seen["$rule $at $file"]:-}" ]] || continue
		seen["$rule $at $file"]=1
		fail "$file line $at: ${name:+$name: }secret found (rule $rule). Keep it outside the repository, or read it from an environment variable as \$VAR or \${VAR}."
	done <"$tmp/found"
	# A finding that could not be listed still fails.
	if ((status == 10)); then failed=1; fi
}
run_scan "$here/../../.gitleaks.toml"
run_scan "$tmp/default.toml"

for pattern in '*.keystore' '*.jks' '*.p12' '*.pfx' '*.pem' '*.key' '*.p8' 'keystore' 'export_credentials.cfg' 'build_config.generated.cfg'; do
	if [[ ! -f .gitignore ]] || ! grep -Fxq "$pattern" .gitignore; then
		fail ".gitignore must list $pattern."
	fi
done

if ((failed == 0)); then
	echo "OK: no secret found in the repository."
fi
exit "$failed"
