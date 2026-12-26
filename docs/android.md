# Running the game on an Android phone

Milestone 2. The phone runs a **debug** build of the client and talks to the server on your PC over **plain HTTP on your
home wifi** (decision in `docs/architecture.md`, E2). Nothing is hosted. Run every command in Git Bash (Windows), from
the repository root.

> **What has and has not been run.** The export, the checks and the tests run on a PC. On 2026-11-25 (issue #125) a
> debug APK was installed on a Pixel 10 Pro and reached the server on the PC over **USB port forwarding** (`adb reverse`,
> server URL `http://localhost:3000`); push notifications worked there (`docs/push.md`). The phone reaching the PC
> **over wifi** with the firewall rule and router settings below, and a **signed release APK**, have not been verified on a
> real device or with a real key. Treat those steps as untested until you have done them once. (A debug install and
> *Check server* are also reported to have worked on that phone on 2026-11-21; the network path used is not recorded.)

## One-time setup on Windows

Versions matter: the 4.7.2 export templates ask for exactly these.

1. **Godot 4.7.2-stable editor** (the pin in `.godot-version`), and its **export templates** for the same version
   (Editor > Manage Export Templates > Download and Install). They land in `%APPDATA%\Godot\export_templates\4.7.2.stable`.
   Templates for another version do not work.
2. **JDK 17** (for example Eclipse Temurin 17).
3. **Android SDK** (Android Studio's SDK Manager, or the command-line tools), with these packages:
   - Android SDK Platform-Tools (this gives `adb.exe`)
   - Android SDK Build-Tools **36.1.0**
   - Android SDK Platform **android-36** (compileSdk 36)
   - NDK (Side by side) **29.0.14206865**
   - CMake **3.22.1**
   - The Android Gradle Plugin (8.6.1) and Gradle (8.11.1) are not installed by hand: the build template downloads
     them on the first build, so the first build needs internet and takes a few minutes.
4. **Godot editor settings** (Editor > Editor Settings > Export > Android): *Java SDK Path* (the JDK 17 folder),
   *Android SDK Path*, and a *Debug Keystore* (Godot's export docs show how to create one; keep it outside the
   repository). The scripts read the two paths from `%APPDATA%\Godot\editor_settings-4.7.tres`. You can override them
   with the environment variables `JAVA_HOME` and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`).
5. **adb**: it is in `<Android SDK>\platform-tools\adb.exe`, which is not on `PATH`. `tools/android/install.sh` finds it
   through `ANDROID_HOME` / `ANDROID_SDK_ROOT` or the editor's Android SDK path, so you do not have to add it.
6. **The phone**: Settings > About phone > tap *Build number* seven times; then Settings > System > Developer options >
   turn on *USB debugging*. Plug it in with a data cable, unlock it and accept "Allow USB debugging". Check from Git Bash:
   `"$ANDROID_HOME/platform-tools/adb.exe" devices` must list it as `device` (not `unauthorized` or empty).
7. `bash tools/godot/ensure.sh` (pinned engine for the scripts and tests).
8. **`google-services.json`** from your Firebase project, in the project root (git-ignored; each git worktree needs its
   own copy). The build stops without it (`docs/push.md`, "Designer steps").

## Let the phone reach the server on your PC

The server listens on `127.0.0.1` only, by default. For the phone it must listen on the network:

1. **Find your PC's LAN address** (`ipconfig`, the IPv4 address of your wifi or Ethernet adapter, for example
   `192.168.1.50`). It can change when the router hands out a new one, so **give the PC a DHCP reservation in your
   router** (a fixed address for its MAC address). Otherwise the build you installed stops working. A build with a new
   `--server-url` also means a new account, even for the same server (a new LAN address, `localhost` instead of
   `127.0.0.1`, a hostname instead of the IP): the app shows first run, and registering again replaces the old account
   on the phone (#61). Keep the address stable.
2. **Allow the port in the Windows firewall, Private network profile only** (PowerShell as administrator):

   ```powershell
   New-NetFirewallRule -DisplayName "Cooperative Vassals dev server" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private -RemoteAddress LocalSubnet
   ```

   `-RemoteAddress LocalSubnet` limits the rule to devices on your own subnet.

   Your home wifi must be marked *Private* (Settings > Network & internet > Wi-Fi > your network > Network profile).
   Remove the rule when you are done testing: `Remove-NetFirewallRule -DisplayName "Cooperative Vassals dev server"`.
3. **Start the server on the network with a private QA token.** The default QA token is public (it is in the
   repository), and the server refuses to start with it while it listens on the network:

   ```bash
   export QA_TOKEN="<a private token of 16+ characters, not stored in the repository>"
   LISTEN_HOST=0.0.0.0 bash tools/local/dev.sh up --players 1
   ```

   `QA_ENABLED=false` also works if you do not need the QA commands. Keep `QA_TOKEN` exported in any shell where you use
   `dev.sh qa`. Anyone on your network can reach the server's normal routes while it runs this way (accounts, games);
   only do it at home, and run `dev.sh down` afterwards. **Everything is sent in clear text over the wifi**: the
   account token the phone keeps (it is the account's permanent secret) and your QA token are readable by anyone who can
   see the wifi traffic. Use a network you trust.
4. **If the phone cannot reach the server**: first check the router for **client isolation** ("AP isolation") or a
   **guest network**; both stop devices on the wifi from talking to each other. Put the phone on the same, non-guest wifi
   as the PC. Then check the firewall rule and the address.

## Build, install, check

```bash
bash tools/android/build_debug.sh --server-url http://192.168.1.50:3000   # your PC's address; first run is slow
bash tools/android/install.sh                                              # installs over USB and starts the game
```

- A plain `http://` URL must name a host on your own network (192.168.x.x, 10.x.x.x, 172.16-31.x.x, 169.254.x.x,
  `.local`, localhost); the script refuses anything else, because a debug build sends the account token in clear text.
  `--allow-public-http` overrides it; do not use it. An `https://` URL is always accepted.
- The URL is baked into the APK at export time (the generated, git-ignored `build_config.generated.cfg`, which the
  script deletes again after the export). It is the **only** per-environment value: an `https://` URL works the same.
  If a build is killed hard the file stays behind, so the next build deletes it at its start, and `dev.sh up` and a
  desktop run (without `CV_SERVER_URL`) warn when they find it.
- `build_debug.sh` installs the Gradle build template into `android/build` (git-ignored), adds the push plugin's
  libraries and Google's `google-services` Gradle plugin (`docs/push.md`), builds with the editor's debug
  keystore, and checks the APK's manifest with `aapt2`.
- The app starts at "Choose your name" (a new account on your server). A debug build shows a **Check server** button in
  a strip along the top, above the screens: it calls `/health` on the baked-in URL and shows the build label, the server URL and the
  result, which closes with its ✕ or by itself after 10 seconds. From the PC, the same check works against any build or URL:

  ```bash
  .godot-engine/4.7.2-stable/Godot_v4.7.2-stable_win64_console.exe --headless --path . -- --check-server
  ```

  (set `CV_SERVER_URL` to check another address). It prints `build:`, `server:` and `result:` lines and exits with 0 only
  when the server is healthy.
- The phone sees the game it registers an account for, not the desktop sandbox game; getting the phone into a game is
  part of later milestone tasks.

## Cleartext (plain HTTP) is a debug-build feature

Android refuses plain HTTP unless the app's manifest allows it. The allowance lives in one place,
`tools/android/overlay/standardDebug/AndroidManifest.xml`, which only the debug variant merges. A release export gets
Android's default and refuses cleartext, so a release build needs an `https://` server (Milestone 9).

- `bash tools/android/check.sh` (also in CI) fails if cleartext shows up anywhere a release build would pick it up, if a
  keystore or password is committed, or if the debug allowance is missing. `bash tools/android/android_test.sh` is its
  self-test: it breaks things on purpose and expects the checks to fail. It also runs `prepare_template.sh` against a fake `android_source.zip` (a first run and a second run on an installed template)
  and checks the overlay lands only in `src/standardDebug`.
- `bash tools/android/check_merged_manifests.sh` (needs the SDK; not in CI) asks Gradle to merge the debug and release
  manifests and confirms debug allows cleartext and release does not.
- **The target SDK is pinned.** At API 27 or lower, Android's default for cleartext is "allowed", with no manifest line,
  so a release build must target API 28 or higher. Both presets in `export_presets.cfg` set
  `gradle_build/target_sdk="36"` (the 4.7.2 template's `targetSdk`, in `android/build/config.gradle` once the template is
  installed). `check_cleartext.sh` fails unless every Android preset has that key exactly once, quoted, as a whole
  number of 28 or more. An empty value does not count (it means "use the template default", and Gradle also falls back to
  that default for a value that is not a number), nor does a missing, unquoted or unreadable one: unknown fails closed.
  The message names the preset and the rule, never the value. The reader is a small awk script, so it fails closed on anything it does not recognise: a comment (or any line) that mentions `target_sdk` outside an Android preset's options section, a section header followed by text, and so on. Keep the `[preset.N]` and `[preset.N.options]` headers bare (reading the presets with Godot's own parser is tracked in #157). With aapt2, `check_cleartext.sh --apk FILE --expect none`
  also reads `targetSdkVersion` from the built manifest and fails below 28 or when it is missing.
  **Bump rule:** when a Godot upgrade changes the template's `targetSdk`, change `gradle_build/target_sdk` in both
  presets on purpose, in the same PR as the version bump; the check only enforces the floor of 28.
- Not covered: an `export_version_target_sdk` Gradle property passed outside the preset, and a library manifest that
  changes the target at build time (the APK check with aapt2 sees the final manifest; CI has no aapt2).
- Game code adds one rule: the client sends your account token over plain HTTP to a non-local host only in a debug build.

## Upgrading Godot or the push plugin

Before merging a Godot upgrade or a push plugin version bump, export the Android build and run the app-closed push
click-through: see [Upgrade Godot or the plugin](push.md#upgrade-godot-or-the-plugin) in `docs/push.md`.

## Release signing (later; Milestone 9 uses it)

`bash tools/android/build_release.sh --server-url https://<hosted server>` builds a signed release APK. The signing key
never enters the repository: set these environment variables (Windows user environment or the current shell), which
Godot reads itself: `GODOT_ANDROID_KEYSTORE_RELEASE_PATH` (the keystore file, kept outside the repository),
`GODOT_ANDROID_KEYSTORE_RELEASE_USER` (the key alias) and `GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD`. The preset's
`keystore/*` fields in `export_presets.cfg` must stay empty.

## Secrets check

`tools/android/check_secrets.sh` (run by `check.sh`, so by CI) fails if a secret is committed or about to be. It scans
the contents of every file git tracks or would add with [gitleaks](https://github.com/gitleaks/gitleaks), pinned by
version and SHA256 and installed into the git-ignored `.gitleaks/` folder (`tools/secrets/ensure.sh`, which checks the
binary's own SHA256 on every run), twice: with this
project's rules (`.gitleaks.toml`: signing passwords and users, `keystore/*` in the export presets, PEM private keys,
`INVITE_CODE_KEY` and `QA_TOKEN`, also set with `setx` or as a name/value pair, and database URLs with a password) and with
gitleaks' default rules. The script itself fails key and credential files by
name (keystores and key files, `export_credentials.cfg`, `keystore.properties`, `google-services*.json`,
service-account JSON as `*service-account*` or `*service_account*`, `.env`) and by JKS/JCEKS magic bytes, and requires `.gitignore` to list `*.keystore`, `*.jks`,
`*.p12`, `*.pfx`, `*.pem`, `*.key`, `*.p8` and `keystore`.

- gitleaks is never left to choose what it reads: it silently skips files by name and by first bytes and cuts large
  ones, so `tools/android/scan_copy.pl` gives it every file in neutrally named, padded, overlapping pieces (perl, which
  Git Bash and Ubuntu have). In those copies a byte that is not valid UTF-8 and a lone carriage return become `?`, and a
  file that cannot be read whole fails the check.
- A password or user may only be a pure reference (`$VAR`, `${VAR}`, `$env:VAR`, `$1` or a GitHub Actions
  `${{ secrets.NAME }}`). The failure message names the file, line, rule and variable, never the value.
- The only literal token allowed is the public local dev token `local-dev-qa-token`; tests build fake tokens at run time.
  `gitleaks:allow` comments and `.gitleaksignore` do not work here.
- A `postgres://` URL may hold a literal password only for `127.0.0.1` or `localhost` (the local and CI throwaway
  databases), and a `host=` or `hostaddr=` parameter must not redirect it elsewhere. For another host use a reference or a `<placeholder>`.
- Regression cases are data files in `tools/android/secrets_corpus/` (see the README there), run by `android_test.sh`.
- CI runs after the push, and this repository is public. To stop a leak before the commit, opt in to the pre-commit
  hook once per clone: `bash tools/secrets/install_hook.sh`.
- Not covered: git history, the contents of APKs and other compressed files (they are read as they are, never
  unpacked), a secret longer than 8,000 bytes beyond its start, secrets no rule recognises, anything outside the
  repository, and the contents of `addons/`, `server/package-lock.json`, `check_secrets.sh` and `android_test.sh`.
