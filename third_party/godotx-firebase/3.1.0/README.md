# godot-x/firebase 3.1.0 (vendored, Android Core and Messaging only)

- Source: https://github.com/godot-x/firebase, tag `3.1.0`, commit `188d9ed07876acca4900c7d98a0013e5b2bcf321`, MIT (`LICENSE`).
- Release file: `godotx_firebase.zip`, 73,075,196 bytes, SHA-256
  `da7273def2ff744efacaab70e2ad863d65a4225ec401f5335de40a19df8170c1`,
  https://github.com/godot-x/firebase/releases/download/3.1.0/godotx_firebase.zip
- Copied unmodified: `LICENSE`, `android/firebase_core/`, `android/firebase_messaging/` (here, checksums in `SHA256SUMS`)
  and `addons/godotx_firebase/` (at the repository root, the only place Godot loads it).
- Left out: iOS files, the Analytics and Crashlytics libraries, the README, and the Crashlytics-only script
  `firebase_crashlytics_helper.gd` (nothing references it).
- Google's Firebase libraries are **not** vendored: Gradle downloads them from Maven at the versions the export script
  names (`firebase-common` 22.1.0, `firebase-messaging` 25.1.1), plus the `google-services` Gradle plugin 4.4.4.
- Do not edit these files. `SHA256SUMS` covers the licence, the libraries and the addon's script and `plugin.cfg`;
  `tools/android/prepare_template.sh` checks it and copies the libraries into the git-ignored `android/`. How the game uses the plugin: `docs/push.md`.
