# Reuse inventory – earlier project (`async_mp_basic_game`, tag `v0-poc`)

Last updated: 2026-10-31 | Status: draft for approval (step 3).

This judges each module of the earlier project against **this** game's design (`docs/design.md`) and
architecture (`docs/architecture.md`), never the other way around. The earlier project's
`docs/design.md` was not read. Read for this inventory, all in the earlier project: `AGENTS.md`,
`docs/lessons.md`, `docs/deploy.md`, and the code.

**Verdicts.** *Keep* = copy with little change (apart from converting server code to TypeScript).
*Adapt* = reuse the idea or part of the code, but the contents change. *Skip* = do not reuse.

**Depth of reading.** Read in full: the server infrastructure modules, the client API, session, countdown and
polling classes, the tooling scripts, the Dockerfile, CI and Fly config. Skimmed: `lobbies.js`,
`adjudicate.js`, `messages.js`, `schema.js` (design-specific). Not read: UI scenes and scripts, the individual
tests, the playtest documents, the earlier project's `docs/export.md`. Those get judged when a task needs them.

**Already ported by Milestone 0** (not repeated here): pinned Godot install, gdlint, the GUT runner that fails
on zero tests, the SessionStart hook, the lint and test CI jobs with PR comments, strict typing settings and the
`/review-pr` skill.

## 1. Server (`server/`)

| Module | Verdict | Reason for this game |
|---|---|---|
| `app.js` (`buildApp` factory, `inject()` testing) | Adapt | Keep the factory-without-listening pattern. The routes are lobby/turn-specific and are replaced by the view, command, account and game-lifecycle routes. Keep `/health`. |
| `errors.js` (one error shape, framework errors mapped) | Keep | Needed as is. Add codes for `update_required` and idempotent replays, and make a hidden entity answer exactly like a missing one (fog rule). |
| `auth.js` (random tokens, hashed storage, bearer hook) | Adapt | Hashing and bearer parsing are right. The identity model changes: Account separate from Seat, with email-link recovery only from milestone 10 (architecture D1). Look-ups become async Postgres queries. |
| `players.js` (name validation, atomic register with cap) | Adapt | Name rules and the register cap carry over. Email is added only in milestone 10. |
| `config.js` (env-only, all problems in one error, strict number parsing) | Adapt | Keep the parsing helpers and the style. The settings change. Per-game rules config (architecture A4) is a separate new thing, stored per game. |
| `limits.js` (per-IP and per-player rate limits, caps, client-IP header handling) | Keep | Public games (MH-23) make exposure to strangers real, so the same protections apply. In-memory counters are fine for one instance. |
| `logging.js` (redaction, client IP and version in the request line) | Keep | Needed as is. |
| `index.js` (startup, SIGTERM handling, scheduler stopped before the DB closes) | Adapt | The shutdown ordering is the lesson to keep. Startup changes: Postgres pool, migrations, timer for next game event. |
| `admin.js` (separate token header, constant-time compare, route absent when unset) | Adapt | This exact pattern is what the QA API and the admin commands (pause, kick, restore) need. The adjudicate endpoint itself is skipped. |
| `scheduler.js` (injectable clock, no overlapping runs, queued run, retry with back-off, `stop()` waits) | Adapt | The machinery is reusable. What it schedules changes from "one daily job" to "wake for the next due event per game". Retry and shutdown behaviour carry over. |
| `schedule.js` (daily or interval run arithmetic, `windowFor`) | Skip | The game has no daily adjudication window. The simulation is event-driven in real time. |
| `adjudicate.js`, `lobby-timing.js` | Skip | Turn delivery. Nothing in this game works that way. |
| `messages.js`, schema for `messages` and `turns` | Skip | One pending message per recipient per turn is the opposite of the bearer model (architecture C1, C2). |
| `lobbies.js` | Adapt (partly) | Reuse the *techniques*: idempotent join (201 vs 200), the lock around "is there room, then insert" (becomes an advisory lock), list caps. The model changes to public or invite games, minimum 4, auto-start timer. |
| `db.js` (open SQLite, WAL, foreign keys) | Skip | Postgres replaces SQLite (architecture B1). |
| `schema.js` (tables, `schemaStatus` for `/health`) | Adapt | Tables are skipped. Keep the idea of reporting schema presence in `/health`, but a real migration system is required now (the earlier project had none). Games run a month, so schema changes during a game are certain. |
| `backup.js` (SQLite online backup, startup `restore.db` swap) | Skip | SQLite-specific. The *idea* of verifying a backup before trusting it carries over to a `pg_dump` plus restore drill. |
| `reset.js` and `scripts/make-reset.js` | Skip | Round resets for the earlier project's playtests. |
| `scripts/backup.js`, `scripts/check-backup.js` | Adapt | Same purpose, new implementation. |
| `test-support/fake-clock.js` | Keep | It becomes the test double for `GameClock` (architecture A3). |
| `test-support/helpers.js` | Adapt | Helpers rebuilt for the new schema, run against a real Postgres. |
| `test/*.test.js` | Adapt (pattern) | Reuse the kinds of test (config parsing, rate limits, secrets never logged, health, race tests). Contents are rewritten. Some (`dockerfile.test.js`, `export-script.test.js`) are worth re-reading when their task starts. |

## 2. Deployment and CI

| Item | Verdict | Reason |
|---|---|---|
| `Dockerfile` | Adapt | Node image, non-root user, `HEALTHCHECK`, `BUILD_VERSION` argument all stay. The compiler stage for `better-sqlite3` is no longer needed. |
| `docker-entrypoint.sh` (chown the volume, drop privileges) | Skip for the app | It exists for a SQLite file on a root-owned volume. The app no longer stores a database file. The Postgres container manages its own data directory. |
| `deploy/fly/fly.toml`, `deploy.sh` (git hash label, `--ha=false`) | Adapt | The structure carries over. The topology differs: an app plus a Postgres container with its own volume. `auto_stop_machines = "off"` still matters. |
| `deploy/fly/backup.sh`, `reset.sh` | Adapt | Rewritten around `pg_dump` and a restore drill. |
| `docs/deploy.md` | Adapt as a template | The structure is good: "what any host must provide", env-var table, Fly steps, the post-deploy checks (real client IP, forged-header test, persistence check), backup and restore, billing shutdown. Content is rewritten. |
| `.github/workflows/ci.yml` | Adapt | Lint and test jobs are already ported. Add a server job (with a Postgres service container) and the Docker build plus `/health` smoke test. |
| `tools/export/export.sh`, `ensure-templates.sh` | Adapt | The mechanism that bakes an HTTPS server URL into the pack and verifies it with a real request is worth keeping. The platforms change: Windows now, Android later (signing is new). |
| `tools/e2e/drive_client.gd`, `two_clients.sh`, `game_clients.sh` | Adapt | The headless driver of the real main scene against a real server, and the `APPDATA` trick for two clients on Windows, both carry over. The scripted actions are rewritten. `delivery_clients.sh` is skipped (delivery windows). |
| `docs/playtest*.md`, `docs/manual-test-*.md` | Not read | Judged when the first click-through checklist is written. |

## 3. Client (`scripts/`)

| Module | Verdict | Reason |
|---|---|---|
| `api/api_client.gd` (the only `HTTPRequest` user, one transport seam, version header, 401 signal) | Adapt | Keep the structure. Replace the lobby methods. Add command calls with idempotency keys and the view call. |
| `api/api_result.gd` (one result type, typed failures) | Keep | Add the `update_required` kind. |
| `api/server_config.gd` (`127.0.0.1` default, env, baked URL, project setting) | Keep | Lessons apply unchanged. |
| `state/build_info.gd`, `state/server_check.gd` | Keep | Needed for tester reports and the `--check-server` self-check. |
| `state/session.gd` (atomic save of identity) | Adapt | Keep the atomic write. Store account id and secret instead. Selecting a game or seat is separate state. |
| `state/registrar.gd` | Adapt | First-run account creation, plus the recovery flow. |
| `state/countdown.gd` (server-clock offset taken per refresh) | Adapt | The offset logic is exactly what travel times and ETAs need (architecture A3, F1). Generalize it into a server clock, and drop the "adjudication due" retry logic. |
| `state/time_text.gd` | Keep | ISO parsing and duration wording are needed. |
| `state/lobby_room_poller.gd`, `state/game_controller.gd` (generation counter, one request in flight, late answers dropped) | Adapt | Keep the pattern for the view poller, adding the revision check. Contents are rewritten. |
| `state/recipient_state.gd` (draft vs baseline, no overwrite while typing) | Adapt | Needed for message and order composers. The turn carry-over logic is skipped. |
| `state/unread_tracker.gd` (seen-id set on device) | Adapt | Useful for the inbox. Keyed by seat instead of lobby. |
| `state/lobby_errors.gd` | Adapt | The idea of mapping API failures to player wording is reusable. |
| `state/lobby_actions.gd`, `lobby_list_loader.gd`, `start_game_rules.gd`, `inbox_builder.gd`, `message_rules.gd` | Skip | Tied to the earlier lobby and turn model. Revisit when the lobby screens are built. |
| `data/*.gd` (plain data classes) | Skip contents, keep pattern | New data classes for the view. |
| `ui/*.gd` and scenes | Skip | Screens are specific to the earlier game. `main.gd`'s handling of a rejected token is the one piece of logic to re-read when building the shell. |
| `tests/support/fake_api_client.gd`, `fake_transport_client.gd` | Adapt (pattern) | The two-level fake (canned results, and canned transport through the real request logic) worked well. |
| `project.godot` | Done | Strict settings already ported in Milestone 0. |

## 4. Things in our design that may have been shaped by the earlier project

These are choices I should check with you, not necessarily mistakes.

1. **MH-23 uses a lobby as the way into a game** (create, join, host starts, minimum and maximum players). That is the
   earlier project's shape. Your public/invite split, the 4-player minimum and the auto-start timer are new, but the
   entry point itself was inherited. A game could instead start on a fixed date, or when a fixed roster is complete.
   Is the lobby what this game needs?
   *Resolved 2026-10-31:* keep the lobby, add a pre-start countdown (MH-23), and make scheduled start dates a stretch goal (SG-04).
2. **Foreground polling every 15–30 s** (architecture F1) is close to the earlier project's 30 s refresh. I
   justified it from this game's slow events, and added push for the closed app, but the number is inherited. It is a config value
   and is cheap to change.
3. **Fastify and Node.** Chosen again partly from familiarity, together with strong libraries for push and Postgres. I did
   not compare Go in depth. TypeScript is new. This is the one stack decision that is cheap to change now and expensive after
   the first milestone.
4. **Fly.io again.** The container plus volume plus always-on shape fits this game, and I priced the alternatives in this
   chat, but I only compared it with a VPS and DigitalOcean on price. Revisit if the first deploy shows problems.
5. **An admin endpoint with a separate token header** (for pause, kick and QA) is the earlier project's pattern. It fits (small team, one
   operator), but a future need for several operators would change it.
6. **Per-recipient messages with a length cap.** The earlier project capped messages at 280 characters. This game's cap is an open
   config value (MH-02). Do not inherit 280 without a reason.
7. **Things the earlier project did that this design deliberately does not:** daily adjudication windows, turns, a start grace
   period, one queued message per recipient, token-as-the-only-identity, SQLite. None of these were carried into the architecture.

## 5. What this means for the roadmap

- Reused infrastructure is small and mostly well understood: it should not need its own milestone, and each piece is
  folded into the first slice that needs it.
- The riskiest new work (event simulation with per-seat views, Postgres load-per-settle, push, Android export,
  time-scaled testing) has no precedent in the earlier code and must be proven in the walking skeleton.
