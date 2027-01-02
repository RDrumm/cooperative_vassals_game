# AGENTS.md

Godot 4.7 project (GDScript). The engine version is pinned in `.godot-version` (currently 4.7.2-stable; the designer's editor and export templates must match it exactly).

Design decisions live in `docs/design.md`; refer to features by ID (MH-, WL-, SG-, OQ-). Read it
before starting feature work and update it when a decision changes. Section 7 (open questions) is
undecided: ask the designer instead of guessing.

## Commands

Run these with bash (Git Bash on Windows).

| Task | Command |
| --- | --- |
| Install pinned Godot and build the import cache (idempotent) | `bash tools/godot/ensure.sh` |
| Install pinned gdlint (idempotent) | `bash tools/lint/ensure.sh` |
| Run one test file (fails if it runs zero tests, has no `test_` function, or has a mistyped test name or a Risky no-assertion test) | `bash tools/test/run.sh tests/unit/<file>.gd` |
| Run the full test suite (also fails on a test script GUT skipped for a parse error, if it ran fewer scripts than there are `test_*.gd` files, and for any `GutTest` script with no `test_` function, mistyped test name (`tets_`, `tset_`, `tes_`, `tst_`, `test` + letter) or Risky test; `GUT_TEST_DIR` overrides the test directory, for the self-test only) | `bash tools/test/run.sh` |
| Self-test the test runner (breaks temp test files and expects `run.sh` to fail) | `bash tools/test/run_test.sh` |
| Self-test the server test wrapper (zero-test files, the coverage floor and the two parts CI runs; needs Node only) | `bash tools/test/server_test_check_test.sh` |
| Check every GUT test function has a `##` doc comment directly above it (also run in CI) | `bash tools/test/check_doc_comments.sh` |
| Self-test that check (a good file passes, each kind of missing comment fails) | `bash tools/test/check_doc_comments_test.sh` |
| Check every server test (`it` / `test` from `node:test`) has a JSDoc comment directly above it (also run in CI; limits are in the script's header) | `cd server && npm run check:test-docs` |
| Self-test that check (needs `npm ci`) | `bash tools/test/server_doc_check_test.sh` |
| Lint | `bash tools/lint/run.sh` |
| Draw pages of generated maps as images into `build/map-workbench/` (no server or database; opens a small window, so it needs a display; options and saved sets in `docs/map-tuning.md`, `--help` lists them) | `node server/scripts/map-workbench.ts [--players 8] [--seeds 1-6] [--variant <settings>]...` |
| Take the standard pictures of the game for a milestone into `docs/history/` (Windows, Docker and a display; its own database container, server, port and sign-in folder, stopped afterwards; `--ref <commit>` pictures an earlier version from a temporary folder; `--page` only rewrites `docs/history/README.md`; no picture is committed before the designer has seen it; self-test `server/test/pictures.test.ts`, run by CI with the server tests) | `node server/scripts/pictures.ts --milestone <N> [--ref <commit>]` |
| Check a PR body's review section (no `Open` rows, summary matches, security block, no broken table: raw CR, split row, wrong cell count; CI runs it on PR edits and it is red by design while a review is in progress; `bash tools/review/check_pr_body.sh [--security-sensitive] <body file>`) | `gh pr view <N> --json body -q .body > /tmp/body.md && bash tools/review/check_pr_body.sh /tmp/body.md` |
| Self-test that check (a good body and a failing body per rule) | `bash tools/review/check_pr_body_test.sh` |
| Check sessions can call `/review-pr` (no `disable-model-invocation`, still forked as `pr-reviewer`; the auto-implement SESSION MODELS table has every role, no blank value, no model id or alias outside it, and the security review on the Opus family; neither the table nor `pr-reviewer` names a model version; `pr-reviewer` is `model: opus`; `review-pr` sets no `model:` that would override the pin, states its mutant and heavy-run limits and never switches the branch it starts on; the skills keep the CI wording: the reviewer reads CI with one `gh pr checks --watch` and does not rerun the suites, the review starts beside CI, and nothing is ready on red CI; `auto-implement` keeps its baton, question, worktree, security-review, finding-check, security-control and Archive-button rules, pushes a fix round once, and the removed second route stays removed; the implementer agent keeps its short tool list and no model, and the queue-file and server-then-client rules stay; the skill keeps the screen questions, the mock-ups before code and the designer's look before the review, and this file keeps its rule for an issue that changes the screen; self-tests too) | `bash tools/review/skill_frontmatter_test.sh` |
| Check CI's `server` gate: it needs every `server-*` job, is red rather than skipped when a part fails, and every server check is in a part (self-test included; also run in CI's `lint` job) | `bash tools/test/ci_server_gate_test.sh` |
| Check every `uses:` in the workflows and action files is pinned: a full commit SHA with `# vX.Y.Z` after it, a `./` path in the repo, or a `docker://` image by `sha256` digest, written as one unquoted line (also run in CI's `lint` job; needs the PyYAML that `tools/lint/ensure.sh` installs; what it does not check is at the top of `tools/ci/check_action_pins.py`) | `bash tools/ci/check_action_pins.sh [<root>]` |
| Self-test that check (temp repos; each way of not pinning fails) | `bash tools/ci/check_action_pins_test.sh` |
| Move finished issues' lines from the auto-implement queue file (outside the repository) into the archive next to it; keeps `WAITING` lines, open issues and lines appended meanwhile; arguments are the queue file and the closed issue numbers (when and by whom: "The queue file" in the auto-implement skill) | `bash tools/queue/archive_queue.sh <queue file> <closed issue>...` |
| Self-test that move (temp files, with writers during the move) | `bash tools/queue/archive_queue_test.sh` |
| Self-test the main-branch guard hook | `bash tools/git/guard_main_test.sh` |
| Check the main folder (primary checkout) is on an up-to-date `main`: prints `up-to-date`, `behind`, `off-main`, `dirty`, `diverged`, `cannot-fetch` or `error`; runs `git fetch origin` but never switches, stashes, discards or fast-forwards; `--no-fetch` to skip the fetch (offline) | `bash tools/git/main_folder_check.sh [--no-fetch] [<folder>]` |
| Self-test that check (temp repos in each state) | `bash tools/git/main_folder_check_test.sh` |
| SessionStart warning (#170; `.claude/settings.json` runs it): silent when the main folder is on an up-to-date `main`, otherwise one line saying what is wrong and the fix: when it is only `behind`, Claude may fast-forward it with `git -C <folder> merge --ff-only origin/main` and says so in one line, never switching, stashing, discarding, committing or resetting; in every other state Claude must tell the designer and never change the main folder itself (JSON `systemMessage` for the user, `additionalContext` for the model); uses `main_folder_check.sh --no-fetch` (offline), stopped after `MAIN_FOLDER_WARN_TIMEOUT` seconds (default 8); always exits 0 | `bash tools/git/main_folder_warn.sh [<folder>]` |
| Self-test that warning (temp repos in each state; needs Python for the JSON check) | `bash tools/git/main_folder_warn_test.sh` |
| Run the saved mutation list (close-out step 3): each mutant in `tools/mutation/mutants.json` is applied, its tests run until one fails, and the file restored; prints `CAUGHT`, `SURVIVED` or `STALE`. Mutants with server tests run side by side in copies of the folder, the others one at a time (`--jobs <n>`; default a quarter of the processors, at most 6; `--jobs 1` runs all in the folder itself), and each verdict is then decided by a run with nothing else of the run going. A timeout counts only if it repeats; while the unchanged code is slow too it prints `UNDECIDED`. Survivors do not fail it; an undecided mutant, a stale pattern, a test failing on unchanged code or a failed restore does. `--since <ref>` keeps mutants of files changed since `<ref>`; server mutants need `TEST_DATABASE_URL`. One run per folder, and one at a time on the whole PC: a second run waits and says for which (`--list` never waits). Test processes run below normal priority. After a cut-short run, run it with `--list` before any stash, commit or branch switch. Details in the header of `server/scripts/mutate.ts` | `bash tools/mutation/run.sh [--since <ref>] [--only <id,...>] [--jobs <n>] [--list]` |
| Self-test the mutation runner (fake target; needs Node and git; the interrupt cases are skipped on Windows) | `bash tools/mutation/mutation_test.sh` |
| Self-test the GUT hook that stops a mutant run at the first failure (needs Godot; in CI's `test` job) | `bash tools/mutation/gut_stop_hook_test.sh` |
| Print the size and shape snapshot (counts by area, tests, tools; one file per milestone in `docs/stats/`; self-test `bash tools/stats/snapshot_test.sh`) | `bash tools/stats/snapshot.sh --title "Milestone <N>" > docs/stats/milestone-<N>.md` |
| Start everything locally: clean database, server, N signed-in Godot windows (`--players` 1 to 3, default 2) | `bash tools/local/dev.sh up [--players N]` |
| Stop the windows, server and database | `bash tools/local/dev.sh down` |
| QA CLI against the local server (current game id filled in) | `bash tools/local/dev.sh qa <command>` (`qa --help` lists them) |
| Follow the local server log | `bash tools/local/dev.sh logs` |
| Build the Android debug APK with the server URL baked in (setup: `docs/android.md`) | `bash tools/android/build_debug.sh --server-url http://<PC LAN address>:3000` |
| Install the debug APK on the phone with adb and start it | `bash tools/android/install.sh` |
| Android checks: cleartext only in debug builds, no keystore or password in the repo (also run in CI) | `bash tools/android/check.sh` |
| Self-test the Android checks (breaks things on purpose, expects the checks to fail) | `bash tools/android/android_test.sh` |
| Check the repository for secrets (part of `check.sh`; installs the pinned gitleaks on first use; rules in `.gitleaks.toml`, key files by name in the script) | `bash tools/android/check_secrets.sh` |
| Install the pinned gitleaks (idempotent; version and checksums in `tools/secrets/`) | `bash tools/secrets/ensure.sh` |
| Opt in to the secrets pre-commit hook (checks what is staged; shared by all worktrees of the clone) | `bash tools/secrets/install_hook.sh` |
| Check the push plugin's repository is not archived or stale (also weekly in CI, `plugin-watch.yml`; needs `gh` and network) | `bash tools/android/check_plugin_upstream.sh` |
| Self-test that check (fake `gh`, no network) | `bash tools/android/check_plugin_upstream_test.sh` |
| Check a server from a client, `http://` or `https://` (prints build label, URL, result) | `godot --headless --path . -- --check-server` (see `docs/android.md`) |
| Self-test the local-run scripts (no Docker needed) | `bash tools/local/local_test.sh` |
| Install server dependencies (Node from `.node-version`) | `cd server && npm ci` |
| Run the server (needs `DATABASE_URL`; see `server/src/config.ts` for the other settings) | `cd server && npm start` |
| Apply pending database migrations | `cd server && npm run migrate` |
| Regenerate the golden contract files in `tests/contract/` (server output the client tests also read; never hand-edit; review `tests/unit/test_contract.gd` too) | `cd server && UPDATE_CONTRACT=1 npm test -- test/contract.test.ts` |
| Lint the server (`tsc --noEmit` for strict types, then ESLint) | `cd server && npm run lint` |
| Run all the server tests (needs a real Postgres in `TEST_DATABASE_URL`; fails if a `server/test/*.test.ts` file runs zero tests) | `cd server && npm test` |
| Run the server tests, except the many-map files (`*.maps.test.ts`), with coverage, failing below 95% lines, 90% branches or 95% functions in total (CI runs this; only files a test loads are counted) | `cd server && npm run test:coverage` |
| Run only the many-map files, without coverage (needs no Postgres; CI runs this too) | `cd server && npm run test:maps` |

A Claude Code SessionStart hook (`.claude/settings.json`) runs both `ensure.sh` scripts, and a second one warns
when the main folder is off `main` or behind (`tools/git/main_folder_warn.sh`).
`/review-pr <N>` runs an independent, read-only review of pull request N
(`.claude/skills/review-pr/`); the designer types it, and orchestrator sessions call it with the Skill tool.
`/auto-implement <issue>...` (master chat only; `.claude/skills/auto-implement/`) asks for confirmation and starts one
detached orchestrator session per issue, then relays nothing: the orchestrator runs the implementer as a subagent
(`.claude/agents/implementer.md`, a short tool list; an issue whose Musts need both a database or message change and a
screen or client command gets a server implementer and then a fresh client one on the same PR) and
the review through `/review-pr`, records the review and asks the designer in its own chat. For a `security-sensitive`
issue it also runs `security-review` in a separate subagent and has a second one check each finding, then records that
review too. Several numbers run as a serial queue, where the orchestrator of the issue being waited for sends the next
one `GO`. It never merges.

Push notifications (issues #57, #125): `docs/push.md` has the design, the designer's Firebase steps, the plugin pin
and the on-device results. An Android build needs the git-ignored `google-services.json` in the project root.
The server reads the Firebase service-account key path from `FCM_SERVICE_ACCOUNT_FILE`; neither that key nor
`google-services.json` is ever committed (`.gitignore` covers them).

Invite codes (#302) need `INVITE_CODE_KEY` (32 random bytes in base64, never committed) on the server; without it no
code is shown and claims answer 503. `dev.sh up` makes one.

## Layout

- `scripts/` - game GDScript. Every `.gd` here is loaded by `tests/unit/test_scripts_parse.gd`.
- `server/` - TypeScript server (Fastify, `pg`). Node runs the `.ts` files directly (type stripping, no build
  step); `npm run lint` does the strict type-check. Migrations are numbered `.sql` files in
  `server/migrations/`. Tests create an isolated schema per test in the database at `TEST_DATABASE_URL`, for
  example `postgres://postgres:postgres@127.0.0.1:5432/postgres` for a local Docker Postgres. A server test that
  takes more than about 20 seconds in CI's coverage step because it builds many maps goes in a
  `server/test/*.maps.test.ts` file, which CI runs without coverage; a quicker one can stay in a plain test file.
- `tests/` - GUT tests. Files are named `test_*.gd`. `tests/contract/` holds golden JSON written by the server test.
- `tools/` - setup, lint, test and local-run scripts (see Commands). `docker-compose.yml` is the local Postgres.
  `tools/map/` is the GDScript that draws the map workbench's pages (`server/scripts/map-workbench.ts`).
- `addons/gut/` - vendored GUT; do not edit, and it is excluded from lint.
- `addons/godotx_firebase/` - the vendored push plugin's export script; do not edit, and it is excluded from lint.
- `third_party/` - other vendored files (the push plugin's Android libraries, licence and `SHA256SUMS`, which also
  covers `addons/godotx_firebase/`); do not edit. Godot ignores the folder (`.gdignore`).
- After adding a `class_name` script, run `bash tools/godot/ensure.sh` to refresh the class cache
  before running tests.

## Code rules

- All GDScript is fully typed (including tests). `untyped_declaration`, `unsafe_property_access`
  and `unsafe_method_access` are set to Error in `project.godot`.
- Code must pass `bash tools/lint/run.sh` (gdlint, version pinned in `requirements-lint.txt`).
- **Every test has a doc comment.** Each test file opens with a doc comment saying what it covers, and
  each test function has one directly above it summarizing what it tests and the behaviour it
  guards (GDScript `##`; TypeScript JSDoc `/** ... */`). Helpers do not need one.

## Workflow rules

- **Every change gets tests.** Add or update GUT tests in the same PR as the code change.
- **Map rules are issues; map feel is tuned in rounds.** What must always be true of a map (for example that every
  town can be reached) is a normal issue with tests. Feel (sizes, amounts, distances, looks) is tuned with the designer
  directly: one session, on a branch, showing each try with the map workbench. Nothing is final until the designer says
  "keep this". A whole round is then one issue, one PR and one review. Keep `docs/map-tuning.md` up to date: the aim,
  the current settings, and what was tried and dropped with the reason. Automated tests check rules, never one
  particular look.
- **An issue that changes the screen says how the player meets it:** when they need this, what they do next, where they
  would look for it and how much it should draw attention. The issue contains these answers or lists them under "Ask
  first". When something new appears on screen, or something moves or works differently, the designer chooses from
  mock-ups before code is written and sees the built screen before the review ("Screen changes" in the auto-implement
  skill). Layout and behaviour rules are in `docs/ui-guide.md`; the look is in `docs/style.md`.
- **The main folder stays on an up-to-date `main`,** because every session reads project skills from it (the primary
  checkout), not from its own worktree; `/auto-implement` checks it with `tools/git/main_folder_check.sh`.
- **Track work in GitHub issues.** Open one issue per task before starting.
- **Use GitHub Milestones, not labels, for roadmap milestones.** Every issue gets the GitHub milestone of its
  roadmap milestone (for example "Milestone 1 – Walking skeleton"), or "Balance and tuning (always open)" for a
  balance or map tuning issue; there are no `milestone-N` labels. An issue
  you open as a follow-up (`-S`, `-RI`) gets the same milestone as its source issue.
  A bug or missing feature found in a Balance and tuning issue goes to a roadmap milestone instead, not necessarily the
  one in progress; a low-severity one need not be addressed immediately.
  An issue's ID names the task it came from; the GitHub milestone says when it is scheduled. Moving an issue to
  another milestone changes only the milestone (add a comment saying why), never the ID or title.
- **Every PR body contains `Closes #N`** for the issue it resolves.
- **Never work on `main`.** Before the first edit of any task, create a new feature branch from an
  up-to-date `main` (`git switch -c feature/<name>`). Do not ask first. Never edit, commit or push
  on `main`; push the feature branch and open a PR. A PreToolUse hook (`tools/git/guard_main.sh`)
  blocks Claude Code edits to files whose own git checkout is on `main` (a session worktree counts separately
  from the main checkout), and `git commit` / `git push` run in
  any folder that is on `main` (the folder is the Bash call's working directory, `git -C` or `cd`; quoted text
  and heredoc bodies that only mention the words do not count). A `git push` whose target is remote `main`
  (`HEAD:main`, `feature:main`, `:main`, `refs/heads/main`, `origin main`, with any options) is blocked from
  any folder, including a feature worktree; the hook also sees through `bash -lc` and `env -i`. Its documented
  limits are in the header of `tools/git/guard_main.py`.
- **CI must pass before a task is done.** After opening a PR, wait for CI and fix any failures.
  Do not call the task done while CI is red or pending.
- **Every PR gets a code review before it is merged.** Use a fresh session or `/code-review`, and check
  the PR against the issue's Must / Should / Out-of-scope lists. Fix findings in the same PR, and
  note in the PR body that the review happened. Security-sensitive changes (accounts, admin and QA
  routes, anything that filters hidden information) also get a `/security-review`.
  Record each review in the PR body as a short block (verdict, outcome line,
  findings table with Handling and Outcome columns, three one-liners) and post the full
  report as a PR comment, using the template under "REVIEW NOTE FORMAT" in `.claude/skills/auto-implement/SKILL.md`.
- **A PR removes what it replaces.** Its "What changed" has a `Removed:` bullet (what went, and anything left on
  purpose with why), and reviews check what the PR leaves behind ("What the PR leaves behind" in
  `.claude/skills/review-pr/SKILL.md`).
- **Stopgaps carry a "Remove when" line.** Any temporary solution, workaround or compatibility shim has a
  `Remove when: <condition> (#issue if one exists)` line in the comment or doc next to it (the condition is
  required, the issue only when removal needs real work). A PR that adds one names it in its `Design:` bullet with
  the same line. Example: `godot_export` in `tools/android/common.sh`.
- **Design forks need a question first.** Any issue: ask (`QUESTION:`) before building a hard-to-reverse choice (data
  model, API shape, delivery semantics, new dependency); PR body gets a `Design:` bullet. See "DESIGN FORKS" in
  the skill.
- **Security-control work has two extra rules.** When a `security-sensitive` issue adds or changes a scanner, an
  auth or permission check, a filter, a rate limit or a validation rule, the implementer sends an approach note
  (`QUESTION:`) before coding and never weakens what the old version caught; regression tests come first. See
  "SECURITY-CONTROL WORK" in `.claude/skills/auto-implement/SKILL.md`.
- **Do the Musts and stop.** An issue tags its items Must / Should / Later (and lists what is out of
  scope). Finish the Musts. Do Shoulds only when the designer says so. Do not guess at open design
  questions (`docs/design.md` section 7): ask the designer.
- **Musts and Shoulds are separate issues.** A task `M1-T5` is cut into `M1-T5-M` (Musts, label `must`) and,
  if it has Shoulds, `M1-T5-S` (label `should`, `Depends on` and `Sibling of` the `-M` issue). A PR implements one
  issue only. If you notice a worthwhile extra while working, do not add it to the PR: open a new `-S` issue (or
  add it to the task's existing one) so it is not lost when the `-M` issue closes. Do an `-S` issue only when the
  designer says so.
- **A task may have several issues of the same kind.** A task can have more than one `-M`, `-S`, `-RI` or `-FIX`
  issue. `-FIX<k>` is a follow-up issue that fixes a defect or gap in an already merged task, numbered per task (for
  example `M1-T5-FIX1`); its own review items are named `M1-T5-FIX1-RI1`. All four kinds are numbered from 1 and later
  ones take the next number: `-M1`, `-M2`, `-M3`; `-S1`, `-S2`; `-RI1`, `-RI2`; `-FIX1`, `-FIX2`. Create new issues
  with the number (`M3-T1-M1`, `M3-T1-S1`). Existing issues keep their names (`M1-T5-M`, `M2-T2-M`); `-RI` and
  `-FIX` were already numbered. An unnumbered `-M` or `-S` counts as number 1, so the text here and in the skills
  that says `-M` or `-S` covers both spellings. Example: #57 `M2-T2-M` is Musts number 1 and #125 `M2-T2-M2` is
  number 2, the Musts split off the first (device-only half), with label `must`. The extra issue has `Depends on`
  the earlier one and `Sibling of` it where relevant.
- **Review findings that are not fixed become review items.** Findings from a code review or security review are
  fixed in the same PR by default. A finding that is out of scope for the PR, needs a design decision, or that the
  designer chooses to defer gets its own issue `M1-T3-RI1: <finding in a few words>` (task id, `-RI`, then a
  number), labelled `review-item` (plus `security-sensitive` for a security finding), with the same GitHub
  milestone as its source issue. The
  body has `Sibling of #<source issue>`, the PR reviewed, the severity, which review found it, why it was not
  fixed, the consequence of leaving it, and a suggested fix. The PR body links it. Do a review item only when the
  designer says so.
- **Close each milestone with the checklist** in "Milestone close-out" in `docs/roadmap.md` (test health about 30
  minutes, plus a hygiene sweep about 30 more).
- CI runs on every PR and on every push to `main`: gdlint, the full GUT suite, the server lint, tests and
  coverage floor (the many-map tests without coverage), and both doc-comment checks.
  The server checks are `server-*` jobs that run side by side; the required check `server` is green only when all of
  them passed (#422). A new `server-*` job must be listed in its `needs`.
  On a PR it posts the GUT test results as a PR comment.
