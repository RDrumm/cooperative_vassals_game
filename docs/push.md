# Push notifications (Milestone 2, issue #57)

When a message **reaches its recipient** (the bearer arrives at the recipient's hold), the recipient seat's account gets one
push on each of its registered Android devices, even with the app closed. The sender gets nothing, and nothing is sent
when the message is sent. The text is fixed: title "Cooperative Vassals", body "A message has arrived". Tap data carries
only `type: message_received` and the `game_id`, so the app can open that game's inbox. Other push types are not built.

> **Verified status.** Everything marked *server* is covered by tests that need no phone and no network. The
> **on-device spike** (steps 1 to 5 in issue #57), the plugin install and the designer's click-through (Must 6) have
> **not been run**: no phone and no Firebase project existed when this was written. The client wrapper
> (`scripts/push/push_service.gd`) is written against the plugin's documented API and is untested against the real plugin.

## How it works

- **Device tokens** (`device_tokens` table, migration 0007, *server*): `POST /devices` `{token, platform: "android"}`
  registers the caller's token; `DELETE /devices` `{token}` removes the caller's own. A token is unique: registering one
  another account holds moves it (only the device itself knows its token). At most 10 per account; the oldest is dropped.
  Tokens are never returned and never logged. Both routes use the ordinary per-account write rate limit.
- **Sign-out and identity clear** (#128, *client*; **designer's choice 2026-11-12**). The client keeps the last device token in
  memory only. `Session.sign_out()` sends `DELETE /devices` `{token}` with the still-valid credentials **before** forgetting
  the identity; it is best effort (one try, no retry, no pending delete) and never blocks: the identity is forgotten
  whatever the answer. Every identity clear (a sign-out, or a 401 after which the old credentials can no longer reach the
  server) also asks the plugin to delete the token on the device (`PushService.delete_token()`, a no-op until #125 names the
  plugin call). The only sign-out control is a "Sign out (debug)" button on the game picker in **debug builds**; release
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
- **OQ-24 (#123)**: whether a sender learns of delivery is undecided. This push goes to the recipient only and adds no
  sender-visible signal.

## Designer steps (needs you; neither file is ever committed)

1. Create a Firebase project (console.firebase.google.com). Add an **Android app** with package name
   `com.cooperativevassals.game`. Download **`google-services.json`** and keep it **outside the repository** (or in the
   project root, where `.gitignore` ignores it).
2. Project settings > Service accounts > **Generate new private key**. Save the JSON **outside the repository**. This is
   the server's key: anyone with it can send pushes for your project.
3. Start the server with `FCM_SERVICE_ACCOUNT_FILE=<full path to that JSON>` (on top of the settings in
   `docs/android.md`). Without it the server runs but sends no pushes.
4. Tell the implementer the two paths, or put `google-services.json` in the project root yourself.

## On-device spike (not yet run; needs the phone and step 1)

Prove on the phone, on Godot 4.7.2, with godot-x/firebase (MIT; documented singleton `GodotxFirebaseMessaging`):

1. The plugin builds and finds `google-services.json` (Firebase Core and Messaging enabled in the export preset;
   Analytics and Crashlytics left off).
2. An FCM token arrives (`messaging_token_received`) and a test push shows while the app is closed.
3. Tapping the notification opens the app and the tap data reaches GDScript. The plugin README documents no tap signal;
   whatever gives the data must call `PushService.handle_tap_data(data)`.
4. A vibrating notification channel exists. The server asks for channel id `messages` (`NOTIFICATION_CHANNEL_ID`); if the
   plugin cannot create it, add that to the wrapper or the Android template.
5. Which path shows the notification while the app is closed. The server sends an FCM **notification** payload (title and
   body fixed by the server), which Android shows by itself when the app is closed.

If any of 1 to 4 fails and cannot be fixed cheaply, stop and ask before switching to the thin custom plugin (fallback).

## Plugin pin and vendored copy (to fill in at the spike)

Pin one exact release of godot-x/firebase and record it here with its commit and the SHA-256 of the release ZIP. Keep a
copy of the unpacked plugin files (`addons/`, `android/`) in `third_party/godotx-firebase/<version>/` (committed, without
any `google-services.json`) so a build still works if the upstream repository disappears. **Pin: not chosen yet.**
Maintenance (abandonment watch, upgrade checklist) is issue #62.

## Client

Only `scripts/push/push_service.gd` knows the plugin; swapping it touches that file. After sign-in `main.gd` starts the
service, asks for the notification permission and the token, and sends the token with `DeviceRegistration`
(`POST /devices`). A tap with a valid `message_received` payload opens that game (the inbox is the game screen). Without
the plugin (desktop, tests) the service is inert.

## Click-through (the acceptance test, Must 6; not yet run)

With the server on the network (`docs/android.md`), the key set and the APK installed: sign in on the phone, close the
app, send a message to the phone's seat from another seat (`dev.sh qa` can deliver instantly), and check that the phone
vibrates and shows "A message has arrived" when the bearer arrives (not when it is sent), and that tapping opens the game.
