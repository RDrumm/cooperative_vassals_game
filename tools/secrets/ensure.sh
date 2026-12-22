#!/usr/bin/env bash
# Installs the gitleaks release pinned here and in tools/secrets/SHA256SUMS into the git-ignored .gitleaks/ folder.
# Safe to run repeatedly: an installed binary is reused. A failed download or a checksum mismatch fails.
# To update: change GITLEAKS_VERSION and replace SHA256SUMS with the lines from the release's checksums file.
set -euo pipefail

GITLEAKS_VERSION=8.30.1
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$here/../../.gitleaks/$GITLEAKS_VERSION"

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

[[ -x "$dir/$bin" ]] && exit 0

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
chmod +x "$tmp/out/$bin"
mkdir -p "$dir"
mv -f "$tmp/out/$bin" "$dir/$bin"
