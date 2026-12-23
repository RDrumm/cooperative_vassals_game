#!/usr/bin/env bash
# Installs the gitleaks release pinned here into the git-ignored .gitleaks/ folder and prints the binary's path.
# Safe to run repeatedly: an installed binary is reused only if it still has the pinned checksum, otherwise it is
# downloaded again. A failed download or a checksum mismatch fails.
# To update: change GITLEAKS_VERSION, replace SHA256SUMS with the lines from the release's checksums file, and
# BINARY_SHA256SUMS with the checksum of the binary inside each of those archives ("<hash>  <os>_<arch>").
set -euo pipefail

GITLEAKS_VERSION=8.30.1
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*) os=windows ext=zip bin=gitleaks.exe ;;
Linux) os=linux ext=tar.gz bin=gitleaks ;;
Darwin) os=darwin ext=tar.gz bin=gitleaks ;;
*) echo "No pinned gitleaks for $(uname -s)." >&2; exit 1 ;;
esac
case "$(uname -m)" in
x86_64 | amd64) arch=x64 ;;
arm64 | aarch64) arch=arm64 ;;
*) echo "No pinned gitleaks for $(uname -m)." >&2; exit 1 ;;
esac

pinned="$(awk -v key="${os}_${arch}" '$2 == key { print $1 }' "$here/BINARY_SHA256SUMS")"
[[ -n "$pinned" ]] || { echo "No binary checksum for ${os}_${arch} in tools/secrets/BINARY_SHA256SUMS." >&2; exit 1; }
# has_pinned <file>: true if the file is the pinned binary.
has_pinned() { [[ -f "$1" ]] && printf '%s  %s\n' "$pinned" "$1" | sha256sum -c --status - 2>/dev/null; }
installed="$(cd "$here/../.." && pwd)/.gitleaks/$GITLEAKS_VERSION/$bin"
if has_pinned "$installed"; then
	chmod +x "$installed"
	echo "$installed"
	exit 0
fi

asset="gitleaks_${GITLEAKS_VERSION}_${os}_${arch}.${ext}"
line="$(grep -F "$asset" "$here/SHA256SUMS" || true)"
[[ -n "$line" ]] || { echo "No checksum for $asset in tools/secrets/SHA256SUMS." >&2; exit 1; }

echo "Installing gitleaks $GITLEAKS_VERSION..." >&2
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/$asset" "https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/$asset"
(cd "$tmp" && printf '%s\n' "$line" | sha256sum -c - >/dev/null) || { echo "Checksum mismatch for $asset." >&2; exit 1; }
if [[ "$ext" == zip ]]; then
	unzip -q -o "$tmp/$asset" "$bin" -d "$tmp/out"
else
	mkdir -p "$tmp/out"
	tar -xzf "$tmp/$asset" -C "$tmp/out" "$bin"
fi
has_pinned "$tmp/out/$bin" || { echo "Checksum mismatch for the binary in $asset." >&2; exit 1; }
chmod +x "$tmp/out/$bin"
mkdir -p "$(dirname "$installed")"
mv -f "$tmp/out/$bin" "$installed"
echo "$installed"
