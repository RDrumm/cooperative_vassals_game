# Push notifications (Milestone 2, issues #57 and #125)

When a message **reaches its recipient** (the bearer arrives at the recipient's hold), the recipient seat's account gets one
push on each of its registered Android devices, even with the app closed. The sender gets nothing, and nothing is sent
when the message is sent. The text is fixed: title "Cooperative Vassals", body "A message has arrived". Tap data carries
only `type: message_received` and the `game_id`, so the app can open that game's inbox. Other push types are not built.

> **Verified status.** Everything marked *server* is covered by tests that need no phone and no network. The on-device
> spike and the designer's click-through ran on 2026-11-25 (see "On-device spike results"). What has only been tested
> with doubles is listed there.

## How it works

- **Device tokens** (`device_tokens` table, migration 0007, *server*): `POST /devices` `{token, platform: "android"}`
  registers the caller's token; `DELETE /devices` `{token}` removes the caller's own. A token is unique: registering one
  another account holds moves it (only the device itself knows its token). At most 10 per account; the oldest is dropped.
  Tokens are never returned and never logged. Both routes use the ordinary per-account write rate limit.
- **Sign-out and identity clear** (#128, *client*; **designer's choice 2026-11-12**). The client keeps the last device token in
  memory only. `Session.sign_out()` sends `DELETE /devices` `{token}` with the still-valid credentials **before** forgetting
  the identity; it is best effort (one try, no retry, no pending delete) and never blocks: the identity is forgotten
  whatever the answer. Every identity clear (a sign-out, or a 401 after which the old credentials can no longer reach the
  server) also deletes the token on the device (`PushService.delete_token()` asks Firebase; best effort,
  not awaited). The only sign-out control is a "Sign out (debug)" button on the game picker in **debug builds**; release
  builds have none, because a sign-out cannot be undone before account recovery (Milestone 10). A token left on the server
  (offline sign-out, or a 401) stays with the old account until another account registers it (the takeover rule) or #58
  prunes it when FCM reports it unregistered.
- **Rule for re-issued secrets** (#128, *not built yet*). Whatever invalidates an account's device secret on the server
  (the admin re-issue command in the roadmap, a future account deletion) must delete that account's `device_tokens` rows
  in the same transaction: the old device can no longer authenticate a `DELETE /devices`, so the server must do it.
- **Push on delivery** (*server*). The delivery step writes one `push_outbox` row (primary key = message id, so at most
  one per delivery) **inside the settle's transaction**. After the transaction commits, the settle calls the dispatcher,
  which returns at once; the dispatcher claims outbox rows **one at a time** (deleting the row it claims), finds the recipient seat's account's tokens
  and sends. No network call happens while the per-game advisory lock is held, and a slow or failing push service cannot
  delay, fail or roll back a settle. Delivery is best effort: a failed send is logged (without the token) and **not
  retried**. **Designer's design choice (2026-11-09): at-most-once.** A row is deleted when it is claimed, so a crash or database error
  between the claim and the send loses that one push; the message itself is still in the inbox. At-least-once (delete after
  a successful send) would risk duplicate pushes and was not chosen. The rows behind a lost one stay queued; `stop()` waits
  only for the row being sent (one 5 s send timeout at most).
- **Retry after a database error** (#137, *server*; **designer's choice 2026-11-11**). When a pass fails on the database
  (the claim or the token lookup), the dispatcher retries on a timer: 1 s, doubling per failure, capped at 60 s, and
  retrying at the cap until a pass finishes with no database error, which resets the delay to 1 s. A settle's notify while
  a retry waits cancels the timer and drains at once; the delay keeps growing until a pass succeeds. Each failure logs one
  `warn` ("push dispatch failed") with the error message and the attempt number, plus the next delay (`retryInMs`) only when
  a retry is actually waited (not when a notify re-runs the drain at once or the dispatcher is stopping); never a token or
  row contents. `stop()` cancels a waiting retry; `idle()` does not wait for one; the timer is unref'd. The delays
  (`retryFirstMs`, `retryCapMs`) must be whole milliseconds from 1 to 2147483647 with first <= cap, or the constructor
  throws. The retry only re-runs
  the drain, so at-most-once and delete-on-claim are unchanged: a row lost to the error is not resent. A failed send to
  the push service is still not retried.
- **Sender interface** (`server/src/push/sender.ts`): `PushSender`, with `FakePushSender` (tests), `NullPushSender` (no key
  configured: pushes are dropped and the server says so at start) and `FirebasePushSender` (FCM HTTP v1 through a
  service-account key, 5 s timeouts).
- **Payload** (`server/src/push/notification.ts`) is built by one function that takes only the game id. A test pins it.
- **Delivery stays hidden from the sender** until they see it or the bearer is home (OQ-24, #123). This push goes to
  the recipient only and adds no sender-visible signal.

## Credits for what the build adds (#517)

The Credits screen lists the plugin and every library in the app's Gradle runtime classpath from
`credits/android_libraries.json`, with a copy of the plugin's licence in `credits/`. After a change of the plugin, its
Firebase versions or Godot's Android template, renew both: in the generated `android/build` folder run
`./gradlew :dependencies --configuration standardReleaseRuntimeClasspath -Pplugins_remote_binaries="<the Maven coordinates, joined by |>"`,
and take each library's licence from its published POM. Tests check the plugin's version and notice and the two Firebase
libraries, not what those pull in.

## Designer steps (needs you; neither file is ever committed)

1. Create a Firebase project (console.firebase.google.com). Add an **Android app** with package name
   `com.cooperativevassals.game`. Download **`google-services.json`** and keep it **outside the repository** (or in the
   project root, where `.gitignore` ignores it).
2. Project settings > Service accounts > **Generate new private key**. Save the JSON **outside the repository**. This is
   the server's key: anyone with it can send pushes for your project.
3. Start the server with `FCM_SERVICE_ACCOUNT_FILE=<full path to that JSON>` (on top of the settings in
   `docs/android.md`). Without it the server runs but sends no pushes.
4. Tell the implementer the two paths, or put `google-services.json` in the project root yourself.

## On-device spike results (2026-11-25, Pixel 10 Pro, Godot 4.7.2, godot-x/firebase 3.1.0)

The server ran on the PC with the designer's Firebase project; the phone reached it over **USB port forwarding**
(`adb reverse tcp:3000 tcp:3000`, build URL `http://localhost:3000`), not wifi. Pushes themselves go through Google.

| # | Question | Result |
| --- | --- | --- |
| 1 | Plugin builds and finds `google-services.json` | **Works.** The build needs Google's `google-services` Gradle plugin, which `prepare_template.sh` adds to the generated `build.gradle`; the plugin's export script copies the file into `android/build`. Firebase initializes on the phone. |
| 2 | Token arrives; a push shows with the app closed | **Works**, sent by `FirebasePushSender` through the real project. Nothing is shown at send time. |
| 3 | Tapping opens the app and the data reaches GDScript | **The plugin does not pass the data** (its message signal has title and body only). The wrapper reads the activity intent's extras through Godot's `AndroidRuntime`. With the app closed, the tap opens that game's map. |
| 4 | A vibrating channel `messages` | **The plugin creates none.** The wrapper creates it through `JavaClassWrapper` (high importance, vibration). The phone lists it and vibrated. |
| 5 | Which path shows the notification when closed | The FCM **notification** payload: Android shows it by itself with the server's fixed title and text. |

Found on the phone and fixed:

- Godot's Android plugin object answers `has_method()` **false** for the plugin's Java methods, so the wrapper made no
  plugin call at all (no permission prompt). It now calls without asking.
- A screen cannot be changed while Godot is delivering `NOTIFICATION_APPLICATION_RESUMED`: a tap read there failed with
  `add_child()` errors. `main.gd` waits three frames before the
  read (the #403 entry below says why).

Known gaps:

- The plugin writes to logcat, readable over USB debugging, in both its debug and release libraries:
  1. the **device token** in `get_token()` ("FCM token: ...");
  2. the **device token** again in `onNewToken` ("New FCM token: ..."), which Firebase calls on a new install and on
     each token rotation, whether or not the game asked;
  3. each message `onMessageReceived` gets (the app in the foreground): sender id, data payload (`type`, `game_id`) and
     notification text (the fixed generic one).

  Accepted for the Milestone 2 debug builds (designer, 2026-11-25). All three log calls are tracked in #186, which must
  remove or silence them before any release build.
- A push that arrives while the app is **in the foreground** shows nothing: Android displays it only when the app is closed
  or in the background. In-app notices are later work.
- If the server cannot be reached when a tap opens the app, the app shows the game list with the connection banner and
  the tap is **not** retried (#187).
- **A request made in the first frame after the app comes back can time out at once** (#403). A tap from the background
  asked for the game list in that frame and landed on the list, so `main.gd` now reads the tap three frames after the
  resume. *Seen on the phone* (2026-12-24, after about 4.7 minutes in the background): that request ended as
  `RESULT_TIMEOUT` after 19 ms, and a second one about 0.3 s later succeeded. *Reproduced on a PC* (headless, a stalled
  frame): the `HTTPRequest` timeout timer ignores time scale and fires at once, while an ordinary timer does not.
  *Inferred:* the phone's time away reaches that timer the same way. Other requests started in that frame, or in flight
  across the pause, can do the same (#187).
  *Checked on the phone* (2026-12-24/25, 7d3d952): taps from inside a game, from the game list and app-closed all passed.
- Not tried on the phone: a refused permission, sign-out deleting the token in Firebase, a release build, and wifi.

## Plugin pin and vendored copy

**Pin: godot-x/firebase `3.1.0`** (MIT, released 2026-07-22, commit `188d9ed07876acca4900c7d98a0013e5b2bcf321`), asset
`godotx_firebase.zip`, SHA-256 `da7273def2ff744efacaab70e2ad863d65a4225ec401f5335de40a19df8170c1`. Only the Android
**Core and Messaging** parts are vendored, unmodified, so a build works if the upstream repository disappears:

- `third_party/godotx-firebase/3.1.0/`: the licence, the four AAR libraries and `SHA256SUMS` (no
  `google-services.json`). `tools/android/prepare_template.sh` checks the sums and copies the libraries into the
  git-ignored `android/`.
- `addons/godotx_firebase/`: the export script and `plugin.cfg`, enabled in `project.godot`; they run on every export,
  are listed in the same `SHA256SUMS`, and are not packed into the app. The release's Crashlytics-only helper script is
  left out.
- Both export presets set `firebase/enable_core` and `firebase/enable_messaging` on, Analytics and Crashlytics off.
- Google's own libraries come from Maven at build time (`firebase-common` 22.1.0, `firebase-messaging` 25.1.1, the
  `google-services` Gradle plugin 4.4.4).

Fallback if the plugin stops working: a thin custom Android plugin (`docs/architecture.md`).

## Watching the plugin

`.github/workflows/plugin-watch.yml` runs every Monday (and on demand from the Actions tab) and calls
`tools/android/check_plugin_upstream.sh`, which asks the GitHub API about `godot-x/firebase` and prints the pinned
version, the latest release and its date. The run **fails** when the repository is archived or the latest release is
older than 6 months (`MAX_RELEASE_AGE_MONTHS` in the script), and also when it cannot get an answer.

A failure is a prompt to look, not a build break: the vendored copy keeps building. Check the repository, then keep the
pin, upgrade it (checklist below) or plan the fallback. A quiet but working plugin keeps the run red until it releases
again or the threshold is raised.

**Who hears about it.** By GitHub's default, a failed scheduled run notifies the user who last edited the workflow's
`cron` line, by email or web notification according to their notification settings. With those off, look in the Actions
tab. (GitHub turns scheduled workflows off after 60 days without activity in **public** repositories only; this
repository is private. If it becomes public, turn the workflow on again in the Actions tab when that happens.)

**Once, after the workflow first reaches `main`,** run it by hand (`gh workflow run plugin-watch.yml`, or the Actions
tab) and check that it is green: only that proves the default token can read the plugin's repository.

## Upgrade Godot or the plugin

Before merging a **Godot version upgrade** or a **plugin version bump** (CI does not build the Android export):

1. Export the Android build from the branch: `bash tools/android/build_debug.sh --server-url <URL>` (`docs/android.md`;
   a Godot upgrade needs the matching export templates, and see the target SDK bump rule there).
2. Install it (`bash tools/android/install.sh`) and run the app-closed push [click-through](#click-through-the-acceptance-test-must-6)
   below on the phone.
3. Merge only when both pass, and say in the PR what was run.

Where the plugin's pinned version and vendored files live (a plugin bump changes all of these):

- `FIREBASE_PLUGIN_VERSION` in `tools/android/common.sh`: the version the build and the weekly watch read.
- `third_party/godotx-firebase/<version>/`: the licence, the built AAR libraries, `README.md` (source and checksum of
  the release) and `SHA256SUMS`.
- `addons/godotx_firebase/`: the export script and `plugin.cfg` (also in `SHA256SUMS`). The export script names the
  Maven versions of Google's libraries; `GOOGLE_SERVICES_PLUGIN_VERSION` in `tools/android/common.sh` is set by us.
- The version is also written in `VENDOR_DIR` in `tests/unit/test_android_export.gd`, the pin section above,
  `docs/architecture.md`, and the workaround comment in `scripts/push/push_service.gd` (check whether the new plugin
  still needs that workaround).

## Client

Only `scripts/push/push_service.gd` knows the plugin; swapping it touches that file. After sign-in (and at start when
already signed in) `main.gd` calls `start()`: the service initializes the plugin, creates the `messages` channel, reads a
waiting tap and asks for the notification permission. **Only when it is granted** does it ask for the token (#127); a
token that arrives without it is ignored. `DeviceRegistration` sends the token (`POST /devices`; not retried). A tap
with a valid `message_received` payload opens that game (the game screen, with its inbox expanded; opened any other way it starts collapsed); taps are read at start and on
resume, once per notification. What the plugin lacks (channel, tap data, token deletion) is `AndroidBridge` in the same
file. Without the plugin (desktop, tests) the service is inert.

An Android build needs `google-services.json` in the project root (git-ignored); the build scripts stop without it.

## Click-through (the acceptance test, Must 6)

With the server running with the key set (`docs/android.md` for the network; USB port forwarding also works) and the APK
installed: sign in on the phone, allow notifications, close the app (swipe it out of the recent apps), send a message to
the phone's seat from another seat (`dev.sh qa deliver` delivers at once), and check that the phone vibrates and shows
"A message has arrived" when the bearer arrives (not when it is sent), and that tapping opens the game. **Passed on
2026-11-25** (designer at the phone, over USB).
