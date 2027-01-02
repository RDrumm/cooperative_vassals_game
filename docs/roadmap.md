# Roadmap – Co-op Siege Game (working title)

Last updated: 2026-12-31 | Status: draft for approval (step 4). Milestone 0 (tooling and workflow) is done.
Design: `docs/design.md`. Architecture: `docs/architecture.md`. Reuse: `docs/reuse-inventory.md`.

## How milestones work

- **Thin vertical slices.** Each milestone is a playable or demonstrable path through client, server and
  database, not a layer. Later milestones widen earlier ones.
- **Must / Should / Later.** Each task carries a tag. A session finishes the Musts of its issue and stops.
  Shoulds are picked up only when the designer says so. Later items are listed so they are not forgotten, not
  scheduled.
- **You click through every milestone by hand** before the next one starts. Each milestone below ends with a
  click-through script you run yourself.
- **Every task is a GitHub issue** with the full scope and Must / Should / Out-of-scope lists, so a fresh chat
  can be told "implement #N". Every PR gets a review checked against those lists (and a `/security-review` for
  security-sensitive changes: accounts, admin, QA, anything that filters hidden information).
- **Open design questions are not guessed.** Each milestone names the questions that must be answered before
  its tasks are cut. Numbers are tunable config with placeholder values (decision 2026-10-31).

## Milestone close-out

Run this when a milestone's last task is merged, before the click-through hand-off. Aim for about 30 minutes for
steps 1 to 7, plus about 30 for the hygiene sweep (step 8) and a few for the snapshot and pictures (steps 9 and 10). It is a standing step
for every milestone (decision 2026-11-07, from the Milestone 1 test audit #101, which found tests that pass without
the rule they name). Its job is to keep the tests honest, (step 8) the repo free of leftovers and (step 9) its growth
visible.

1. **Run everything.** `bash tools/test/run.sh`, `bash tools/test/run_test.sh`, `bash tools/git/guard_main_test.sh`,
   `bash tools/local/local_test.sh` and `cd server && npm test`. Confirm the test counts match the file list with
   nothing skipped, and read any "Risky" or "pending" lines. *Why:* a suite that quietly runs less than it should
   looks green.
2. **Server coverage.** Run `cd server && npm run test:coverage` with `TEST_DATABASE_URL` pointing at a throwaway
   Postgres (for example `postgres://postgres:postgres@127.0.0.1:5432/postgres` from `docker-compose.yml`), and
   compare with the last milestone. CI already fails below the floor (95% lines, 90% branches, 95% functions). The
   many-map files (`*.maps.test.ts`) are not part of this run; `npm run test:maps` runs them.
   *Why:* a drop shows code that shipped without a test, even above the floor.
3. **Mutation list.** Run the saved mutation list (`tools/mutation/mutants.json`: hand-picked fog, auth, QA gating,
   validation, settle, parser and poller points) on the files changed this milestone:
   `bash tools/mutation/run.sh --since <ref>`, where `<ref>` is the commit that last wrote the previous milestone's
   `docs/stats/milestone-<N-1>.md` (`git log -1 --format=%h -- docs/stats/milestone-<N-1>.md`; here and in step 9,
   `<N-1>` is the previous milestone in the order table: 8, then 8B, then 8C, then 9). Server
   mutants need `TEST_DATABASE_URL` as in step 2. Add a test for every survivor that is not equivalent, through issues
   cut one per file or area (at most about five mutants each, one checklist item per mutant: its test and its `CAUGHT`
   result; a survivor in security code, or one that needs a design decision first, gets its own issue), or mark it
   `equivalent` in the list with the reason. Fix every `STALE` mutant (its code moved): point it at the same rule, or
   remove it if the rule is gone. Add a mutant for each new rule worth guarding. Do not edit the files under test
   while it runs. If a run is cut short (Ctrl+C, a closed window), run `bash tools/mutation/run.sh --list` before any
   `git stash`, commit or branch switch: it puts the mutated file back.
   *Why:* shows which rules no test would notice breaking. The list is a sample, not a gate: survivors do not fail
   the run.
4. **Do the new tests bite?** For each test added this milestone, change the code it guards and confirm it fails.
   Look in the PR diffs for assertions that are already true before the action. *Why:* catches tests that pass
   without the behaviour.
5. **Doc comments.** CI checks that every test has a doc comment; read the new ones and check each names the
   behaviour (and the negative case).
   *Why:* a reader can tell what a failure means.
6. **Guard-hook probes.** Add a case to `tools/git/guard_main_test.sh` for each new bypass you can think of; each is
   blocked or recorded as a known limit (the known limits are in #100). A standalone probe list is not built yet,
   so the cases in that script are the list. *Why:* the main-branch guard is only as good as the cases it has been tried against.
7. **Contract drift.** Diff the golden contract fixtures against the server output and the duplicated constants
   (refresh range, space ids, name rules). *Why:* client and server keep copies that can drift apart. The golden
   fixtures in `tests/contract/` are checked by both test suites (`server/test/contract.test.ts`,
   `tests/unit/test_contract.gd`); compare by hand the copies they do not cover, or say
   in the tracking issue that you skipped it.

8. **Hygiene sweep** (about 30 minutes; decision 2026-11-09, from the designer's worry that leftovers and bloat pile
   up unnoticed). *Why:* steps 1 to 7 keep the tests honest but do not look for code, files or docs that should be
   gone. Run each check, from the repo root, in Git Bash. Where a command says "nothing is expected", any line it
   prints is a finding.
   - **Unreferenced files.** Scripts, docs and contract fixtures that no other tracked file names, and `scripts/`
     files whose file name and `class_name` nothing else uses. Tracked scenes and `project.godot` count as users.
     The commands can miss a file loaded only through a path built at runtime. A file name shared by two files
     (for example `run.sh`) is matched on its full path, so the other one does not hide it. The snapshots in
     `docs/stats/` are skipped: they are named only by the pattern `milestone-<N>.md`, and the saved map settings in
     `docs/map-settings/` are skipped too: the map workbench loads them by name. Nothing is expected:
     ```bash
     for f in $(git ls-files tools docs tests/contract | grep -E '\.(sh|py|md|json)$' | grep -vE '^docs/(stats|map-settings)/'); do b=$(basename "$f")
       [ "$(git ls-files | grep -c "/$b\$")" -gt 1 ] && p="$f" || p="$b"
       [ "$(git grep -l -F "$p" -- . ":!$f" | wc -l)" -eq 0 ] && echo "unreferenced: $f"; done
     for f in $(git ls-files 'scripts/*.gd'); do c=$(grep -oP '^class_name \K\w+' "$f")
       [ "$(git grep -l -w -E "$(basename "$f")|${c:-NO_CLASS_NAME}" -- . ":!$f" | wc -l)" -eq 0 ] && echo "unreferenced: $f"; done
     ```
   - **Stale docs.** Read the docs touched or contradicted this milestone (`AGENTS.md` commands table,
     `docs/architecture.md`, `docs/android.md`, `docs/local-run.md`, `docs/push.md`) and run a few of their commands
     and links. Each command in the `AGENTS.md` table must still run or be listed as removed. No command finds this;
     it is a read.
   - **Markers without an issue.** Nothing is expected. The filter skips only a line where a marker is followed
     by an issue number (`TODO(#123)`) or that has a `Remove when` line:
     ```bash
     git grep -niE "TODO|FIXME|HACK|XXX|temporary|workaround" -- scripts server/src tools \
       ':!tools/*/*_test.sh' | grep -viE \
       "(TODO|FIXME|HACK|XXX|temporary|workaround)[^#]{0,20}#[0-9]+|Remove when"
     ```
     Add `tests/` and `docs/` for a wider look; they are noisy because tests describe temporary folders.
   - **Stopgaps whose condition is met.** `git grep -n "Remove when" -- . ':!addons'` lists every stopgap (rule in
     `AGENTS.md`). For each, decide whether its condition now holds (a milestone or issue named there is done,
     a pinned scanner or newer Godot exists); if so it is a finding. A stopgap with no `Remove when` line is also a
     finding.
   - **Duplicated client and server logic.** List constants and rules that both sides keep:
     `git grep -nE "^(export )?const [A-Z_]+" -- scripts server/src`. For each pair (refresh bounds, name length,
     state strings, space ids) confirm a contract test reads the same golden value on both sides
     (`tests/contract/*.json`, `server/test/contract.test.ts`, `tests/unit/test_contract.gd`). A copy with no
     contract test is a finding.
   - **Tool and dependency inventory.** The pins are `.godot-version`, `.node-version`, `requirements-lint.txt`,
     `server/package.json` (and `package-lock.json`) and the Android versions in `docs/android.md`. Confirm each is
     still used and still what the docs say. Unused server dependencies: for each name under `dependencies`,
     `git grep -l "<name>" -- server/src` must print a file. Run `cd server && npm outdated` for information only;
     upgrades are not part of this step.
   - **Stale review items.** `gh issue list --label review-item --state open --limit 100`. For each, check
     whether the code it names has changed or the problem is gone (close with a comment), and whether it still
     belongs to the milestone it has.
   **What to do with each finding.** Remove it now if it is trivial (a few lines, no design choice, tests still
   pass): in a PR of its own that names the finding. Otherwise open an issue in the next milestone, titled for the
   finding, same rules as any issue. Always record every finding, and what was done with it, in the milestone's
   tracking issue, even when it was removed at once. Nothing found is also recorded ("hygiene sweep: nothing").
9. **Size and shape snapshot** (a few minutes; decision 2026-11-09, #145). On a branch cut from an up-to-date `main`
   (the script counts the files committed at HEAD), take the snapshot and commit it as `docs/stats/milestone-<N>.md`:
   `bash tools/stats/snapshot.sh --title "Milestone <N>" > docs/stats/milestone-<N>.md`. Compare it with the previous
   milestone's file (`git diff --no-index docs/stats/milestone-<N-1>.md docs/stats/milestone-<N>.md`) and explain any
   area that grew sharply, in one line each, in the tracking issue. Counts only: there is no threshold and nothing
   fails. *Why:* growth that no single PR shows becomes visible as a trend. The method (what counts, how tests are
   counted) is in the script's header. `docs/stats/milestone-2.md` is the first: the Milestone 2 close-out snapshot,
   which replaced the baseline of 2026-11-11 (in git history: commit 8d5b4f2).
10. **Pictures of the game** (a few minutes; decision 2026-12-26, #477). On Windows with Docker running, when the
    designer is not testing: `node server/scripts/pictures.ts --milestone <N>`. It saves the standard pictures into
    `docs/history/milestone-<N>/` and rewrites `docs/history/README.md`. Look at each picture for anything that is not
    the game, show the set to the designer, and commit it only after their yes (the repository is public).
    *Why:* shows how the game changed; the step 9 snapshot holds numbers only.

Then the close-out steps we already practise: triage leftover Should and review-item issues (do, move to a later
milestone, or drop, keeping their names), tick the tracking issue, and close the tracking issue and the GitHub
milestone together.

## Order and why

| # | Milestone | Main risk it retires |
|---|-----------|----------------------|
| 1 | Walking skeleton (local only) | Event simulation, per-seat views, Postgres load-per-settle, time-scaled QA, a container image that builds |
| 2 | Phone proof | Android export and push notifications |
| 3 | Units, orders and fog | Hidden information done properly; order rules; touch UI for a fogged map |
| 4 | Seats: removal and replacement | Lost devices and absent players: kicks, votes, frozen realms, replacement (doubles as recovery) |
| 5 | The real map | Map generation for 4 and 8 players |
| 6 | Raiders, combat and repair | Core enemy loop |
| 7A | Your own realm | Production, Wagons, towns and upkeep that raids can hurt |
| 7B | Raider camps | How players deal with raiders, which much of the game's feel depends on |
| 7C | Trading | Interdependence and trade |
| 8 | Sieges, holds and the final battle | The whole game can be won or lost |
| 8B | Visuals and UI | A final look and a UI that works on phone and PC |
| 8C | Sound | Music and sound effects, with sources we may use |
| 9 | First deployment | A real host, HTTPS from Godot, backups and a restore, real cost |
| 10 | Game lifecycle and community | Lobbies, countdown, admin pause, required email, public exposure |
| 10B | Tutorial | New players can learn the whole game by playing it |
| 11 | Playtest readiness | Onboarding, balance pass, operations |

*Order of work (decided 2026-12-31):* after 7A come raider camps (7B), trading (7C), a first test with other people, then
sieges (Milestone 8). When the game goes online for that test is open.

After milestone 8 the whole game is playable in a sandbox with QA time control ("a month in minutes"). Milestone 8B
gives it its final look and UI layout, and milestone 8C its sound. Milestone 10 lets real groups start games on their
own, and milestone 10B teaches new players. Milestone 11 makes outside playtests safe. **Nothing is hosted until
Milestone 9**, and that milestone can be pulled earlier if you want someone else to play sooner (decided 2026-10-31: no
paid hosting before it is needed).

---

## Milestone 1 – Walking skeleton

**Slice.** Two accounts in a sandbox game on a tiny fixed map send each other a message carried by a bearer. The
message arrives only when the bearer reaches the other hold, and a third party's view never contains it. A tester
can pause, speed up and advance time. Everything runs on your PC: the server and a Postgres database in Docker.
It is ugly on purpose.

**Risks retired.** Architecture risks 1 and 5: lazy event simulation, per-seat filtered views, Postgres
load-per-settle, and time-scaled testing. The real-host risk is deliberately left for Milestone 9.

**Design questions to answer first.** None. The map is a fixed hand-built graph and all numbers are placeholders.

**Tasks.**
1. *Must* – Server scaffold: TypeScript, Fastify, `pg`, migrations, env config, `/health`, error shape, request
   logging with redaction, CI job with a Postgres service container.
2. *Must* – Accounts: register, token auth (hashed), simple first-run in the client. There is no recovery or email in
   this milestone or any before milestone 10 (accepted: a lost device loses the account). *Should* – an admin command that
   re-issues a device secret for a named account (same token pattern as the QA API); kick and replacement in milestone 4
   is the player-facing way back.
3. *Must* – World core: `GameClock` with pause and speed, per-game config snapshot, seeded RNG, event queue in
   Postgres, settle loop under a per-game advisory lock, deterministic given seed and events.
4. *Must* – Bearer and message delivery: a bearer unit moves hop by hop over a hand-built graph, delivery is an
   event, and the message body is hidden until `delivered_at`.
5. *Must* – Per-seat view endpoint with a revision number and the filter: another seat's bearer is not in your view
   unless it is inside your vision.
6. *Must* – Sandbox games and the QA API plus command-line tool: create a sandbox game, pause, set speed,
   advance, view as a seat, deliver a bearer now. The routes exist only when enabled by environment variable and
   need a token. Security review required.
7. *Must* – Godot client shell: server-clock offset, `ApiClient` with one result type, view poller (one request in
   flight, late answers dropped), map with nodes and an animated bearer, compose and send a message, inbox.
8. *Must* – Local run: a documented way to run the server and Postgres on your PC (Docker Compose or equivalent), with `AGENTS.md` commands updated. *Should* – the server container image builds in CI and passes a `/health` smoke test (free, and it keeps the later deploy from being a surprise).
9. *Should* – Headless end-to-end script: two clients, send and receive, run on the QA clock.
10. *Should* – Record measurements of how often the database is touched per simulated month (input for pricing
    a managed database later).
11. *Should* – A local `pg_dump` and restore drill against the local database, so the backup scripts exist before they matter.

**You click through.** Start the server locally. Register two accounts in two client windows. Create a sandbox
game with the QA tool. Send a message from A to B and watch the bearer move. Confirm B sees nothing until it
arrives. Speed time up and see it arrive. View as a third seat and confirm the message and bearer are not there.


**Out of scope.** Any hosting or payment, real map, units other than the bearer, orders, combat, economy, push, Android,
lobbies, email, account recovery of any kind.

---

## Milestone 2 – Phone proof

**Slice.** The client runs as an Android build on your phone against the server on your PC, and a delivered message
makes the phone buzz when the app is closed.

**Risks retired.** Architecture risks 3 and 4.

**Design questions first.** None. (iOS is out until a Mac and iPhone are available.)

**Open technical point.** The phone has to reach your PC. Over home wifi that means plain HTTP, which Android restricts
in release builds. The first task decides between allowing cleartext in a debug build only, and a free HTTPS tunnel
to the local server (availability and terms to be checked then). Either way nothing is hosted or paid for. HTTPS
from Godot on a real host is proven in Milestone 9.

**Tasks.**
1. *Must* – Android export pipeline from Windows with the server URL baked in, a signing key kept out of the repo,
   the `--check-server` verification on the device, and the phone-to-PC connection decision above.
2. *Must* – Push spike decision and implementation: pick the Godot Android plugin and Firebase Cloud Messaging
   setup, store device tokens per account, send a push when a message is delivered. The text reveals only what
   the seat may know.
3. *Should* – Per-device notification on/off setting. *Should* – retry and clean up invalid tokens.
4. *Should* – A phone-sized layout pass on the skeleton screens.
5. *Later* – iOS.

**You click through.** Start the local server. Install the build on your phone. Sign in. Close the app. Trigger a delivery from the QA
tool. The phone buzzes, and tapping it opens the inbox.

---

## Milestone 3 – Units, orders and fog

**Slice.** Soldiers, Scouts and Builders exist and move. You order a unit through a bearer, newer orders replace
older ones, and each player sees only what they should: terrain and infrastructure always, allies inside vision,
enemies only at full intel.

**Risks retired.** Hidden information done properly (every rule in the information-model table gets a test) and a
usable touch UI on a fogged map.

**Design questions first.** The vision range (placeholder config until decided). Whether bearers are visible to
enemies' fog (currently decided: allies in vision only).

**Tasks (outline).**
1. *Must* – Unit model and movement over the graph with per-hop timing from terrain and road condition.
2. *Must* – Orders: send through a bearer, newest send time wins per unit, a destroyed bearer's order is lost.
3. *Must* – Vision for allies and Scout intel (rising, draining) for enemies; the per-seat view includes the full
   destination of allied units in vision.
4. *Must* – One test per hidden-information rule: the secret field is absent from another seat's view.
5. *Must* – QA: spawn and remove a unit, apply an order instantly, reveal-all view, set intel.
6. *Must* – Client: select a unit, pick a destination, fog rendering, a fixed small map (still hand-built).
7. *Should* – QA checkpoints (save and restore a named snapshot). *Should* – scenario fixtures as JSON.
8. *Later* – Godot QA debug panel.

**You click through.** Spawn a Scout and an enemy marker, order the Scout, watch intel build and reveal the marker.
View as a second seat to confirm the marker is hidden. Send two orders to one unit, deliver the second first, and
confirm the older one is ignored.

---

## Milestone 4 – Seats: removal and replacement

**Slice.** A player who loses their device, or goes quiet, can be removed and replaced. Allies vote to kick, or the
N-day inactivity timer fires; the realm freezes (units keep acting on their own, and every system that exists by then
keeps running); a new account joins the running game with an invite code and takes over the seat with its full inbox.
Until email sign-up arrives (milestone 10) this is the player-facing way back into a game after a lost device: register a
new profile, have allies kick the old one, and take its place.

**Design questions (answered 2026-12-11).** N defaults to 3 days (config). The target of a vote gets an in-game notice
only, seen the next time they open the game; no push. A vote is instant, and a vote short of a majority expires after
a config time. Replacements join with the running game's invite code, which only the host can see; the public listing
of frozen seats waits for public games (#305, milestone 10). OQ-22, the replacement bonus, stays undecided: no bonus is
built until it is answered.

**Tasks.**
1. *Must* – Track, per seat, when its account last opened that game; kick an account automatically after N days of
   that game's time (config); record it in the event log; remember kicked accounts per game so they cannot rejoin.
2. *Must* – Ally vote: any member can start a vote against another; a majority of the other players that
   currently have a player (and at least 2 yes votes) kicks immediately (frozen seats neither vote nor count); a vote
   short of that expires
   after a config time, and a new one can then be started; the target gets an in-game notice, no push.
3. *Must* – Frozen seat: no orders are accepted for it, its units still act on their own, and it can still be a
   siege target (when sieges exist).
4. *Must* – Invite code for a running game, visible only to the host (the public listing of frozen seats waits for
   public games, #305), and a claim-a-frozen-seat flow: the replacement inherits the realm, the
   map knowledge and the full message history. When the host's seat freezes, the host role and the code pass to another
   seat that has a player (which seat: settled in #302).
5. *Must* – QA: force a kick, set when a seat's account last opened the game, list frozen seats.
6. *Should* – Client screens for starting and answering a vote, and for claiming a seat. (No push for a vote: dropped
   2026-12-11.)
7. *Later* – the replacement bonus (OQ-22), once decided.

**You click through.** In a sandbox game with four seats, set when one seat's account last opened the game back past N days and watch it
get kicked and its realm freeze. Start a vote against another seat and watch a majority kick it. Register a new
profile, join with the code, and confirm the realm and the old inbox are yours. Confirm the kicked account cannot
rejoin.

**Out of scope.** Creating public or invite games, the pre-start countdown, auto-start timer, admin pause, email.

---

## Milestone 5 – The real map

**Slice.** A game generates a full three-ring map for 4 or 8 players from a seed: capital and market at the centre,
player domains with holds, towns and roads to the capital and edge, and rougher terrain further out.

**Risks retired.** Architecture risk 6, plus map performance on a phone.

**Design questions (answered 2026-12-14; see `docs/design.md`).** The King's land is a safe zone only for now
(OQ-01, partly answered): nothing hostile spawns there and its roads are never damaged; no NPC units yet. Each domain
has 2 towns (config), map locations only until the economy. Terrain is open, rough (Forest or Hills) or impassable
(Mountains, River or Lake; units cannot enter); the subtypes of a type differ only in look. Each hold has roads to the
capital, the map edge and each of its towns, and a road makes any hex passable. Each seat starts with a Scout, a
Soldier and a Builder near its hold (config). The hold spacing, the capital's size and the
outer ring's width are set for each game size, 4 or 8 players (config, tuned in #350, #364 and #605). The fixed 9-space map leaves every
game, the sandbox and `dev.sh`; tests may keep small hand-made maps as fixtures that no game can use. `dev.sh`
always creates a 4-seat game and opens windows for 1 to 3 players.

**Still open.** Random starting buildings beyond the hold and the 2 towns (OQ-26): a question for later, not
planned in 7A. One farm each was decided on 2026-12-23 but is not built yet (#506); the generator (#333) builds none.

**Tasks.** Suggested order: DOC1, then T1, then T2 and T3 (both build on T1's map shape), then T4.
1. *Must* – M5-DOC1: record the design answers (docs only; first) (#332).
2. *Must* – M5-T1-M1: deterministic map generator for 4 to 12 players (#333; now 4 or 8, #350).
3. *Must* – M5-T2-M1: game creation uses the generator; the fixed map leaves games and `dev.sh` (#334).
4. *Must* – M5-T3-M1: the client draws generated maps, with pan and zoom (#335).
5. *Must* – M5-T5-M1: map workbench and tuning rounds, `docs/map-tuning.md` (#344; replaces the QA map preview, #336).
6. *Must* – M5-T8-M1: map tuning round 1, separate layouts for 4 and 8 players (#350).
7. *Must* – M5-T8-M2: map tuning round 2, ring road and river widths (#356).
8. *Must* – M5-T8-M3: map tuning round 3, scaling terrain, rivers through the capital and short bridges (#358).
9. *Must* – M5-T8-M4: map tuning round 4, roads and starting units no longer cut rivers, a fuller outer ring and capitals of matching size (#364).
10. Moved here at the Milestone 4 close-out: movement display (#233), one-step phone test setup (#231) and a contract
    test for the vote freeze reason (#328). Done already: #293, #247.
11. *Must* – M5-T7-M1: forest clumps, rivers, lakes and mountain ranges (#346).
12. *Later* (no issue) – map variety, not decided. Terrain limiting buildings was decided on 2026-12-23
    (`docs/resource-outline.md`) and comes with Milestone 7A.

**You click through.** Create sandbox games for 4 and 8 players. Confirm every domain has roads to the capital,
the edge and its own towns, the outer ring is rougher, each seat starts with a Scout, a Soldier and a Builder, and the
map pans and zooms smoothly on the phone.

**Out of scope.** Raiders and NPC patrols (Milestone 6), the economy and what towns do (Milestone 7A), lobbies and
host-created games (Milestone 10), terrain limiting buildings (Milestone 7A).

---

## Milestone 6 – Raiders, combat and repair

**Slice.** Raiders appear where scouting and patrols are missing, stay put, raid adjacent spaces, can be found by
Scouts and killed by Soldiers, a raided road loses nearly all of its speed-up, and Builders repair it. Bearers, Wagons and
Builders are destroyed under the non-combatant rules.

**Design questions (answered 2026-12-24; see MH-06, MH-10, MH-15 and MH-16 in `docs/design.md`).** Raiders stay put
and damage roads only. The enemy pool is set aside (OQ-28). All numbers are config. MH-06 and MH-16 also list
assumptions the designer has not decided.

**Tasks (outline).** *Must* – raider spawn, lifetime and daily raids on roads; patrol aura and protection with full
intel; time-based combat with dice per unit; damage and once-a-day healing; Builder repair and respawn; bearer
destruction and replacement; *Must* – QA: force a raider, force a fight; *Should* – combat log in the event history;
*Later* – raider movement (OQ-29).

**You click through.** Force a raider, find it with a Scout, send a Soldier, watch the fight resolve over time.
Watch a raid take away nearly all of a road's speed-up so a bearer is slower, then repair it.

---

## Milestone 7A – Your own realm

**Slice.** A player's own realm works: buildings and towns produce and refine goods, Wagons carry them to the hold,
raids hurt that, and goods pay for training and upkeep. Raider camps come in Milestone 7B and trading in Milestone 7C.

**Design questions (answered 2026-12-27; see #501, `docs/design.md` MH-25 and `docs/resource-outline.md`).** Outer
towns are claimed with a supply Wagon; towns refine, have stores without a limit and supply the hold; raids hit towns,
buildings and build sites and take a portion of what they store; an unpaid upkeep disbands one unit at once. All costs,
amounts, rates, caps, intervals and the stolen portion are placeholders in the ruleset config.

Sending a supply Wagon from the hold needs no bearer (designer, 2026-12-27).

**Still open.** Each task issue lists what to ask the designer before building it. Random starting buildings (OQ-26) are
undecided, and no task here adds any.

**Tasks.** #501 comes first. Then the visual style (#391, before any new screen) and the map tasks can run side by side,
and the economy tasks follow in the order below; #508 needs only #502. Never run two map generator issues together;
#506 changes the generator too.

1. *Must* – M7-DOC1: record the design answers and split Milestone 7 (docs only; first) (#501).
2. *Must* – M7: choose the visual style and build one shared theme, with the designer in rounds (#391).

Map, one at a time:

3. Done – M7-T1-M1: fair town placement and the best of many maps (#394).
4. *Must* – M7-T1-M2: keep at least 2 spaces between towns (#445).
5. *Must* – M7-T1-M3: towns never sit on the main road (#446).
6. *Must* – M7-T1-M4: outer towns lie closer to the hold and the main road (#474).
7. *Must* – M7-T2-M1: deposits of stone, ore and gold on the map (#395); M7-T2-M2: tuned, with timber and fish spots (#525); M7-T2-M3: a wider outer ring (#605, in Balance and tuning). Follows the map rules under "Fair maps" in `docs/architecture.md`.

Economy:

8. *Must* – M7-T3-M1: supplies at the hold, with caps and a starting stock (#502).
9. *Must* – M7-T4-M1: Wagons carry goods and can be lost (#503).
10. *Must* – M7-T5-M1: towns store and refine goods and supply the hold (#504).
11. *Must* – M7-T6-M1: claim an outer town with a supply Wagon (#505).
12. *Must* – M7-T7-M1: build sites and resource buildings, with a starting farm (#506).
13. *Must* – M7-T8-M1: raids damage and rob towns, buildings and build sites (#507).
14. *Must* – M7-T9-M1: train Scouts and Soldiers at the hold (#508).
15. *Must* – M7-T10-M1: upkeep, disbanding and healing (#509).

Shoulds, only on the designer's word: the invite key in `dev.sh up` (#494), a QA command that wounds or destroys a unit
(#489), queued orders and messages (#496), a road between every pair of neighbouring capital spaces (#486), town names
(#457) and the nearest town or hold for each fight (#458).

**You click through.** Claim an outer town with a supply Wagon. Build a farm and watch its grain become food in a town
and reach the hold. Lose a Wagon to a raider, and have a building raided. Train a Soldier, then let upkeep fail and
watch a unit disband.

**Out of scope.** The market, recurring trades, special buildings and advanced goods (Milestone 7C); raider camps
(Milestone 7B); the hold's food store and sieges (Milestone 8); enemy warriors (first with the raider camps in
Milestone 7B); final numbers.

---

## Milestone 7B – Raider camps

**Slice.** Raider camps (MH-06) come into the game, and players have to work together against them.

**Design questions (answered 2026-12-31; see #571 and `docs/design.md` MH-06, MH-15 and MH-16).** All numbers are
config placeholders, to be tuned by playing. None of the rules is built yet. MH-06, MH-16 and OQ-25 also list
assumptions the designer has not decided.

**Still open.** How raiders move (OQ-29). Each task issue lists what to ask the designer before building it.

**Tasks (#570).** Camps moved here from Milestone 8 (decided 2026-12-31).

1. *Must* – M7B-DOC1: record the camp and combat decisions (docs only; first) (#571).
2. *Must* – M7B-T1-M1: new fight rules, attack penalties and a bonus for fighting together (#572).
3. *Must* – M7B-T2-M1: camps form, grow and leave ruins (#573).
4. *Must* – M7B-T3-M1: see scouted camps on the map (#574).
5. *Must* – M7B-T4-M1: fight and destroy a camp (#575).
6. *Must* – M7B-T5-M1: warriors march out and occupy towns (#576).
7. *Must* – M7B-T6-M1: a letter can carry a place on the map (#577).

Order: #571 first. #572 and #577 need only that. #573 also waits for #507. #574 comes after #573, #575 after #572 and
#573, and #576 after #575, #505 and #507.

Marching warriors can destroy a hold (decided 2026-12-31, MH-18), built with hold destruction in Milestone 8. Until then
the warriors of #576 go around holds.

**You click through.** Scout a camp and send its place to an ally in a letter. Attack it alone and lose, then together
and win, and see the ruins. Leave another camp alone until its warriors march, find a town occupied, and free it.

**Out of scope.** Trading (Milestone 7C); sieges and holds under attack (Milestone 8); armies and timed orders (OQ-25);
rewards for destroying a camp; letters with their own bearers; final numbers.

---

## Milestone 7C – Trading

**Slice.** Players trade through the market with bearers and Wagons, including recurring trades, and one player in four
makes each advanced good.

**Design questions first.**
- Whether weapons are a one-time or a lasting cost (OQ-17).
- Where special buildings stand and how they get their goods (OQ-09).
- Whether gold buys off-map goods at the market (OQ-07).
- How the market shows distance (OQ-20).
- Whether the empty side of a one-sided offer sends a Wagon (OQ-20).

Also still open: what a bearer does when the offer is gone (OQ-20). Already decided (2026-12-27): each player is dealt
one special building at random at the start, with no other bonus for now, and each round of a recurring trade runs once
a day from when it was accepted and is skipped if a side is short. Decided 2026-12-31: trade stays at the market, with no
haggling by letter and no sending goods to a chosen player for now, and a market offer may be one-sided: only giving,
or only asking.

**Tasks (outline; issues are cut once the questions are answered).** The visual style (#391) comes before any new
screen. *Must* – market offers, accept by bearer and cancellation, with trade Wagons (MH-20, MH-22); *Must* – recurring
trades; *Must* – special buildings and advanced goods; *Should* – market page polish.

**You click through.** Two realms with different starts trade a resource, watch the Wagons travel, break a road and see
the trade slow. Set up a recurring trade and see a round skipped when one side is short. Make an advanced good in a
special building.

**Out of scope.** Sieges, the hold's food store and the final battle (Milestone 8); final numbers.

---

## Milestone 8 – Sieges, holds and the final battle

**Slice.** The whole game can be won or lost in a sandbox: sieges arrive unannounced on the road
to a random target, holds bolster defenders, a destroyed hold ends the game, and the final battle teleports the
gathered Soldiers at the known time.

**Design questions first.** OQ-18 (hold details), OQ-14 (siege shifts), OQ-28 (whether the enemy pool returns, and if
not what scales sieges and the final battle) and OQ-02 (other win and loss conditions). What enemy warriors do outside a
siege was settled with the raider camps (2026-12-31, MH-06 and MH-15), and they are first built in Milestone 7B.

**Tasks (outline).** *Must* – siege and final battle scaling (enemy pool undecided, OQ-28); siege schedule, target and
warriors; hold benefits and food store; hold destruction (also by marching camp warriors,
which go around holds until then, MH-18); final battle and results; *Must* – QA: force a siege, jump
to the final battle; *Should* – a results summary screen; *Later* – extra loss conditions.

**You click through.** Run a whole sandbox game at high speed, once winning and once losing.

---

## Milestone 8B – Visuals and UI

**Slice.** The whole game, by then playable in a sandbox, gets its final look and a UI laid out for phone and PC.

**Tasks (outline).** *Must* – review every screen with the designer and decide where UI items belong; *Must* – phone and
PC layout; *Must* – final map, unit and icon art in the style chosen in #391; *Must* – settings screen (#527); *Later* –
animation. The designer's wishes for the look, in their own words, with what was tried and dropped, are in
`docs/style.md`: start there.

**You click through.** Every screen on the phone and the PC.

---

## Milestone 8C – Sound

**Slice.** The game has music and sound effects, with volume controls.

**Design questions first.** What should the game sound like?

**Tasks.** Music, sound effects, volume controls, and where the sounds come from, including their licences. The task
issues are written when the milestone starts, after the designer has answered the question above. It does not hold up
Milestone 9 if hosting is wanted earlier.

**You click through.** Hear the music and the sound effects on the phone and the PC, and change the volume.

---

## Milestone 9 – First deployment

**Slice.** The server and its Postgres database run on a real always-on host, reachable over HTTPS from a real
client, with backups that have been restored once. This is the first time anything is paid for.

**Trigger.** Do this when you want anyone other than yourself to play, or earlier if you ask. It needs no new game
features, so it can be moved before any other milestone.

**Risks retired.** Architecture risk 2: a real host, HTTPS from Godot, Postgres on that host, and a restore.

**Design questions first.** None. First step is to check the host's current official pricing and terms and record the
real monthly cost (estimate about $13 to $14 a month on Fly with Postgres in a container).

**Tasks (outline).** *Must* – host account setup walkthrough, app plus Postgres container with a volume, HTTPS,
the `--check-server` check from a built client, real client IP in logs and a forged-header test, persistence check
across restart and redeploy; *Must* – nightly `pg_dump` to storage off the host and a restore drill; *Must* – an
uptime check; *Should* – deploy script with the git hash as build label, and a scripted teardown to stop billing;
*Later* – managed Postgres if measured usage justifies it.

**You click through.** Create a sandbox game on the hosted server from your PC, send a message, restart the app on the
host and confirm the game survived, then restore a backup into a scratch database.

---

## Milestone 10 – Game lifecycle and community

**Slice.** Real groups create public or invite-only games, a pre-start countdown gives everyone a fair start, and admins
can pause a game after an outage. (Kicks, votes and replacement were moved to milestone 4.)

**Design questions first.** OQ-23 (lobby timer details and countdown length).

**Tasks (outline).** *Must* – lobbies (public and invite), minimum 4, auto-start timer, countdown; *Must* – admin pause and resume with player notice;
*Must* – email required at sign-up with one-time sign-in links for new devices, a mailer interface (console in
development), a real email provider and sending domain chosen after checking current pricing, and a prompt for earlier
accounts to add an email; rate limits, caps and a `/security-review` of the public surface; *Should* – push for
pause notices; *Later* – SG-04 scheduled start dates.

**You click through.** Create a public and an invite game, start with 4 accounts, watch the countdown, pause the game and
see the notice, then sign up a new account with an email and sign in on a second device through the link.

---

## Milestone 10B – Tutorial

**Slice.** A new player learns the whole game from short playable scenarios with time sped up.

**Design questions first.** Is the tutorial required before a first real game, or optional? Must it work offline (much
more work, because the rules run on the server)? Which scenarios, in what order, and can they be replayed? Are videos or
a written rulebook wanted as well?

**Tasks.** Outline in #397; the task issues are written when the milestone starts.

**You click through.** Every scenario, on the phone and the PC.

---

## Milestone 11 – Playtest readiness

**Slice.** An outside group can play a real game safely.

**Tasks (outline).** *Must* – onboarding; first balance pass on config, so that outside players do not get placeholder
numbers; client version check and forced update; automated nightly backups with a monitored restore drill; uptime check;
a playtest runbook and tester instructions; *Should* – notification preferences; log search; *Later* – managed database
if the measured cost justifies it.

---

## Balance and tuning (always open)

A GitHub milestone outside the order above, for number changes (travel times, costs, upkeep, raid strength) and map
tuning rounds. It takes no bugs and no missing features. It has no number, never blocks another milestone and is never
closed, and the milestone close-out does not apply to it. The designer picks from it when they like.

---

## Later and stretch (not scheduled)

Yearly council (WL-01), diplomats (WL-02), random events (WL-03), difficulty scaling (WL-07), layered asymmetry (WL-08), cavalry
(SG-01), magic (SG-02), scheduled starts (SG-04), 12-player games (SG-05), QA debug panel in the client, bots (stretch goal, very low
priority), iOS. (WL-04 to WL-06 were partly
replaced or taken up by the resource outline and belong to Milestones 7A and 7C.)

## Rules for implementation sessions

- Read `AGENTS.md`, then the issue; do the Musts and stop.
- Tests with every change. Typed GDScript and TypeScript. Lint and tests green before a PR is done.
- Open a PR from a feature branch with `Closes #N`. Never push to `main`.
- Get the PR reviewed against the issue's Must, Should and Out-of-scope lists. Fix findings in the same PR and note
  the review in the PR body. Security-sensitive PRs also get `/security-review`.
- Update `docs/design.md` or `docs/architecture.md` when a decision changes.
