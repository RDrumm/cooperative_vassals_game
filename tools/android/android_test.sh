#!/usr/bin/env bash
# Self-test of the Android checks. It copies the real files the checks read into a temporary git repository, expects the
# checks to pass on the untouched copy, then breaks one thing at a time and expects the matching check to FAIL. A check
# that cannot fail guards nothing, so this is what proves the cleartext and keystore checks work. Needs bash and git only
# (the APK-manifest check runs against a stub aapt2, so no Android SDK is needed). Exits 1 on any mismatch.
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
	cp "$here"/*.sh "$1/tools/android/"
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

# --- Signing keys and passwords -----------------------------------------------------------------------------------------
mutate "a keystore file in the repository" secrets 'echo x > release.keystore'
mutate "a keystore in a subfolder" secrets 'mkdir -p keys && echo x > keys/upload.jks'
mutate "export_credentials.cfg" secrets 'echo x > export_credentials.cfg'
mutate "a keystore path in the presets" secrets 'sed -i "s/^keystore\/release=\"\"/keystore\/release=\"C:\/keys\/release.keystore\"/" export_presets.cfg'
mutate "a keystore password in the presets" secrets 'sed -i "s/^keystore\/release_password=\"\"/keystore\/release_password=\"hunter2hunter2\"/" export_presets.cfg'
mutate "a literal password in a script" secrets 'printf "%s%s\n" "export GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD" "=hunter2hunter2" > tools/android/leak.sh'
mutate "a literal storepass in a doc" secrets 'printf "%s %s\n" "keytool -storepass" "hunter2hunter2" > notes.md'
mutate ".gitignore without the keystore patterns" secrets 'grep -v "keystore" .gitignore > .g && mv .g .gitignore'
mutate ".gitignore without the baked config" secrets 'grep -v "build_config" .gitignore > .g && mv .g .gitignore'

# A password read from the environment, and an ignored keystore, are fine.
ok="$tmp/ok"
fixture "$ok"
(cd "$ok" && printf 'export GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD="$PW"\n' > env.sh && echo x > ignored.keystore && git add -A)
expect "an env reference and an ignored keystore are allowed" 0 secrets "$ok"

# --- A built APK's manifest ---------------------------------------------------------------------------------------------
# The stub stands in for `aapt2 dump xmltree` and prints the manifest text from the file named in STUB_MANIFEST.
stub="$tmp/aapt2"
printf '#!/usr/bin/env bash\ncat "$STUB_MANIFEST"\n' >"$stub"
chmod +x "$stub"
echo fake >"$tmp/app.apk"
allow='    A: http://schemas.android.com/apk/res/android:usesCleartextTraffic(0x010104ec)=true'
refuse='    A: http://schemas.android.com/apk/res/android:usesCleartextTraffic(0x010104ec)=false'
none='    A: http://schemas.android.com/apk/res/android:label(0x01010001)="x"'
netcfg='    A: http://schemas.android.com/apk/res/android:networkSecurityConfig(0x01010527)=@0x7f010000'
apk_check() { CV_AAPT2="$stub" STUB_MANIFEST="$tmp/manifest.txt" bash "$here/check_cleartext.sh" --apk "$tmp/app.apk" --expect "$1"; }
echo "$allow" >"$tmp/manifest.txt"
expect "a debug APK that allows cleartext passes" 0 apk_check cleartext
expect "a RELEASE APK that allows cleartext is caught" 1 apk_check none
echo "$refuse" >"$tmp/manifest.txt"
expect "a debug APK that refuses cleartext is caught" 1 apk_check cleartext
expect "a release APK that refuses cleartext passes" 0 apk_check none
echo "$none" >"$tmp/manifest.txt"
expect "a release APK that says nothing passes" 0 apk_check none
expect "a debug APK that says nothing is caught" 1 apk_check cleartext
echo "$netcfg" >"$tmp/manifest.txt"
expect "a release APK with a network security config is caught" 1 apk_check none

if ((fail == 0)); then
	echo "android: all checks passed."
fi
exit "$fail"
