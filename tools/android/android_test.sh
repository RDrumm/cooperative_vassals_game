#!/usr/bin/env bash
# Self-test of the Android checks. It copies the real files the checks read into a temporary git repository, expects the
# checks to pass on the untouched copy, then breaks one thing at a time and expects the matching check to FAIL. A check
# that cannot fail guards nothing, so this is what proves the cleartext and keystore checks work. Needs bash, git, perl
# and the pinned gitleaks, which the secrets check installs on first use (network, curl, and unzip or tar); the
# APK-manifest check runs against a stub aapt2, so no Android SDK is needed. Exits 1 on any mismatch.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
fail=0
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# fixture <dir>: a git repository holding the files the checks read, as they are in the real repository.
fixture() {
	mkdir -p "$1/tools/android"
	cp -r "$here/overlay" "$1/tools/android/overlay"
	cp "$repo/export_presets.cfg" "$repo/.gitignore" "$1/"
	cp "$here"/*.sh "$here"/*.pl "$1/tools/android/"
	git -C "$1" init -q
	git -C "$1" add -A
}

# expect <description> <expected exit 0|1> <command...>
expect() {
	local description="$1" want="$2" got
	shift 2
	"$@" >"$tmp/out" 2>&1
	got=$?
	if [[ "$got" -ne "$want" ]]; then
		echo "FAIL: $description (expected exit $want, got $got)"
		sed 's/^/    /' "$tmp/out"
		fail=1
	fi
}

cleartext() { bash "$here/check_cleartext.sh" --root "$1"; }
secrets() { bash "$here/check_secrets.sh" --root "$1"; }

# --- The real files pass both checks -------------------------------------------------------------------------------
expect "the repository passes the cleartext check" 0 bash "$here/check_cleartext.sh"
expect "the repository passes the secrets check" 0 bash "$here/check_secrets.sh"
good="$tmp/good"
fixture "$good"
expect "the untouched fixture passes the cleartext check" 0 cleartext "$good"
expect "the untouched fixture passes the secrets check" 0 secrets "$good"

# mutate <name> <check> <shell snippet run inside the copy>: expects the check to fail on the broken copy.
mutate() {
	local name="$1" check="$2" snippet="$3" dir="$tmp/m-${1// /_}"
	fixture "$dir"
	(cd "$dir" && eval "$snippet")
	git -C "$dir" add -A -f
	expect "mutation '$name' is caught" 1 "$check" "$dir"
}

# --- Cleartext: a release export must not allow it, a debug export must ----------------------------------------------
mutate "cleartext in a release overlay" cleartext 'mkdir -p tools/android/overlay/release && cp tools/android/overlay/standardDebug/AndroidManifest.xml tools/android/overlay/release/'
mutate "cleartext in a main overlay" cleartext 'mkdir -p tools/android/overlay/main && cp tools/android/overlay/standardDebug/AndroidManifest.xml tools/android/overlay/main/'
mutate "cleartext in the export presets" cleartext 'echo "manifest/usesCleartextTraffic=true" >> export_presets.cfg'
mutate "cleartext in the generated build template" cleartext 'mkdir -p android/build/src/main && echo "<application android:usesCleartextTraffic=\"true\"/>" > android/build/src/main/AndroidManifest.xml'
mutate "a network security config in the template" cleartext 'mkdir -p android/build/src/main && echo "<application android:networkSecurityConfig=\"@xml/n\"/>" > android/build/src/main/AndroidManifest.xml'
mutate "cleartext in the release source set" cleartext 'mkdir -p android/build/src/release && echo "<application android:usesCleartextTraffic=\"true\"/>" > android/build/src/release/AndroidManifest.xml'
mutate "debug overlay without cleartext" cleartext 'sed -i "s/usesCleartextTraffic=\"true\"/usesCleartextTraffic=\"false\"/" tools/android/overlay/standardDebug/AndroidManifest.xml'
mutate "debug overlay missing" cleartext 'rm tools/android/overlay/standardDebug/AndroidManifest.xml'
mutate "Gradle build switched off" cleartext 'sed -i "s/^gradle_build\/use_gradle_build=true/gradle_build\/use_gradle_build=false/" export_presets.cfg'
mutate "a custom release template" cleartext 'sed -i "s/^custom_template\/release=\"\"/custom_template\/release=\"C:\/x\/custom.apk\"/" export_presets.cfg'
mutate "a custom debug template" cleartext 'sed -i "s/^custom_template\/debug=\"\"/custom_template\/debug=\"C:\/x\/custom.apk\"/" export_presets.cfg'
mutate "an Android source template" cleartext 'sed -i "s/^gradle_build\/android_source_template=\"\"/gradle_build\/android_source_template=\"res:\/\/x\"/" export_presets.cfg'
mutate "the export presets missing" cleartext 'rm export_presets.cfg'
mutate "Gradle switched off in only ONE preset" cleartext 'sed -i "0,/^gradle_build\/use_gradle_build=true\$/s//gradle_build\/use_gradle_build=false/" export_presets.cfg'

# --- Target SDK (#121): at API 27 or lower Android's default is cleartext allowed, with no manifest line ----------------------
# sdk_case <name> <expected exit> <snippet run inside the copy>
sdk_case() {
	local name="$1" want="$2" snippet="$3" dir="$tmp/sdk-${1// /_}"
	fixture "$dir"
	(cd "$dir" && eval "$snippet")
	git -C "$dir" add -A -f
	expect "target SDK case '$name'" "$want" cleartext "$dir"
}
# Sets the target SDK line of every preset (both Android presets) to the given text; "-" removes the line.
set_sdk() { if [[ "$1" == "-" ]]; then echo "sed -i '/^gradle_build\/target_sdk=/d' export_presets.cfg"; else echo "sed -i 's|^gradle_build/target_sdk=.*\$|$1|' export_presets.cfg"; fi; }
sdk_case "pinned 36 (as committed)" 0 ':'
sdk_case "28" 0 "$(set_sdk 'gradle_build/target_sdk="28"')"
sdk_case "34" 0 "$(set_sdk 'gradle_build/target_sdk="34"')"
sdk_case "leading zero 036 is read as decimal" 0 "$(set_sdk 'gradle_build/target_sdk="036"')"
sdk_case "spaces around the equals sign" 0 "$(set_sdk 'gradle_build/target_sdk = "36"')"
sdk_case "27" 1 "$(set_sdk 'gradle_build/target_sdk="27"')"
sdk_case "octal-looking 027" 1 "$(set_sdk 'gradle_build/target_sdk="027"')"
sdk_case "1" 1 "$(set_sdk 'gradle_build/target_sdk="1"')"
sdk_case "0" 1 "$(set_sdk 'gradle_build/target_sdk="0"')"
sdk_case "27 with spaces around the equals sign" 1 "$(set_sdk 'gradle_build/target_sdk = "27"')"
sdk_case "empty (the template default is not accepted)" 1 "$(set_sdk 'gradle_build/target_sdk=""')"
sdk_case "missing" 1 "$(set_sdk -)"
sdk_case "non-numeric" 1 "$(set_sdk 'gradle_build/target_sdk="default"')"
sdk_case "a templated value" 1 "$(set_sdk 'gradle_build/target_sdk="${TARGET}"')"
sdk_case "a decimal number" 1 "$(set_sdk 'gradle_build/target_sdk="36.5"')"
sdk_case "a negative number" 1 "$(set_sdk 'gradle_build/target_sdk="-36"')"
sdk_case "spaces inside the quotes" 1 "$(set_sdk 'gradle_build/target_sdk=" 36"')"
sdk_case "unquoted" 1 "$(set_sdk 'gradle_build/target_sdk=36')"
sdk_case "a trailing comment" 1 "$(set_sdk 'gradle_build/target_sdk="36" ; x')"
sdk_case "a huge number" 1 "$(set_sdk 'gradle_build/target_sdk="99999999999"')"
sdk_case "only the first preset is low" 1 "sed -i '0,/^gradle_build\/target_sdk=\"36\"\$/s//gradle_build\/target_sdk=\"27\"/' export_presets.cfg"
sdk_case "only the second preset is low" 1 "sed -i '2,\$ { /^gradle_build\/target_sdk=\"36\"\$/ s//gradle_build\/target_sdk=\"27\"/ }; 0,/^gradle_build\/target_sdk=\"27\"\$/ s//gradle_build\/target_sdk=\"36\"/' export_presets.cfg"
sdk_case "only the second preset has no value" 1 "awk '/^gradle_build\/target_sdk=/ { n++; if (n == 2) next } { print }' export_presets.cfg > p && mv p export_presets.cfg"
sdk_case "the same key twice, one low" 1 "sed -i 's|^gradle_build/target_sdk=\"36\"\$|&\ngradle_build/target_sdk=\"27\"|' export_presets.cfg"
sdk_case "the same key twice, both fine" 1 "sed -i 's|^gradle_build/target_sdk=\"36\"\$|&\ngradle_build/target_sdk=\"36\"|' export_presets.cfg"
sdk_case "the value is in the preset section, not its options" 1 "$(set_sdk -); sed -i 's|^\[preset.0\]\$|&\ngradle_build/target_sdk=\"36\"|; s|^\[preset.1\]\$|&\ngradle_build/target_sdk=\"36\"|' export_presets.cfg"
sdk_case "the value is in the options of another preset" 1 "awk '/^gradle_build\/target_sdk=/ { n++; next } { print } /^gradle_build\/min_sdk=/ { }' export_presets.cfg > p && mv p export_presets.cfg && printf '[preset.9.options]\ngradle_build/target_sdk=\"36\"\n' >> export_presets.cfg"
sdk_case "a different key name (a typo)" 1 "$(set_sdk 'gradle_build/target_sdk_version="36"')"
sdk_case "the commented-out line does not count" 1 "$(set_sdk '; gradle_build/target_sdk="36"')"
sdk_case "no Android preset at all" 1 'printf "[preset.0]\n\nname=\"x\"\nplatform=\"Web\"\n" > export_presets.cfg'
# Godot's ConfigFile parser skips spaces and tabs before a header and a key, so an indented header or key is read by the
# game even though a pattern anchored at the line start misses it. Every case below was a way past the first version.
tab=$'\t'
sdk_case "an indented preset 1 options header with a low value" 1 "sed -i 's|^\[preset.1.options\]\$| [preset.1.options]|' export_presets.cfg && $(set_sdk 'gradle_build/target_sdk="1"')"
sdk_case "an indented preset 1 options header, low value in preset 1 only" 1 "sed -i 's|^\[preset.1.options\]\$| [preset.1.options]|' export_presets.cfg && sed -i '2,\$ { s|^gradle_build/target_sdk=\"36\"\$|gradle_build/target_sdk=\"1\"| }' export_presets.cfg"
sdk_case "a tab-indented preset 1 options header with a low value" 1 "sed -i \"s|^\[preset.1.options\]\\$|${tab}[preset.1.options]|\" export_presets.cfg && $(set_sdk 'gradle_build/target_sdk="1"')"
sdk_case "an indented preset 0 options header with a low value" 1 "sed -i 's|^\[preset.0.options\]\$|  [preset.0.options]|' export_presets.cfg && $(set_sdk 'gradle_build/target_sdk="27"')"
sdk_case "indented headers with good values" 0 "sed -i 's|^\[preset.\([01]\).options\]\$|  [preset.\1.options]|; s|^\[preset.\([01]\)\]\$|${tab}[preset.\1]|' export_presets.cfg"
sdk_case "a header with text after the bracket" 1 "sed -i 's|^\[preset.1.options\]\$|[preset.1.options] x|' export_presets.cfg"
sdk_case "a tab before the key (good value)" 0 "$(set_sdk "${tab}gradle_build/target_sdk=\"36\"")"
sdk_case "a tab before the key (low value)" 1 "$(set_sdk "${tab}gradle_build/target_sdk=\"27\"")"
sdk_case "an indented extra Android preset without a target SDK" 1 "printf '${tab}[preset.2]\nplatform=\"Android\"\n  [preset.2.options]\ngradle_build/use_gradle_build=true\n' >> export_presets.cfg"
sdk_case "an indented extra Android preset with a low target SDK" 1 "printf '${tab}[preset.2]\nplatform=\"Android\"\n  [preset.2.options]\ngradle_build/target_sdk=\"27\"\n' >> export_presets.cfg"
sdk_case "an indented extra Android preset with a good target SDK" 0 "printf '${tab}[preset.2]\nplatform=\"Android\"\n  [preset.2.options]\ngradle_build/target_sdk=\"36\"\n' >> export_presets.cfg"
sdk_case "an indented extra preset whose options do not say Android" 1 "printf '  [preset.2.options]\ngradle_build/target_sdk=\"1\"\n' >> export_presets.cfg"
sdk_case "a target SDK key under an unrelated section (good value)" 1 "printf '[other]\ngradle_build/target_sdk=\"36\"\n' >> export_presets.cfg"
sdk_case "a target SDK key under an unrelated section (low value)" 1 "printf '[other]\ngradle_build/target_sdk=\"1\"\n' >> export_presets.cfg"
sdk_case "an indented unrelated section with a target SDK key" 1 "printf '  [other]\ngradle_build/target_sdk=\"1\"\n' >> export_presets.cfg"
sdk_case "a target SDK key before any section" 1 "{ echo 'gradle_build/target_sdk=\"1\"'; cat export_presets.cfg; } > p && mv p export_presets.cfg"
sdk_case "a stray mention of target_sdk in a comment" 1 "printf '; target_sdk was 36\n' >> export_presets.cfg"
# A key, a platform line or a comment on the same line as a section header: Godot reads text after the bracket, the first
# version of the awk rule skipped such a line entirely. Anything but a clean header fails closed.
q="'"
sdk_case "a low key on the options header line" 1 "sed -i 's|^\[preset.1.options\]\$|[preset.1.options] gradle_build/target_sdk=\"1\"|' export_presets.cfg"
sdk_case "a low key on the options header line, real keys removed" 1 "sed -i 's|^\[preset.1.options\]\$|[preset.1.options] gradle_build/target_sdk=\"1\"|' export_presets.cfg && awk '/^gradle_build\/target_sdk=/ { n++; if (n == 2) next } { print }' export_presets.cfg > p && mv p export_presets.cfg"
sdk_case "a low key on a header line, single quotes" 1 "printf '%s\n' \"[preset.1.options] gradle_build/target_sdk=${q}1${q}\" >> export_presets.cfg"
sdk_case "a valid key on a header line" 1 "printf '%s\n' '[preset.1.options] gradle_build/target_sdk=\"36\"' >> export_presets.cfg"
sdk_case "a low key on an indented header line" 1 "printf '%s\n' '${tab}[preset.1.options]${tab}gradle_build/target_sdk=\"1\"' >> export_presets.cfg"
sdk_case "an Android preset hidden on its header line" 1 "printf '[preset.2] platform=\"Android\"\n[preset.2.options]\ngradle_build/use_gradle_build=true\n' >> export_presets.cfg"
sdk_case "an options header with a trailing semicolon comment" 1 "sed -i 's|^\[preset.1.options\]\$|[preset.1.options] ; note|' export_presets.cfg"
sdk_case "an options header with a trailing hash comment" 1 "sed -i 's|^\[preset.1.options\]\$|[preset.1.options] # note|' export_presets.cfg"
sdk_case "a preset header with a trailing comment" 1 "sed -i 's|^\[preset.1\]\$|[preset.1] ; note|' export_presets.cfg"
sdk_case "an extra Android preset with commented headers" 1 "printf '[preset.2] ; c\nplatform=\"Android\"\n[preset.2.options] ; c\ngradle_build/use_gradle_build=true\n' >> export_presets.cfg"
sdk_case "an unrelated header with a comment is fine" 0 "printf '[other] ; note\nname=\"x\"\n' >> export_presets.cfg"
sdk_case "an unrelated header carrying a key" 1 "printf '[other] gradle_build/min_sdk=\"24\"\n' >> export_presets.cfg"
# CRLF: the target-SDK rule reads past the carriage return. Whether the other rules fail a CRLF file depends on the
# platform's grep, so only the target-SDK rule's silence is asserted.
crlf_no_sdk_complaint() {
	local dir="$tmp/sdk-crlf" out
	fixture "$dir"
	# Start from LF (a Windows checkout may already be CRLF), then add exactly one CR per line.
	(cd "$dir" && sed -i 's/\r$//' export_presets.cfg && sed -i 's/$/\r/' export_presets.cfg) || return 98
	# The fixture must really be CRLF now, or this test proves nothing. tr counts bytes; some greps strip CR.
	[[ "$(tr -cd '\r' <"$dir/export_presets.cfg" | wc -c)" -gt 0 ]] || { echo "the fixture has no CR bytes"; return 99; }
	out="$(bash "$here/check_cleartext.sh" --root "$dir" 2>&1 || true)"
	[[ "$out" != *target_sdk* ]] || { echo "the target SDK rule complains about CRLF: $out"; return 1; }
}
expect "the target SDK rule alone accepts CRLF line endings" 0 crlf_no_sdk_complaint

# The failure message names the file and the rule, never the value found.
sdk_message_hides_value() {
	local dir="$tmp/sdk-msg" out
	fixture "$dir"
	(cd "$dir" && sed -i 's|^gradle_build/target_sdk=.*$|gradle_build/target_sdk="13"|' export_presets.cfg)
	if out="$(bash "$here/check_cleartext.sh" --root "$dir" 2>&1)"; then
		echo "a target SDK of 13 was not flagged"
		return 1
	fi
	[[ "$out" != *13* ]] || { echo "the message prints the value: $out"; return 1; }
	[[ "$out" == *export_presets.cfg* && "$out" == *28* ]] || { echo "the message lacks the file or the threshold: $out"; return 1; }
	(cd "$dir" && sed -i 's|^gradle_build/target_sdk=.*$|gradle_build/target_sdk="hunter2"|' export_presets.cfg)
	out="$(bash "$here/check_cleartext.sh" --root "$dir" 2>&1 || true)"
	[[ "$out" != *hunter2* ]] || { echo "the message prints a non-numeric value: $out"; return 1; }
}
expect "the target SDK failure message never prints the value" 0 sdk_message_hides_value

# --- Signing keys and passwords -----------------------------------------------------------------------------------------
mutate "a keystore file in the repository" secrets 'echo x > release.keystore'
mutate "a keystore in a subfolder" secrets 'mkdir -p keys && echo x > keys/upload.jks'
mutate "export_credentials.cfg" secrets 'echo x > export_credentials.cfg'
mutate "a keystore path in the presets" secrets 'sed -i "s/^keystore\/release=\"\"/keystore\/release=\"C:\/keys\/release.keystore\"/" export_presets.cfg'
mutate "a keystore password in the presets" secrets 'sed -i "s/^keystore\/release_password=\"\"/keystore\/release_password=\"hunter2hunter2\"/" export_presets.cfg'
mutate "a literal password in a script" secrets 'printf "%s%s\n" "export GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD" "=hunter2hunter2" > tools/android/leak.sh'
mutate "a literal storepass in a doc" secrets 'printf "%s %s\n" "keytool -storepass" "hunter2hunter2" > notes.md'
# The password, key-file-name and magic-byte rules are tested from data: tools/android/secrets_corpus/ (see its README).
# Old script = the hand-written check from before gitleaks (#147), frozen there. The old cases must pass against BOTH scripts, the new cases only
# against the new one and must be MISSED by the old one (that is the proof that each new case guards something).
corpus="$here/secrets_corpus"
for set in must_flag:flag must_pass:pass; do
	expect "the new script handles the corpus set ${set%%:*}" 0 bash "$here/corpus_check.sh" "$here/check_secrets.sh" "$corpus/${set%%:*}" "${set##*:}"
	expect "the OLD script handles the corpus set ${set%%:*} (nothing weakened)" 0 bash "$here/corpus_check.sh" "$corpus/old_check_secrets.sh" "$corpus/${set%%:*}" "${set##*:}"
done

expect "the new script flags every new_flag case" 0 bash "$here/corpus_check.sh" "$here/check_secrets.sh" "$corpus/new_flag" flag
expect "the old script misses every new_flag case" 0 bash "$here/corpus_check.sh" "$corpus/old_check_secrets.sh" "$corpus/new_flag" pass

# The failure message names the file and the variable, never the value (CI logs are widely readable).
message_hides_value() {
	local dir="$tmp/msg" out
	mkdir -p "$dir"
	cp "$repo/.gitignore" "$dir/"
	printf '%s=%s
' GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD hunter2hunter2 >"$dir/a.sh"
	printf '%s %s
' 'keytool -storepass' hunter2hunter2 >"$dir/b.md"
	if out="$(bash "$here/check_secrets.sh" --root "$dir" 2>&1)"; then
		echo "the leak was not flagged"
		return 1
	fi
	[[ "$out" != *hunter2hunter2* ]] || { echo "the failure message prints the secret value: $out"; return 1; }
	[[ "$out" == *a.sh*GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD* && "$out" == *b.md*-storepass* ]] || { echo "the message lacks the file or variable name: $out"; return 1; }
}
expect "the failure message never prints the secret value" 0 message_hides_value

# The corpus guard: a weaker script must not pass by deleting cases, and an old bash gets a clear message.
guard_copy="$tmp/guard"
mkdir -p "$guard_copy"
cp -r "$corpus"/. "$guard_copy/"
: >"$guard_copy/must_flag/lines.txt"
expect "a must_flag set with deleted cases fails the runner" 1 bash "$here/corpus_check.sh" "$here/check_secrets.sh" "$guard_copy/must_flag" flag
rm -rf "$guard_copy/must_flag"
expect "a missing must_flag set fails the runner" 1 bash "$here/corpus_check.sh" "$here/check_secrets.sh" "$guard_copy/must_flag" flag
old_bash() {
	local out
	out="$(CHECK_SECRETS_BASH_MAJOR=3 bash "$here/check_secrets.sh" 2>&1 || true)"
	[[ "$out" == *"needs bash 4 or newer"* ]]
}
expect "bash older than 4 gets a clear message" 0 old_bash
expect "bash older than 4 exits with 2" 2 env CHECK_SECRETS_BASH_MAJOR=3 bash "$here/check_secrets.sh"

# Things only a git repository shows: names git quotes (non-ASCII, newline), and upper-case key-file names.
mutate "a keystore with a non-ASCII name" secrets 'echo x > "Ã¼pload.jks"'
mutate "a keystore with a newline in its name" secrets 'echo x > "up
load.jks"'
mutate "an upper-case key file in git" secrets 'echo x > UPLOAD.JKS'
mutate "a JCEKS keystore under another name" secrets 'printf "\xce\xce\xce\xce\x00\x00" > store.bin'
mutate "a PEM private key block" secrets 'printf -- "-----BEGIN RSA PRIVATE KEY-----\nMIIfake\n" > notes.txt'
mutate "a literal password after a reference on one line" secrets 'printf "%s\n" "GODOT_ANDROID_KEYSTORE_RELEASE_USER=\$U GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=hunter2hunter2" > a.sh'
mutate ".gitignore without the pem, key and p8 patterns" secrets 'grep -vxF -e "*.pem" -e "*.key" -e "*.p8" .gitignore > .g && mv .g .gitignore'
mutate ".gitignore without the extensionless keystore" secrets 'grep -vx "keystore" .gitignore > .g && mv .g .gitignore'
mutate ".gitignore without the keystore patterns" secrets 'grep -v "keystore" .gitignore > .g && mv .g .gitignore'
mutate ".gitignore without the baked config" secrets 'grep -v "build_config" .gitignore > .g && mv .g .gitignore'

# What would let gitleaks itself be talked out of a finding: an ignore file and config files inside the scanned tree.
mutate "a gitleaks ignore file and config cannot hide a leak" secrets 'printf -- "-----BEGIN PRIVATE KEY-----\n" > k.txt && printf "k.txt:pem-private-key:1\n" > .gitleaksignore && printf "[allowlist]\npaths = [\".*\"]\n" > .gitleaks.toml'
mutate "a credentials file git already tracks although ignored" secrets 'echo "{}" > google-services.json'
# A scanner that cannot run must not report success.
broken_scanner() {
	local dir="$tmp/broken" status=0
	fixture "$dir"
	mkdir -p "$dir/tools/secrets" "$dir/.gitleaks/0"
	cp "$repo/tools/android/scan_copy.pl" "$dir/tools/android/"
	printf '#!/usr/bin/env bash\necho "%s"\n' "$dir/.gitleaks/0/gitleaks" >"$dir/tools/secrets/ensure.sh"
	printf '#!/usr/bin/env bash\nexit 1\n' >"$dir/.gitleaks/0/gitleaks"
	chmod +x "$dir/.gitleaks/0/gitleaks"
	bash "$dir/tools/android/check_secrets.sh" >/dev/null 2>&1 || status=$?
	[[ "$status" -eq 2 ]] || { echo "expected exit 2, got $status"; return 1; }
}
expect "a scanner that fails to run fails the check" 0 broken_scanner

# --- The opt-in pre-commit hook --------------------------------------------------------------------------------------------
hooked="$tmp/hooked"
fixture "$hooked"
mkdir -p "$hooked/tools/secrets"
cp "$repo"/tools/secrets/* "$hooked/tools/secrets/"
cp "$repo/.gitleaks.toml" "$hooked/"
cp -r "$repo/.gitleaks" "$hooked/"
git -C "$hooked" config user.email test@example.invalid
git -C "$hooked" config user.name test
git -C "$hooked" add -A
commit() { git -C "$hooked" commit -q -m x; }
expect "the hook installs" 0 bash -c 'cd "$1" && bash tools/secrets/install_hook.sh' _ "$hooked"
expect "installing the hook twice is fine" 0 bash -c 'cd "$1" && bash tools/secrets/install_hook.sh' _ "$hooked"
expect "the hook lets a clean commit through" 0 commit
printf '%s=%s\n' GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD hunter2hunter2 >"$hooked/leak.sh"
git -C "$hooked" add leak.sh
expect "the hook stops a staged leak" 1 commit
echo ok >"$hooked/leak.sh"
expect "the hook checks what is staged, not the working copy" 1 commit
git -C "$hooked" add leak.sh
expect "the hook lets the fixed file through" 0 commit
printf '#!/bin/sh\nexit 0\n' >"$hooked/.git/hooks/pre-commit"
expect "the hook installer keeps someone else's hook" 1 bash -c 'cd "$1" && bash tools/secrets/install_hook.sh' _ "$hooked"

# --- What a scanner may silently not read (PR 381 review) ----------------------------------------------------------------
# Passes when the given check flags every one of these generated files: large files without blank lines, with the
# password at and around the places a reader cuts a file (every 1,000 bytes, and byte by byte near 125,000).
large_files() {
	local script="$1" dir="$tmp/large-${2}" out missed=0 n=0 at
	mkdir -p "$dir"
	cp "$repo/.gitignore" "$dir/"
	for at in $(seq 58000 1000 62000) $(seq 99990 5 100010) $(seq 124940 6 125010) 180000 250000; do
		n=$((n + 1))
		{
			head -c "$at" /dev/zero | tr '\0' 'a' | fold -w 60
			printf '\nGODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=hunter2hunter2\n'
			head -c 40000 /dev/zero | tr '\0' 'b' | fold -w 60
		} >"$dir/big$n.sh"
		# The same without any line break before the password.
		{
			head -c "$at" /dev/zero | tr '\0' 'a'
			printf ' GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=hunter2hunter2 '
			head -c 40000 /dev/zero | tr '\0' 'b'
		} >"$dir/oneline$n.sh"
	done
	out="$(bash "$script" --root "$dir" 2>&1)"
	for f in "$dir"/*.sh; do
		grep -qF "${f##*/}" <<<"$out" || { echo "not flagged: ${f##*/}"; missed=1; }
	done
	return "$missed"
}
expect "the old script flags the password anywhere in a large file" 0 large_files "$corpus/old_check_secrets.sh" old
expect "the new script flags the password anywhere in a large file" 0 large_files "$here/check_secrets.sh" new
# The message names the line of the original file, though the scanned copy is padded and cut into pieces.
line_numbers() {
	local dir="$tmp/lines" out
	mkdir -p "$dir"
	cp "$repo/.gitignore" "$dir/"
	{
		seq 1 40000
		echo 'GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=hunter2hunter2'
	} >"$dir/numbers.sh"
	printf 'one\ntwo\nGODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD=hunter2hunter2\n' >"$dir/short.branch.sh"
	out="$(bash "$here/check_secrets.sh" --root "$dir" 2>&1)" && return 1
	[[ "$out" == *"numbers.sh line 40001:"* && "$out" == *"short.branch.sh line 3:"* ]] || { echo "$out"; return 1; }
}
expect "a finding names the original file and line" 0 line_numbers
# The copier fails the check when it cannot read a file whole, rather than scanning less than the file.
# copy_of <path...>: runs the copier on the paths, into a new folder.
copy_of() {
	local out
	out="$(mktemp -d "$tmp/copy.XXXXXX")" || return 9
	printf '%s\0' "$@" | perl "$here/scan_copy.pl" "$out" "$out.map"
}
mkdir -p "$tmp/a-folder"
copier_fails() { ! copy_of "$1" 2>/dev/null; }
expect "the copier fails on a folder given as a file" 0 copier_fails "$tmp/a-folder"
expect "the copier fails on a missing file" 0 copier_fails "$tmp/no-such-file"
# /proc/version says it is empty but holds text: the same mismatch as a short read.
expect "the copier fails when it reads another size than the file has" 0 copier_fails /proc/version
# Names that end in a dot: no piece may, and the leak in each is found.
dot_names() {
	local dir="$tmp/dots" out f
	mkdir -p "$dir/copy"
	cp "$repo/.gitignore" "$dir/"
	for f in 'dot.' 'x..'; do
		printf '%s=%s\n' GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD hunter2hunter2 >"$dir/$f"
	done
	(cd "$dir" && printf '%s\0' 'dot.' 'x..' | perl "$here/scan_copy.pl" copy map) || return 1
	[[ -z "$(find "$dir/copy" -name '*.')" ]] || { echo "a piece name ends in a dot"; return 1; }
	rm -rf "$dir/copy" "$dir/map"
	out="$(bash "$here/check_secrets.sh" --root "$dir" 2>&1)"
	[[ "$(grep -c '^FAIL: .*keystore-assignment' <<<"$out")" -eq 2 ]] || { echo "$out"; return 1; }
}
expect "files with names ending in a dot are scanned" 0 dot_names
# Old's grep on Git Bash joined what follows a lone CR in a CRLF file to the text before it.
mutate "a literal after a lone carriage return" secrets 'printf "%s=\$PW\rhunter2hunter2\r\necho\r\n" GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD > cr.sh'

# A file that looks like the scanner's ignore file must not push another file out of the scan.
mutate "a password behind a gitleaks ignore file" secrets 'echo x > .gitleaksignore && printf "%s=%s\n" GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD hunter2hunter2 > gitleaksignore.scanned'
# A stand-in binary is never trusted: the pinned one is put back (or the check fails), so the leak is still found.
stub_binary() {
	local dir="$tmp/stub" bin status=0
	fixture "$dir"
	mkdir -p "$dir/tools/secrets"
	cp "$repo"/tools/secrets/* "$dir/tools/secrets/"
	cp "$repo/.gitleaks.toml" "$dir/"
	cp -r "$repo/.gitleaks" "$dir/"
	mkdir -p "$dir/.gitleaks/0.0.1" && printf 'x\n' >"$dir/.gitleaks/0.0.1/gitleaks"
	bin="$(bash "$dir/tools/secrets/ensure.sh")" || return 1
	printf '#!/usr/bin/env bash\nexit 0\n' >"$bin"
	printf '%s=%s\n' GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD hunter2hunter2 >"$dir/leak.sh"
	bash "$dir/tools/android/check_secrets.sh" >/dev/null 2>&1 || status=$?
	[[ "$status" -eq 1 ]] || { echo "expected exit 1, got $status"; return 1; }
}
expect "a replaced scanner binary and an old version folder are dealt with" 0 stub_binary

# An env reference and an ignored key file are fine (more good cases are in the corpus).
ok="$tmp/ok"
fixture "$ok"
(cd "$ok" && printf 'export GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD="$PW"\n' > env.sh && echo x > ignored.keystore && echo x > ignored.pem && git add -A)
expect "an env reference and ignored key files are allowed" 0 secrets "$ok"

# --- Where prepare_template.sh puts the overlay -------------------------------------------------------------------------
# CI has no Android SDK or export templates, so this runs the real script against a fake android_source.zip (a main
# manifest and nothing else) and checks where the cleartext overlay lands: only src/standardDebug, never src/main or a
# release source set. Then check_cleartext.sh scans the generated template, as build_debug.sh does.
py=""
for candidate in python3 python; do
	# The Windows Store stub for python3 exists on PATH but fails to run, so try it.
	if command -v "$candidate" >/dev/null && "$candidate" -c '' >/dev/null 2>&1; then
		py="$candidate"
		break
	fi
done
prepare_fixture() {
	fixture "$1"
	mkdir -p "$1/tools/godot" "$1/zipsrc/src/main"
	printf "plugins {\n    id 'com.android.application'\n}\n" >"$1/zipsrc/build.gradle"
	mkdir -p "$1/third_party"
	cp -r "$repo/third_party/godotx-firebase" "$1/third_party/"
	mkdir -p "$1/addons"
	cp -r "$repo/addons/godotx_firebase" "$1/addons/"
	cp "$repo/.godot-version" "$1/"
	cp "$repo/tools/godot/common.sh" "$1/tools/godot/"
	echo '<manifest><application/></manifest>' >"$1/zipsrc/src/main/AndroidManifest.xml"
	mkdir -p "$1/data"
	# Same folder name the script looks for: export_templates_dir in common.sh, with this fixture's data folder.
	local templates
	templates="$(APPDATA="$1/data" XDG_DATA_HOME="$1/data" bash -c 'source "$1/tools/android/common.sh"; export_templates_dir' _ "$1")"
	mkdir -p "$templates"
	(cd "$1/zipsrc" && "$py" -c 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w"); z.write("src/main/AndroidManifest.xml"); z.write("build.gradle"); z.close()' "$templates/android_source.zip")
}
prepare() { (cd "$1" && APPDATA="$1/data" XDG_DATA_HOME="$1/data" bash tools/android/prepare_template.sh); }
# Passes only when the overlay is in src/standardDebug and in no other source set.
overlay_placement() {
	local build="$1/android/build/src" other
	grep -q 'usesCleartextTraffic="true"' "$build/standardDebug/AndroidManifest.xml" || {
		echo "the overlay is not in src/standardDebug"
		return 1
	}
	for other in main release debug standardRelease monoDebug monoRelease; do
		if grep -rqs 'usesCleartextTraffic' "$build/$other"; then
			echo "cleartext found in src/$other"
			return 1
		fi
	done
}
placed() {
	prepare "$1" || return 1
	overlay_placement "$1" || return 1
	cleartext "$1"
}
# A second run finds the template installed (build.gradle and .build_version present) and skips the reinstall. It must
# still put the overlay back, and must clear an overlay left in another variant.
placed_twice() {
	placed "$1" || return 1
	rm -rf "$1/android/build/src/standardDebug"
	mkdir -p "$1/android/build/src/standardRelease"
	cp "$1/tools/android/overlay/standardDebug/AndroidManifest.xml" "$1/android/build/src/standardRelease/AndroidManifest.xml"
	echo keep >"$1/android/build/kept.txt"
	prepare "$1" || return 1
	[[ -f "$1/android/build/kept.txt" ]] || {
		echo "the second run reinstalled the template instead of skipping it"
		return 1
	}
	overlay_placement "$1" || return 1
	cleartext "$1"
}
if [[ -z "$py" ]]; then
	echo "FAIL: python3 is needed to build the fake template zip for the overlay placement test"
	fail=1
else
	place_ok="$tmp/place-ok"
	prepare_fixture "$place_ok"
	expect "prepare_template.sh puts the overlay in src/standardDebug only" 0 placed "$place_ok"
	place_twice="$tmp/place-twice"
	prepare_fixture "$place_twice"
	expect "a second run on an installed template still places the overlay in src/standardDebug only" 0 placed_twice "$place_twice"
	place_skip="$tmp/place-skip"
	prepare_fixture "$place_skip"
	# Breaks only the second run: it stops before placing the overlay when a marker from the first run exists.
	sed -i 's|^rm -rf "$target/build/src/standardDebug"$|[[ -f "$target/.placed" ]] \&\& exit 0; : >"$target/.placed"; rm -rf "$target/build/src/standardDebug"|' "$place_skip/tools/android/prepare_template.sh"
	grep -q '\.placed' "$place_skip/tools/android/prepare_template.sh" || { echo "FAIL: the second-run mutation did not apply"; fail=1; }
	expect "a second run that does not place the overlay is caught" 1 placed_twice "$place_skip"
	place_main="$tmp/place-main"
	prepare_fixture "$place_main"
	sed -i 's|src/standardDebug|src/main|g' "$place_main/tools/android/prepare_template.sh"
	expect "an overlay target of src/main is caught" 1 placed "$place_main"
	place_release="$tmp/place-release"
	prepare_fixture "$place_release"
	sed -i 's|src/standardDebug|src/standardRelease|g' "$place_release/tools/android/prepare_template.sh"
	expect "an overlay target of src/standardRelease is caught" 1 placed "$place_release"
	place_none="$tmp/place-none"
	prepare_fixture "$place_none"
	sed -i '/overlay\/standardDebug/d' "$place_none/tools/android/prepare_template.sh"
	expect "a prepare_template.sh that drops the overlay is caught" 1 placed "$place_none"

	# What push needs (docs/push.md): the google-services Gradle plugin exactly once, both vendored modules in android/,
	# no google-services.json left from an earlier build, and a refusal when the vendored files or the template are wrong.
	pushed() {
		prepare "$1" || return 1
		echo stale >"$1/android/build/google-services.json"
		prepare "$1" || return 1
		[[ "$(grep -c "id 'com.google.gms.google-services' version" "$1/android/build/build.gradle")" == 1 ]] || {
			echo "the google-services plugin line is not there exactly once"
			return 1
		}
		[[ ! -e "$1/android/build/google-services.json" ]] || {
			echo "a stale google-services.json was kept"
			return 1
		}
		local module variant
		for module in firebase_core firebase_messaging; do
			for variant in debug release; do
				[[ -s "$1/android/$module/$module.$variant.aar" ]] || {
					echo "missing $module.$variant.aar"
					return 1
				}
			done
		done
		[[ ! -e "$1/android/firebase_analytics" && ! -e "$1/android/firebase_crashlytics" ]]
	}
	push_ok="$tmp/push-ok"
	prepare_fixture "$push_ok"
	expect "prepare_template.sh adds the push plugin and libraries, also on a second run" 0 pushed "$push_ok"
	push_changed="$tmp/push-changed"
	prepare_fixture "$push_changed"
	echo changed >>"$push_changed/third_party/godotx-firebase/3.1.0/android/firebase_messaging/firebase_messaging.debug.aar"
	expect "a vendored library that does not match its checksum is refused" 1 prepare "$push_changed"
	for script in export_plugin.gd plugin.cfg; do
		push_script="$tmp/push-$script"
		prepare_fixture "$push_script"
		echo "# changed" >>"$push_script/addons/godotx_firebase/$script"
		expect "a changed vendored $script is refused" 1 prepare "$push_script"
	done
	push_noplugins="$tmp/push-noplugins"
	prepare_fixture "$push_noplugins"
	# The template zip is already built, so break the installed copy after a first run.
	prepare "$push_noplugins" >/dev/null 2>&1
	echo 'apply plugin: "x"' >"$push_noplugins/android/build/build.gradle"
	expect "a build.gradle with no plugins block is refused" 1 prepare "$push_noplugins"
fi

# --- The Firebase config an Android build needs ---------------------------------------------------------------------------
firebase_config() {
	bash -c 'source "$1/tools/android/common.sh"; FIREBASE_CONFIG="$2"; require_firebase_config' _ "$repo" "$1"
}
echo '{}' >"$tmp/google-services.json"
expect "a present google-services.json passes" 0 firebase_config "$tmp/google-services.json"
expect "a missing google-services.json stops the build" 1 firebase_config "$tmp/absent.json"
for script in build_debug.sh build_release.sh; do
	expect "$script requires the Firebase config" 0 grep -q '^require_firebase_config || exit 1$' "$here/$script"
done

# --- A built APK's manifest ---------------------------------------------------------------------------------------------
# The stub stands in for `aapt2 dump xmltree` and prints the manifest text from the file named in STUB_MANIFEST.
stub="$tmp/aapt2"
printf '#!/usr/bin/env bash\ncat "$STUB_MANIFEST"\n' >"$stub"
chmod +x "$stub"
echo fake >"$tmp/app.apk"
allow='    A: http://schemas.android.com/apk/res/android:usesCleartextTraffic(0x010104ec)=true'
refuse='    A: http://schemas.android.com/apk/res/android:usesCleartextTraffic(0x010104ec)=false'
none='    A: http://schemas.android.com/apk/res/android:label(0x01010001)="x"'
sdk='    A: http://schemas.android.com/apk/res/android:targetSdkVersion(0x01010270)='
netcfg='    A: http://schemas.android.com/apk/res/android:networkSecurityConfig(0x01010527)=@0x7f010000'
apk_check() { CV_AAPT2="$stub" STUB_MANIFEST="$tmp/manifest.txt" bash "$here/check_cleartext.sh" --apk "$tmp/app.apk" --expect "$1"; }
# apk_case <description> <expect cleartext|none> <expected exit>; the manifest is in $tmp/manifest.txt.
apk_case() {
	expect "$1" "$3" apk_check "$2"
}
# The manifests below carry targetSdkVersion 36, as a real release build does.
printf '%s
%s36
' "$allow" "$sdk" >"$tmp/manifest.txt"
apk_case "a debug APK that allows cleartext passes" cleartext 0
apk_case "a RELEASE APK that allows cleartext is caught" none 1
printf '%s
%s36
' "$refuse" "$sdk" >"$tmp/manifest.txt"
apk_case "a debug APK that refuses cleartext is caught" cleartext 1
apk_case "a release APK that refuses cleartext passes" none 0
printf '%s
%s36
' "$none" "$sdk" >"$tmp/manifest.txt"
apk_case "a release APK that says nothing passes" none 0
apk_case "a debug APK that says nothing is caught" cleartext 1
printf '%s
%s36
' "$netcfg" "$sdk" >"$tmp/manifest.txt"
apk_case "a release APK with a network security config is caught" none 1
# The manifest's targetSdkVersion (#121). At 27 or lower Android's default is cleartext allowed, with no manifest line.
# Unknown (missing, unreadable) fails closed.
manifest_sdk() { printf '%s
%s
' "$none" "$1" >"$tmp/manifest.txt"; }
manifest_sdk "${sdk}28"
apk_case "a release APK targeting 28 passes" none 0
manifest_sdk "${sdk}36"
apk_case "a release APK targeting 36 passes" none 0
manifest_sdk "${sdk}(type 0x10)0x1c"
apk_case "a release APK targeting 28, written in hex, passes" none 0
manifest_sdk "${sdk}27"
apk_case "a release APK targeting 27 is caught" none 1
manifest_sdk "${sdk}(type 0x10)0x1b"
apk_case "a release APK targeting 27, written in hex, is caught" none 1
manifest_sdk "${sdk}0"
apk_case "a release APK targeting 0 is caught" none 1
manifest_sdk "${sdk}banana"
apk_case "a release APK with an unreadable targetSdkVersion is caught" none 1
manifest_sdk "${sdk}"
apk_case "a release APK with an empty targetSdkVersion is caught" none 1
printf '%s
' "$none" >"$tmp/manifest.txt"
apk_case "a release APK with no targetSdkVersion is caught" none 1
printf '%s
%s36
%s27
' "$none" "$sdk" "$sdk" >"$tmp/manifest.txt"
apk_case "a release APK with a second, low targetSdkVersion is caught" none 1
printf '%s
%s27
' "$allow" "$sdk" >"$tmp/manifest.txt"
apk_case "a debug APK is not judged by its target SDK" cleartext 0
printf '%s
%s13
' "$none" "$sdk" >"$tmp/manifest.txt"
apk_hides_value() { apk_check none 2>&1 | grep -qE '13|banana' && return 1; return 0; }
expect "the APK failure message does not print the target SDK value" 0 apk_hides_value

# --- A debug build must not send the token in clear to a public host -----------------------------------------------------
private_host() { bash -c 'source "$1"; is_private_http_host "$2"' _ "$here/common.sh" "$1"; }
for url in http://192.168.1.50:3000 http://10.0.0.5:3000 http://172.16.0.1 http://172.31.255.1:80 http://169.254.1.1:3000 	http://pc.local:3000 http://localhost:3000 http://127.0.0.1:3000 "http://[::1]:3000" https://game.example.com https://8.8.8.8; do
	expect "private or https URL accepted: $url" 0 private_host "$url"
done
for url in http://example.com:3000 http://8.8.8.8:3000 http://172.32.0.1:3000 http://172.15.0.1:3000 http://192.169.1.1 http://192x168x1x1 http://11.0.0.1 	http://192.168.1.50.evil.example http://my.local.evil.example "http://[2001:db8::1]:3000"; do
	expect "public http URL refused: $url" 1 private_host "$url"
done
build_debug() { bash "$here/build_debug.sh" "$@"; }
expect "build_debug.sh refuses a public http URL" 2 build_debug --server-url http://example.com:3000
expect "build_debug.sh refuses a public IP over http" 2 build_debug --server-url http://8.8.8.8:3000

# --- A hard-killed build leaves files behind (#122) ----------------------------------------------------------------------
# A kill skips the EXIT trap, so the next build deletes the leftovers at its start, and anything else warns about them.
stale="$tmp/stale"
mkdir -p "$stale/tools/android" "$stale/tools/godot"
cp "$here/common.sh" "$stale/tools/android/"
cp "$repo/tools/godot/common.sh" "$stale/tools/godot/"
cp "$repo/.godot-version" "$stale/"
mkdir -p "$stale/build/android/tmp"
printf '[build]\nserver_url="http://192.168.1.50:3000"\n' >"$stale/build_config.generated.cfg"
echo "full godot output" >"$stale/build/android/tmp/godot_export.AbC123"
expect "a baked config outside a build triggers a warning" 0 bash -c '
	source "$1"; warn_stale_baked_config 2>&1 | grep -q "no build is running"' _ "$stale/tools/android/common.sh"
expect "a stale baked config and export log are removed at the start of the next build" 0 bash -c '
	source "$1"; clean_stale_build_files 2>/dev/null
	[[ ! -e "$BAKED_CONFIG" && -z "$(ls "$EXPORT_LOG_DIR")" ]]' _ "$stale/tools/android/common.sh"
expect "no warning once the baked config is gone" 0 bash -c '
	source "$1"; [[ -z "$(warn_stale_baked_config 2>&1)" ]]' _ "$stale/tools/android/common.sh"
for script in build_debug.sh build_release.sh; do
	# The cleanup must run before the trap and before the baked config is written, or it would delete the new file.
	call="$(grep -n '^clean_stale_build_files$' "$here/$script" | head -n1 | cut -d: -f1)"
	trap_line="$(grep -n '^trap ' "$here/$script" | head -n1 | cut -d: -f1)"
	write="$(grep -n '^write_baked_config' "$here/$script" | head -n1 | cut -d: -f1)"
	if [[ -z "$call" || -z "$trap_line" || -z "$write" ]] || ((call > trap_line || call > write)); then
		echo "FAIL: $script does not call clean_stale_build_files before the trap and write_baked_config"
		fail=1
	fi
done
grep -q 'mktemp "\$EXPORT_LOG_DIR/' "$here/common.sh" || {
	echo "FAIL: godot_export's log is not in EXPORT_LOG_DIR, so a later build cannot clean it"
	fail=1
}

# --- The release APK check must not be skipped when aapt2 is missing ---------------------------------------------------
# Settings that point nowhere: no SDK from the environment and no Godot editor settings file, so aapt2 cannot be found.
nowhere="$tmp/nowhere"
mkdir -p "$nowhere"
verify() {
	env -u CV_AAPT2 -u ANDROID_HOME -u ANDROID_SDK_ROOT APPDATA="$nowhere" HOME="$nowhere" XDG_CONFIG_HOME="$nowhere" 		bash -c 'source "$1"; verify_apk_manifest "$2" none' _ "$here/common.sh" "$tmp/app.apk"
}
verify_with_stub() { CV_AAPT2="$stub" STUB_MANIFEST="$tmp/manifest.txt" bash -c 'source "$1"; verify_apk_manifest "$2" none' _ "$here/common.sh" "$tmp/app.apk"; }
expect "a missing aapt2 does not pass the release APK check (status 3)" 3 verify
printf '%s
%s36
' "$allow" "$sdk" >"$tmp/manifest.txt"
expect "verify_apk_manifest fails a release APK that allows cleartext" 1 verify_with_stub
printf '%s
%s36
' "$none" "$sdk" >"$tmp/manifest.txt"
expect "verify_apk_manifest passes a clean release APK" 0 verify_with_stub
# build_release.sh must use that function and fail on its result, not skip when aapt2 is absent.
grep -q 'verify_apk_manifest "$RELEASE_APK" none' "$here/build_release.sh" || {
	echo "FAIL: build_release.sh does not call verify_apk_manifest on the release APK"
	fail=1
}
if grep -q 'if find_build_tool aapt2' "$here/build_release.sh"; then
	echo "FAIL: build_release.sh skips the APK check when aapt2 is missing"
	fail=1
fi

if ((fail == 0)); then
	echo "android: all checks passed."
fi
exit "$fail"
