# Architecture – Co-op Siege Game (working title)

Last updated: 2026-12-24 | Status: draft for approval (step 2). Design rules live in `docs/design.md`; this
document only covers how to build them. Feature IDs (MH-, WL-, OQ-) refer to that document.

**Reading guide.** Each decision below is marked **one-way** (expensive to change once built on) or
**two-way** (cheap to change later). The one-way ones are where review effort belongs.

## 1. What this game demands of the architecture

These requirements come from `docs/design.md`, not from any earlier project.

1. **A shared world that keeps running with nobody online.** Raiders spawn, bearers arrive, fights resolve and
   a hold can fall at 3 a.m. (Continuous real time, decided 2026-10-31.)
2. **Hidden information is the core mechanic.** Each player sees a different world (fog, vision, intel,
   hidden stockpiles, hidden siege schedule). A single leaked field breaks the game.
3. **Slow cadence, long duration.** Events happen over minutes to hours. A game lasts about a month, so losing
   state or corrupting the world is catastrophic, and a one-hour outage must not change who wins.
4. **Small scale.** 4 or 8 players per game, probably few games at a time. Throughput is irrelevant;
   correctness, fairness and testability are what matter.
5. **Things in flight can change.** A bearer's route can be damaged or blocked by a raider after it left, so
   a delivery time cannot be fixed at send time.
6. **Seat is not account.** Players can be kicked and replaced (MH-13), and the replacement inherits the realm.
7. **Tunable numbers.** Nearly every number is config, set at playtest (decided 2026-10-31).
8. **Mobile, Android first** (no iPhone or Mac available): the app is closed most of the day, so
   out-of-app notification is how urgent news reaches a player (WL-10).

## 2. Decision summary

| # | Decision | Recommendation | Reversibility |
|---|----------|----------------|---------------|
| A1 | Authority model | Server-authoritative; clients send commands and render a server-built view | One-way |
| A2 | Simulation style | Event-driven over a graph of spaces, lazily caught up to "now", deterministic from stored state | One-way |
| A3 | Game clock | A `GameClock` abstraction (wall time plus pause and speed), never raw `Date.now()` in rules | One-way |
| A4 | Per-game config | Rules/config snapshot stored on each game at creation | One-way |
| B1 | Persistence | Postgres only, behind a storage interface; the world is loaded per settle, not cached; local Docker for development, a container beside the app on the cloud host for real games, a managed service later (see B1) | Two-way (if the interface is kept) |
| C1 | Timed messages | A bearer is a unit in the simulation that carries the message; delivery is an event | One-way |
| C2 | Order precedence | Newest send time wins per target unit; a stale arriving order is ignored | One-way |
| D1 | Identity | Account (device-bound secret; no recovery until email sign-up in milestone 10) separate from Seat (realm) | One-way |
| E1 | Hosting | One always-on container with a persistent volume on a managed host | Two-way |
| E2 | Phone to PC before hosting | Plain HTTP on the home network, debug builds only; cleartext allowed by the Android debug build type, never release; LAN binding is a setting | Two-way |
| F1 | Client updates | HTTPS, per-player filtered snapshot with a revision, foreground polling, push for out-of-app | Two-way, except the view contract |
| F2 | Commands | HTTPS POST with a client-generated idempotency key | One-way |
| G1 | Server stack | TypeScript on Node, Fastify, `pg` (node-postgres), `node --test` | Two-way |

## 3. Server authority and simulation

### A1. Server authoritative (one-way)

**Recommendation.** The client is a renderer and command sender. It never computes anything that depends on
hidden state, never sees hidden state, and never decides an outcome. The list of things the server owns is
in `docs/design.md`, "Information model and server authority".

**Why.** Fog of war is the game. A client that is sent an unscouted enemy position, another player's stockpile
or the siege schedule can leak it to a cheater or to a debugger. Rejected alternative: client-side
simulation with server validation, which cannot work because the client would need the hidden state to simulate.

**Consequence.** The API is built around *views*: the server computes, per player, exactly what they may know
(see F1), and nothing else is serialized.

### A2. Event-driven simulation on a graph, caught up lazily (one-way)

**Map.** Spaces are hex cells in a grid of same-size hexagons, each with up to 6 neighbours (the ones sharing a side;
spaces on the map's outer edge have fewer). They form a graph: edges are movement links between those neighbours, all
of equal length, and roads and road condition are edge attributes (decided 2026-11-29).
Movement means hopping edges. "Position" is derived from the current edge, departure time and arrival time. No
continuous 2D physics.

**Events.** The world is state plus a time-ordered queue of events: unit arrives at a space, combat interval
elapses, raider spawns or expires, intel level crosses a threshold, upkeep and production tick, recurring
trade fires, bearer delivers, siege spawns, inactivity timer fires. Processing an event may schedule more.

**Catch-up.** Before any read or write, the server settles every event with a timestamp at or before "now"
(per game, serially). A timer also wakes the process for the next event so notifications and hold
destruction do not wait for someone to open the app. Correctness never depends on the timer: if it is late, the
next request settles the backlog in timestamp order. A server that was down leaves no backlog of that time (A3).

**Determinism.** One random generator per game for the rules; its secret key and the number of draws made are
persisted. Same state, same events and same key give the same outcome. This makes bugs reproducible and a 30-day
game testable in milliseconds. Combat rolls come from this generator when their event runs, in event order, never
from request order.

**As built (#340, the rules' own secret).** Players can work out the map seed from the terrain, so the rules do not
draw from it (designer, 2026-12-25).

- Draw n is the first 32 bits of HMAC-SHA256(key, n) (`server/src/world/rules-rng.ts`). The key is 32 random bytes per
  game, in `game_rng_keys`; `games.rng_counter` is the number of draws made.
- The map seed fixes only the map, also for a sandbox game made with `--seed`. Only tests can fix the key, through
  `createGame`; no route can.
- Neither is in any view or QA answer. The key has its own table because a database error about a `games` row quotes
  the whole row. A person who can read the database can still predict draws.
- A failed settle keeps neither its draws nor its count, so the retry draws the same numbers.
- **Rule for commands that draw** (#415, #416): a command makes every refusal before its first draw, and never lets a
  refusal depend on a draw. A refused command is rolled back with its count, so the next draw gives the same numbers:
  a refusal that showed anything about them would tell the player the next draw for free.
- The map generator keeps its own seeded generator (`rng.ts`, mulberry32), so maps do not change.

**As built (#415, raiders).** `server/src/world/enemies.ts`; rules in `docs/design.md` MH-06.

- One `enemies` table for every enemy (designer, 2026-12-25): `kind` (`raider`; warriors join when camps march,
  #576), `space`,
  `appeared_at`, `leaves_at`. Ids are random and not drawn from the rules generator. One raider to a space.
- A `raider_batch` event, first queued at creation and then by itself, places one raider per seat
  (`raiders_per_player_per_batch`) every `raider_batch_hours`. Each takes one draw: an open space, in map order. A
  `raider_leave` event removes it after `raider_stay_hours`. A leaving adds to nothing.
- Open: a unit can enter it, a seat's hold has a way to it, outside the King's land, not any seat's hold (#419), no raider, and not covered (one
  seat's standing Soldier within 1 and that seat's full intel).
- A seat is sent an enemy as `id` and `space`, where the space is in its vision and at its full intel; #416 adds fights.
- The revision moves at every batch, also an empty one, and `raider_stay_hours` must be a multiple of
  `raider_batch_hours`, so a leaving falls on a batch time. The revision then says nothing about hidden raiders. The
  exception is a raider placed by QA in a sandbox game: it appears, is removed and leaves off the batch times.
- QA `spawn ... enemy` ignores cover but refuses the King's land, a hold, ground no unit can enter and a space with a raider.
  `remove` also cancels the leaving. `POST /qa/games` takes `raiders: false` (CLI `--no-raiders`); only a sandbox game
  can have random raiders off. A hand-made test map has them off unless a test asks.

**As built (#573, raider camps and ruins).** `server/src/world/camps.ts`, migration 0042, ruleset version 35 (so games
made before cannot be loaded); rules in `docs/design.md` MH-06.

- One `camps` table for camps and ruins: `space`, `trolls`, `warriors`, `ruined`. Ids are random. No view, reveal, push
  or fight report reads it, and no player command depends on it.
- Everything happens inside the `raider_batch` event, so there is no new event time and the revision moves only when it
  did before. After the batch's raiders are placed and their fights started, the camps due are formed. How many are due
  follows from the game time alone (`campsDue`): one every `camp_interval_hours` per `camp_interval_players` seats.
- A camp takes a raider's place: the raider and its queued raids and leaving are deleted. It must be in no fight, on no
  space any seat has at full intel, and where a camp may form: not in `raiderBan`, farther than `camp_range_hexes` (straight
  line) from every hold, owned town and camp, and than `ruin_range_hexes` from ruins. One weighted draw, rough ground
  `camp_rough_weight`.
- A pick within range of a camp or ruins is redirected with one more draw to an open space outside every range, or
  dropped when there is none. Near a camp it also gives a unit to the nearest camp with room (a draw only for a tie),
  a troll while it has fewer than `camp_trolls`, up to `camp_max_units`. With no camp or ruins the draws are the same as
  before.
- QA, sandbox games only: `GET` and `POST /qa/games/:id/camps` and `POST /qa/games/:id/camps/:camp/ruin` (CLI `camps`,
  `camp`, `ruin`). A QA camp keeps the same distances and is refused on a raider; a QA raider is refused within range of
  a camp or ruins. Making and ruining are logged events, and like other QA actions move the revision when run.
- Players can still infer a camp from where raiders no longer appear, or from a raid that does not happen (accepted by
  the designer, 2026-12-31).

**As built (#416, fights).** `server/src/world/combat.ts`; rules in `docs/design.md` MH-16.

- A fight is a `fights` row (game, space). Who is in it is not stored: the Soldiers and the raider in that space.
  `syncFights` ends fights that lost a side, starts one where a raider and a Soldier share a space the Soldier's own
  seat has at full intel, holds moving Soldiers there and releases those whose fight is over. It runs after a unit
  appears, moves, stops or is removed, after a raider appears or is removed, and when intel is set or becomes full.
  Anything new that does one of these must call it.
- A held Soldier has no travel columns; `units.held_destination` is where it goes next, and `held_next`,
  `held_done_ms` and `held_left_ms` keep the step it was on, which resumes after the fight (#419). An order to a
  fighting Soldier changes the destination and clears the step, so it starts over (designer, 2026-12-25).
- A `fight_round` event every `fight_round_hours` from the start: each Soldier rolls (in seat, id order), then the
  raider, then the Soldier it hit is drawn, then damage is applied. No command draws.
- What applies to the dice (#572, ruleset version 34) is `server/src/world/fight-rules.ts`, used by the rounds, the view
  and the combat log: the attacker's penalties (`attack_rough_penalty_percent`, `attack_town_penalty_percent`,
  `attack_hold_penalty_percent`) and `shared_fight_bonus_percent` for every Soldier while two or more seats' Soldiers are
  there, counted each round. A penalty takes a hit chance to 0 at the lowest.
- `fights.attacker` (`soldiers` or `enemies`, migration 0041) is set when the fight starts and never changes. A raid that
  runs into a patrol makes it `enemies`. Otherwise it is who came into the space last: `units.arrived_at` against
  `enemies.appeared_at`, the Soldiers on a tie.
- `units.damage` and `enemies.damage` hold lost health; full health and hit chances are ruleset numbers (version 16).
  Destroyed Soldiers go to `losses` (seat, unit, kind, space, time), which only that seat is sent.
- A wounded or fighting Soldier is left out of the raider batch's patrols. A fighting raider outlasts its stay and
  leaves when the fight ends.
- Wounded Soldiers heal at upkeep ("As built (#509)" below).
- View: a raider is sent where the space is in vision and either at full intel or in a running fight (then with
  `health` and `fighting`). Soldier entries carry `health`, `fighting` and `heldDestination`; `losses` is the seat's own.
  `fights` (#572) lists the running fights in the seat's vision, those whose raider it is sent with `fighting`, as
  `{space, attacker, penalties: [{kind, points}], bonus}`: `kind` is `rough`, `town` or `hold`, and `points` and `bonus`
  are die points (1 is 10%).
- Client (#572): `FightModifiers` parses those fields from the view (`GameView.fights`, by space) and from each round of
  the combat log, and words them. A tap on a fight space, not one that chooses a destination, opens `FightStrip` over
  the map, above the Wagon, repair and building strips; `FightsPanel` puts the same words under each round. In the strip,
  a player with no Soldier in the fight reads "Soldiers" instead of "Your side".
- Accepted (designer, 2026-12-25): rounds fall off the batch times and raise the revision, so a player could guess
  that a fight runs somewhere, not where or whose. This qualifies what "As built (#415)" says of the revision.

**As built (#418, raids).** `server/src/world/raids.ts`; rules in `docs/design.md` MH-06 and MH-15.

- A new raider queues one `raider_raid` event every `raid_interval_hours` (ruleset version 17, a multiple of
  `raider_batch_hours`) up to and including its leaving time, ahead of the `raider_leave` event, so the last raid runs
  first. Removing the raider drops them. A raid by a fighting raider does nothing.
- One draw picks the target space (which spaces and what is hit: "As built (#507)"). Protectors
  of the raider's own space, then of the target, are looked at (#441). A second draw picks the protecting space when
  none that the raider can reach is the one protected: each such space is as likely as another, however many Soldiers
  stand there (designer, 2026-12-25).
- Damage is a `space_damage` row (game, space, kind `road`, `damaged_at`); repair (#420) deletes it, and Milestone 7
  adds kinds. `road_conditions` is not written: `loadRoadConditions` lowers every road touching a damaged
  space to at most `damaged_road_condition` (ruleset version 21, #442; 10, so a hop takes 95% of the time without a
  road), which units, bearers, views and reveal-all all read. A stored condition is back once both ends are clear.
- A raider attacking a patrol moves to the Soldier's space, which may be its own, and opens the fight itself (`openFight`), without the full
  intel that `syncFights` asks for.
- A view carries the roads' conditions and, since #421, the damaged spaces (`map.damaged`): no damage time, raider or
  raid.

**As built (#419, bearers and Builders against raiders).** `server/src/world/noncombatants.ts`; rules in
`docs/design.md` MH-22.

- `syncFights` also runs `syncNonCombatants`: it destroys bearers and Builders in a raider's space with no Soldier,
  stops those with a fight where they are or where they are walking to, sets the others going again, and brings back
  the destroyed ones that are due and whose hold has no raider. A bearer's arrival checks the space it enters itself,
  before it delivers or hands over.
- A stopped one keeps its travel columns with `paused_at` set and no arrival queued. `waiting_outside` (#443) says
  there is no fight where it is, only where it is heading: its progress then builds up to 99% of the step
  (`WAITING_CAP_PERCENT`, a constant like the ten-sided die). Each sync first moves a stopped step to now under the old
  value (`rebaseStopped`), then sets the value afresh; resuming just queues the arrival. A held Soldier keeps its step
  the same way in the `held_*` columns.
- A destroyed bearer stays as a row in state `lost` with `lost_until`, carrying nothing; so does a destroyed Builder
  (#530), which is also noted in `losses`. A `noncombatant_respawn` event after `respawn_hours` (ruleset version 18)
  brings them back.
- View: only the owner gets a `lost` bearer, as `slot`, `state` and `returnsAt` (null while a raider is on the hold,
  which tells the owner that a hidden one still is there, and, when the bearer is back or gets a time again, that it
  has left; accepted, designer, 2026-12-25). A stopped bearer or Builder has `travel.waiting`,
  with times as if it went on at `serverTime` with the progress it has by then; others see the same. This can show
  that a fight runs in a space outside the viewer's vision (accepted, 2026-12-25).
- Accepted (designer, 2026-12-25): a lost one returning moves the revision 24 hours after the loss, off the batch
  times, so a player could guess that someone lost one, not who or where.

**As built (#420, road repair).** `server/src/world/repairs.ts`; rules in `docs/design.md` MH-15.

- `syncFights` also runs `syncRepairs`, and so does a raid that damages a space. It gives every Builder at work with
  no fight in its space one damaged space in reach (`builders.repairing`): its job's own, else the neighbour damaged
  longest ago, else (equal times) the first in the map's order. The choice is made again on every change, so damage on
  its own space takes a Builder over at once. It also drops finished jobs and sends Builders off (#530, below).
- The progress is on the `space_damage` row: `work_left_ms` (one Builder's time), `workers` and `counted_at`. It is
  rewritten only when the number of Builders on the damaged thing changes, and one `repair_done` event per damaged thing
  (road, town or building, #507) is queued for when the work runs out. That event deletes the row. No draws.
- `repair_hours` is ruleset config (version 19).
- View: a seat's own Builder has `repair` (`space` and `doneAt`, or null), only while it is in the seat's vision
  (#554). `doneAt` counts every Builder on the space, seen or not (accepted, designer, 2026-12-25). No other seat is
  sent it.

**As built (#530, Builders and the build queue).** `server/src/world/builders.ts` (walking and the four commands) and
`repairs.ts` (who takes which job); rules in `docs/design.md` MH-10 and MH-15.

- Migration 0032: `builders(game_id, seat, slot, state at_hold|travelling|working|lost, job_id, space, ...)`,
  `build_jobs(id, game_id, seat, kind, space, position, started, paused)` and `build_job_keys`. Builder units, the
  Builder's columns on `units` and `losses.returns_at` are removed. Games of an older ruleset version are not read, so
  old Builder units are deleted, not converted.
- One Builder per town the seat owns at game creation (`addBuilder`; #505 calls it for a claimed town).
  `builder_seconds_per_hop` is ruleset config (version 27).
- A free Builder takes the first job that is neither paused nor taken, one job each. A job is `started` from then on;
  a lost Builder leaves it started and `paused`. An unstarted job is dropped once its space is repaired, a started one
  once nothing in its reach is damaged. Only a repair job takes the neighbouring spaces (#506).
- Builders walk as units do, a `builder_arrive` event per step, and are destroyed and stopped as bearers are.
- Routes: `POST /games/:id/builds` (`space`, `idempotencyKey`), `.../:jobId/move` (`before`, a job id or null),
  `.../:jobId/remove` and `.../:jobId/resume`. Each runs under the game lock and refuses an account that no longer
  holds the seat (404), a frozen seat and a finished game; a job is looked up by game, seat and id, so another seat's
  answers like a missing one. A move of or before a started job is a 409 and changes nothing.
- View: `units.builders` (own, see #554 below), `units.otherBuilders` (`seat`, `space`, `travel`; only in vision, not waiting at
  its own hold) and `builds` (own queue, in order). Builders add nothing to vision. QA reveal-all shows all of both.
- Client: `BuildPanel` (the header's "Build"), `RepairStrip` (a tap on a damaged space), and Builder discs that are no
  units (`MapMarkers`).

**As built (#554, own Builders out of sight).** `builderViews` sends an own Builder under the same `visionOf` test as a
bearer (the space it is in: the one it left, until it arrives).

- Every own Builder has an entry with `slot`, `state`, `jobId`, `space`, `travel` and `repair`. In vision (its hold
  always is): the stored state with all of them. Out of vision: `state` is `away`, `jobId` as stored (null on the way
  home) and the other three null. Lost: `lost`, the four others null, plus `returnsAt`. Unlike a bearer it is not left
  out, so that the queue can say which job's Builder is away.
- A lost Builder's `losses` row has a `space` only if the owner could see it then, decided once as for a bearer;
  `forgetUnseenLossPlaces` covers both, so a unit lost in the same millisecond gives no sight. Migration 0035 allows the
  null. Builder losses noted before it keep their place.
- Not hidden (designer, 2026-12-30): road damage disappearing and the job with it, the revision moving, and the time a
  Builder takes to get home, which hints at how far it was.
- Client: `BuildPanel` reads an `away` Builder as "away" on its line and its job's. It keeps nothing from an earlier
  view, so the map has no disc or repair badge. A loss without a place has no "Show" and no gravestone.

**As built (#444, telling the owner of a killed bearer).** `loseBearer` marks the message the bearer carried
(`messages.bearer_killed`) and adds a `losses` row of kind `bearer` with a random id. Its `space` is stored only if the
owner's vision (`visionOf`, the units left at that moment) covers it, else null, so no later view can give it away. A
unit lost later in the same millisecond gives no vision either: `forgetUnseenLossPlaces` (#554) nulls what it alone saw.
`queryVisibleMessages` sends `bearerKilled: true` to the sender only, while their `deliveredAt` is null. Bearers
destroyed before migration 0029 have no mark or row.

**As built (#421, raiders and fights in the app).** Design: the 2026-12-25 rows for #421 in `docs/design.md`.

- The view gained `map.damaged` (every damaged space, in map order, the same for every seat; the roads alone cannot
  tell a damaged space from one whose road neighbours are all damaged) and `maxHealth` beside every `health`.
- Client: `MapView` draws the marks with `MapWarArt`, working out from the view alone what to mark (`MapMarkers`).
  `OrderDraft.prompt` says how a selected unit is, and `LossNotice` shows the newest loss not yet seen.
- Seen losses are the lost units' ids in a file on the device (`SeenIds`, the base of `InboxSeen`), per account and
  game, beside the seen messages. No server state.
- #454: `MapLossMarks` draws a gravestone on the map, under the discs, where a Soldier or Builder was lost, and
  `LossInfo` shows who and when. Removed stones are unit ids in a second `SeenIds` file (`_loss_marks.json`), apart
  from the seen losses. No server state.
- #589: the box stays closed, and an open one closes, while the loss notice is about a loss that has its stone there.

**As built (#417, combat log).** `server/src/world/fight-log.ts`; rules in `docs/design.md` MH-16.

- A round writes one `fight_reports` row per seat whose Soldiers rolled, holding only what that seat may know, so a
  read takes the caller's own rows and filters nothing else. `fights.id` tells two fights in one space apart.
- `syncFights` ends the entry of each seat with no Soldier left in the fight (`closeReports`). A seat that comes back
  gets a second entry. Only ended entries are read.
- `GET /games/:id/fights` (same sign-in and seat check as the view; it settles the game and does not count as opening
  it) answers `{serverTime, seat, fights}`, the newest first. The view is unchanged and the log moves no revision.
- Each round also has `attacker`, `penalties` and `bonus` (#572), as in the view's `fights`, stored with the row in
  `fight_reports.applied`.
- `fight_log_hours` (ruleset version 20) after an entry ends it is left out; old rows are deleted when a later round is
  written. There is no expiry event.
- Client: the game screen's "Fights" button shows `FightsPanel` and asks each time it is opened. The inbox, Seats and
  Fights share one space and at most one is open (#473).

**Encounters.** Because movement is hop-based, "a raider and a bearer meet" is an event at a space's entry
or when a battle starts there. There is no need to predict intersections on continuous paths.

**Concurrency.** One writer per game, enforced with a Postgres advisory lock on the game id taken inside the settle transaction. Different games can proceed independently. A settle loads that game's rows, processes events and commits; nothing authoritative is cached between settles, so a live edit made in a database client is picked up at the next settle.

**One stuck game must not hold up the others (#387).** Games share the pool of 10 connections and the settle timer,
so both are limited (`server/src/db.ts`, `server/src/world/game-gate.ts`, `server/src/world/timer.ts`):

| Limit | Value |
|-------|-------|
| Wait for a lock | 5 s |
| One database statement, its lock wait included | 10 s |
| Pause between two statements of an open transaction (server code that stalls) | 10 s |
| Connections one game's transactions use at once; more wait in line, without one, for up to 5 s | 3 |
| Due games the settle timer works on at once, one settle each | 4 |

The first three are set on every pooled connection. Two startup steps switch them off for their own connection and
wait as long as it takes: migrations, and the downtime catch-up (A3), which locks every running game, so giving up on
one locked game would keep every game down. A pooled database endpoint would have to accept the settings, or they move
to the database role. A request that reaches any limit is rolled back and answered 503 `game_busy` ("The game is busy. Try again."), which the client may repeat, and the
server logs the game's id and which limit. The timer logs the same and retries that game with its usual back-off.
Waiting for a free connection (5 s) is answered and logged the same way. The protection holds for up to three stuck
games: at 3 connections each they leave one of the 10, and a fourth fills the pool, after which other games' requests
wait and may get `game_busy`.

Each limit bounds one wait, not a whole request, which can wait several times: in line, for a connection, then for the
lock (15 s), and a view then again in line and for a connection for its snapshot (25 s), before its short queries and
slow statements. So a request on a busy game can pass the client's 15 s, and the player then sees a timeout instead of
`game_busy`. A long QA `advance` (#51) is many short statements, so no limit cuts it off, but other requests for its
game give up while it runs.

**Rejected:** fixed ticks (decided against), because events are sparse and a tick loop does nothing for hours.
Per-request-only simulation with no timer (cannot send pushes or run events at all while nobody is online).

**As built (M3-T1).** Units (`server/src/world/units.ts`) are rows in `units`: seat, kind (`soldier|scout`),
the one space the unit is in, and either nothing else (idle) or a destination, the next space, and departure and
arrival times. No route is stored, unlike a bearer's: the next hop is chosen when each hop starts, as the first step of
the path with the least total travel time (`movement.ts`), and each `unit_arrive` event starts the following one. Hop
time is `unit_seconds_per_hop`, scaled by `rough_terrain_time_percent` when the space entered is rough and by the road:
from 100% at condition 0 or no road, in a straight line to `road_time_percent` at condition 100 (added in ruleset
version 2, placeholders; the rough percentage is at least 100 and the road one at most 100). Version 6 came with
#300, 7 adds the map settings (#333), 8 sets them per game size (#350), 9 replaces the terrain odds with the terrain features (#346), 10 sets the river width per
game size (#356) and 11 sets terrain in percent with a smallest and largest size, scales rivers with the map and adds the
bridge settings (#358), 12 adds the outer towns (#345), 13 makes the outer ring fuller and resizes the capital (#364), 22 shortens the
longest trip to an outer town (#474), 24 adds the Wagons (#503), 25 adds the building range and the deposit amounts
(#395), 26 adds the timber and fish spots and what each resource is worth, and counts outer town trips in steps (#525),
27 makes Builders a build queue (#530), 28 adds the towns' numbers (#504), 29 the training numbers (#508) and 30 replaces the daily healing with upkeep (#509);
only the current version can be loaded.
A new destination applies at once:
the unit's own space stops it, a path that still starts with the hop under way keeps that hop's timing, and any other
drops it and starts again. Unit ids are random, so they reveal no counts. Before #334 one fixed map (decided 2026-12-14
to leave games and `dev.sh`, #334) gave each space hex coordinates and terrain and each edge an optional road; spaces
share an edge exactly when their hexes share a side. A game's changed road conditions are rows in `road_conditions`.
`spawnUnit`, `setUnitDestination` and `setRoadCondition` are server functions with no route, and they do not check
ownership (players' orders go through bearers, C2). The view adds `units.own` (`id`, `kind`, `space`, `travel`) for
the caller's units wherever they are, `map.terrain`, `map.places` (`market`, `capital`, `holds` as `{seat, space}` and `towns` as `{seat, space, reservedFor, name}`, where `seat` is null while a town is unclaimed and only `reservedFor` will be able to claim it (#345; claiming, #505, fills in `seat`, below) and `roadExits` as `{space, from}`, the last hex of each road built to the map edge and the hex before it, so the client can draw that road to the edge (empty for a map stored before generator version 8, #402); public to every seat, design 2026-12-16, #335), `map.buildAreas` (`[{seat, spaces}]`, each seat's building range as the build rule has it: `buildAreas`, from the holds and town owners alone, so the same for every seat, #521) and `road` (`{condition}` or null) on each edge for every seat.
(Unit vision, allies and enemies: see M3-T3 under C1. QA spawns and orders units: 10.2.)

**As built (#222).** Bearers are timed and routed like units: a hop takes `bearer_seconds_per_hop`, scaled by the same
terrain and road numbers (ruleset version 4; older games were not supported then), and each hop starts on the first step of the
least-time path under the roads as they are then, going out and coming home. A bearer's row still stores that path (hold
first on the way home), replaced at every hop.

**As built (M5-T1, map generator).** `buildMap(seed, players, ruleset)` (`server/src/world/mapgen.ts`) returns a
three-ring map for 4 or 8 players as plain JSON data, one candidate; a game gets the one `generateMap` picks (#394,
below; `createGame`, #334). The map is a hexagon around the
market at `0,0`, with space ids of axial coordinates (`q,r`). The capital is every hex within its radius (open but for rivers, #358).
Holds sit on one hex ring, so all are equally far from the centre, and the ring is the one whose evenly spread holds
come closest to `map_hold_spacing_hexes` (within 1 hex at the defaults). Seats go round it in order. Each hold gets
roads to the market (crossing the ring road along the capital's rim, #356), straight out to the nearest dry hex of the map
edge and to its towns, the last two outside the capital. A road is the shortest way, but each hex of water costs as much as
a detour of `map_bridge_detour_hexes` (an even trade goes to the shorter bridge, other ties are broken at random), and a
bridge longer than `map_bridge_max_hexes` is taken only when there is no other way. No road visits a hex twice. `shortenBridges` then turns water under roads into land until no bridge is longer (#358).
Its starting units stand on road hexes beside it. Holds and towns are open; the ground under units and roads is kept (#364), except where `shortenBridges` has turned water into land. Outside the capital, terrain is painted in features
(#346), each over what came before: forest clumps, mountain ranges with hills beside them, hill groups (which leave
mountains), lake clumps, then rivers. How many of each follows from its percentage of the land and its average size, at
most 200 (#358). A river may cross the capital but bends around the market, and one that reaches an earlier river ends there (#356). A clump grows from its start hex, favouring hexes with more neighbours already in
it; a range or river is a walk that keeps within a sixth of a turn of its heading. Clumps and ranges start at random
hexes weighted by their distance beyond the capital to the power `map_outward_pull` (the farthest of 3 picks from the earlier starts),
and rivers start spread round the map edge. A game's map is stored once in its own `game_maps` table with the generator version,
so a later generator change leaves running games alone. The outer towns' travel time limits are checked with the
generator's own search over numbered hexes (`map-grid.ts`, #368), which takes its hop times and rules from the movement
code (`hopTimeMs`, `isPassable`, `groundUnder`); `map-grid.test.ts` holds it to `travelTimesMs`, and `map-output.test.ts`
pins whole maps over a spread of seeds. `isPassable` and `isRough` classify the terrain;
`game_maps` and the movement rules are built: see below.

**As built (#394, fair maps).** `generateMap(seed, players, ruleset)` (`map-pick.ts`) is what a game gets:
`map_candidates` (30) maps built from seeds drawn from the game's seed; those that break a rule are dropped and the most
even of the rest is kept, the first of equals, so a seed, player count and settings always give the same map. When none
passes, more are made until one does, up to `map_candidates_max` (300) in all; after that `createGame` refuses with 400
`invalid_map_settings`, "no fair map was found". The rules
and the score are in `map-rules.ts`, apart from the building, so a new rule is one entry in `MAP_RULES`, with a test over
many seeds that shows whether it breaks an older one. The rules are listed below. The score adds, for each travel limit,
how far the slowest seat is behind the fastest as a share of the limit. The builder aims for the rules: for each kind of
town it finds every possible site with its road and travel time, prefers sets of sites with farm room beside the starting
towns and, for outer towns, the most hills no other player could build on, draws random sets of sites for each seat (no town
within 2 steps of another, and none on a main road), and takes each seat's set from one band of times that all seats can
meet. `createGame` runs all this on a worker thread
(`map-thread.ts`, `map-worker.ts`), so the server goes on answering; 30 candidates take about 0.35 s with 4 players and
0.75 s with 8. One thread is started for each game being created.

**Fair maps: what every map must meet (#394, #395, tuned in #525).** Without rules the generator accepts any map it can build, nothing
compares the players' positions and nothing knows about resources, while every mechanic that depends on the map adds to
that. Uneven terrain and resources are wanted; only these rules limit them. The travel limits are how much longer the
slowest player's trip may be than the fastest's on the same map. They are percentages and road steps, not minutes, so making
all travel faster or slower does not change them; changing how much roads or rough ground matter does, so measure again
then.

| Rule | Limit |
| --- | --- |
| Hold to market | None since 2026-12-28 (#525); `map_fair_market_percent` (35) only weighs it in the score |
| Hold to starting towns (average of a player's towns) | 35% (`map_fair_town_percent`) |
| Hold to outer towns (average of a player's towns) | 50% (`map_fair_outer_percent`) |
| Map edge to hold along the main road, which is the warning a siege gives | 80%, a loose limit (`map_fair_edge_percent`) |
| Hold to neighbouring hold | None: some players may be more entangled than others |
| Trip from a hold to each of its outer towns | 6 to 12 steps (`map_outer_town_*_steps`), one being a hop along an undamaged road over open ground: 5 minutes today (#474, #525) |
| Steps between any two towns | At least 3 (`TOWN_STEPS`, #445) |
| Towns on a main road (capital, hold, map edge) | None, of any player (#446) |
| Farms | Room for `map_farm_room` (1) next to a player's two starting towns |
| Timber | At least `map_start_timber_spots` (2) spots in reach of a player's hold and starting towns |
| Deposits | At least `map_deposit_min_percent` (85%) of the set stone, ore and gold deposits |
| Resources | The richest player's worth is at most 25% above the poorest's (`map_fair_worth_percent`) |

* A player's two starting towns count as one average trip, and so do their two outer towns. So one near and one far town
  can equal two middling ones (designer, 2026-12-23).
* A player's **worth** is what they can collect in all, from their hold, starting towns and reserved outer towns (which
  count as if claimed): 100 for each deposit of stone, ore or gold, 25 for each timber or fish spot and 5 for each open
  space next to a town (`map_worth_*`; the designer chose that deposits count alike and the rest less, the 25 and 5 are
  placeholders). A farm space counts for the player whose hold or town is closest, and with a tie for nobody. A road may
  share it. Worth only balances the map; the game does not use it.
* No rule says who gets which kind, so one player may hold the only gold or ore of a map (about 4% of 4-player games each;
  designer, 2026-12-28: trade makes it available).

**Marked spaces (#395, #525, `deposits.ts`).** Every resource building but the farm goes on a marked space: a deposit of
stone, ore or gold on hills (ore only on hills beside mountains), timber in forest, or fish in a river or lake. None is on a
road, a hold or a town, or in the capital.

* **Whose it is.** Each is within the building range, `build_range_hexes` (3), of exactly one player's hold, towns or
  reserved outer towns, in a straight line, as the game's building rule counts it (#506). That player must also be able to
  walk there in as many steps, around water and mountains without a road (designer, 2026-12-28; a rule for the map only).
  Fish are worked from a space beside the water, so that space must be a step nearer.
* **Timber and fish** come first: `map_timber_spots` and `map_fish_spots` (4 each) for each player, `map_start_*_spots` (2
  each) of them in reach from the start and the rest near the outer towns, apart from each other where there is room. Only
  the timber at the start is promised.
* **Deposits** go out one at a time, each to the player with the least worth so far, near their outer towns and out of
  reach of every hold and starting town. `map_stone_deposits`, `map_ore_deposits` and `map_gold_deposits` (placeholders: 10,
  8 and 3 with 4 players, 18, 14 and 5 with 8) are targets. Stone takes the place of ore that has no hills, and a map ends
  below its targets where giving the others more would leave a player too far behind.
* **Added ground.** Outer towns are chosen for the hills a player would have alone. Where a player still has too few, or too
  little forest for the timber at the start, `mendGround` adds some, beside what is there: on average 1.6 forest and 1.9
  hills with 4 players, 7.5 and 3.7 with 8.

The map stores them as `deposits` (space id to kind), and they are part of `map.version`: the view sends them with
`spaces` and `terrain`, to every seat, and leaves all three out together.

**Measured** (generator version 12, default settings, 2026-12-28, 360 games with 4 players and 180 with 8): 83% of
candidates meet every rule with 4 players and 58% with 8, and no game was left without a map. The edge limit rejects most
(13%, given up before the towns are placed); with 8 players timber at the start (13%) and the trips to starting towns (11%)
follow. A game's map takes about 0.35 s and 0.75 s to make.

**Not chosen:**

* **More settings on a generator without rules:** settings move averages and guarantee nothing about one map.
* **Towns and resources first, terrain shaped around them:** the most control, but the tuned look would have to be redone.
  It is the fallback if choosing among candidates is not enough.
* **The same slice for every player:** very even, but it removes the asymmetry the designer wants.
* **Wave function collapse:** good at which hexes may touch, weak at rules about the whole map.
* **Evolving maps over many generations:** more complex than these rules need.

**As built (#350, two sizes of game).** A game has exactly 4 or 8 players (`PLAYER_COUNTS` in `ruleset.ts`). Each size has
its own hold spacing, capital radius, outer ring width and river width (`MAP_LAYOUTS`; the terrain settings are shared, #358), resolved by `defaultRuleset(players)` and stored
on the game as plain numbers; no formula depends on the player count. A stored ruleset of another version is refused
when its game is loaded (`parseStoredRuleset`): there were no games to keep (designer, 2026-12-18, #346).

**As built (#334, generated maps in games).** `createGame` runs `generateMap` (off the main thread) with the game seed and the seat count (4 or 8,
default 4) and stores the result in `game_maps` (game id, the map as JSON, generator version; a trigger refuses updates).
Settings the generator cannot build are refused with 400 `invalid_map_settings` before anything is stored. Every settle,
command and view reads the map through `loadMap` (`game-map.ts`, `WorldMap`), which keeps the maps it has read (at most 64, least recently used out): the stored map is write-once, so a cached one never goes stale (#341). Seats hold their domain's
hold, and every domain's units are created with the game. An edge is crossed along a road or between two passable spaces;
Mountains, River and Lake with a road are entered and scouted as rough ground, and without one are never scouted. Routes use a
binary-heap search that settles ties by the map's space order. An order to a space with no way to it is refused (400
`unreachable_space`), as is spawning a unit on roadless Mountains, River or Lake (400 `impassable_space`). The view sends every
space with its terrain (`open`, `forest`, `hills`, `mountains`, `river`, `lake`), the deposits (#395) and only the edges with a road; neighbours follow
from the `q,r` ids. Tests may pass `createGame` a small hand-made map (`server/test/fixtures/map.ts`); no route can.

### A3. GameClock (one-way)

Rules use an injected `GameClock` that converts wall time to game time. It supports pause and a speed
multiplier. Uses: (1) end-to-end tests that run a month in minutes; (2) standing still while the server is down,
and the admin pausing a game when something else is wrong, with players told about the pause (MH-24); (3) fast playtests. Adding this abstraction late means finding every timestamp.

Rule: all stored timestamps are UTC, and all durations are in game time. Clients receive the server's current
game time with every response and re-anchor their clock to the latest reading (never trust the device clock).

**As built (server downtime, #299; designer, PR 307 review, 2026-12-12).** Game time does not advance while the server
is down. The running server writes "alive until" (`server_heartbeat`, migration 0014) 10 seconds ahead, every 5 seconds, skipping a beat while one is still in progress. A beat with no reply is given up 5 seconds after the statement limit.
At the next start, before anything settles, every running, unpaused game's clock skips the time since then
(`heartbeat.ts`), its revision moves and `event_log` gets a `server_downtime` row. A restart can give a game up to 10
seconds, never take any back. A sleeping host or a lost database under a live server process is not counted as down.

### A4. Rules/config snapshot per game (one-way)

Because numbers are tunable config, changing a number must not alter games already running. At creation, a
game stores its full resolved config (a ruleset version plus values). Tuning produces a new version; old
games keep theirs. Cheap now, painful to retrofit. One limit as built: a game whose snapshot lacks a newer setting
cannot be loaded, and since #346 neither can a game of another ruleset version (decided 2026-11-29, #197, and 2026-12-18; there
were none to keep).

## 4. Persistence

### B1. Postgres behind a storage interface (two-way, if the interface is kept)

**Recommendation.** Postgres, loaded per settle. A settle opens a transaction, takes the game's advisory lock,
loads that game's rows (hundreds of spaces, dozens of units, a few thousand events a month: cheap), processes
events, writes the changes and appends to the event log, then commits. There is no long-lived in-memory world.

**Why this replaced the earlier SQLite recommendation (2026-10-31).** The designer needs to inspect and
repair a live server with a normal database client such as DBeaver. A SQLite file on the server's volume
cannot be edited safely while the server runs (single writer), and an in-memory world would ignore or
overwrite hand edits anyway. Postgres accepts a direct client connection, and loading per settle makes
an edit between settles take effect. Scale was never the deciding factor: 4 or 8 players per game fits
either database.

**Safe manual edits.** A hand edit can still break an invariant (for example a unit mid-hop with no arrival
event). So: (1) a per-game `paused` flag the admin sets before editing, which makes settles skip that game;
(2) a backup or snapshot before any hand edit; (3) admin commands for the common repairs, so hand SQL is
the exception; (4) a read-only database role for routine inspection, and a separate write role used only
deliberately. The database accepts connections only over TLS, restricted by IP allow-list or tunnel.

**Event log.** Append every settled event with its timestamp and outcome. It is an audit trail ("why did my
bearer die?") and the basis for a player-facing history later. It is not full event sourcing: current state is
stored too, so a log bug cannot lose the game.

**Requirements.**
- Backups with point-in-time recovery (or at least daily snapshots plus frequent dumps) to storage off the
  host, and a restore drill before the first real game. A lost month-long game is the worst failure here.
- All access goes through a storage module, so changing provider or engine is a rewrite of one module.
- Tests and CI run against a real Postgres (a service container), not an in-memory fake.

**Database hosting (decided 2026-10-31, revisitable): Postgres only, one backend.**
- **Development and the early skeleton:** Postgres in Docker on the developer's PC, used only while working.
  **CI:** a Postgres service container. No game is ever hosted on the developer's PC, because it is not
  always on.
- **First deployed games and playtests:** Postgres as a second container beside the game server on the
  always-on cloud host (Fly.io is the likely fit), with its own volume. Cost is flat and does not depend on
  game activity. Rough estimate from unverified third-party prices (October 2026): about $13 to $14 a month
  for a 2 GB machine running both plus a small volume; the figure is confirmed in the first deploy task.
- **Backups:** a nightly `pg_dump` to storage outside the host, and a restore drill before any game with
  other players.
- **Later swap:** a managed Postgres (Neon, Supabase, Fly or similar) is a change of connection string behind
  the storage module, for example if several games run at once or the ops burden outgrows the benefit.
- **Why not a usage-billed managed database from the start:** its compute is billed by awake time, and this
  game's timers wake the database around the clock, so the real cost is unknown until the game exists
  (estimated about $19 or more a month on a usage-billed plan, with no firm ceiling). The skeleton should
  record how often the database is touched per simulated month, so a managed plan can be priced from data.
- **Why not SQLite and Postgres both:** it adds a permanent second test matrix and lowest-common-denominator SQL
  for a benefit (no database server) that the local container already provides.
- **Constraints that keep the swap cheap:** use transaction-scoped advisory locks only
  (`pg_advisory_xact_lock`), so the code also works through a pooled endpoint; tolerate a slow first query
  after idle; keep event cadence a tunable and note its effect on database wake-ups.
- **Open cost-relevant design input:** how often events fire (combat interval, intel ticks, upkeep) affects
  database load, and the design doc does not constrain it.

**As built (#502, the supply at the hold).** Goods are one list (migration 0030): `stores(game_id, place_kind, place_id,
good, amount)`, with the database refusing a negative amount. `place_kind` is only `hold` so far and `place_id` is the
hold's space; later economy issues widen the kinds. The database has no list of goods, so a new good needs no
migration: `server/src/world/goods.ts` lists the ten raw and refined ones and applies the cap, a per-game ruleset
number (ruleset version 23: a cap and a starting amount per good, `hold_gold_per_step` and
`hold_gold_interval_hours`, all placeholders). What goes over a cap is lost. Every seat starts with the stock, empty
ones too, and a `hold_gold` event adds the population's gold to every hold at each interval, frozen seats included.
A seat view carries `supply: [{good, amount, cap}]`, all ten goods, of the viewing seat's hold only; no other view
carries a supply except QA view-as of that seat. QA reveal shows none. The client shows it behind the game screen's
"Supply" button.

**As built (#503, Wagons).** Migration 0031 adds `wagons(id, game_id, seat, space, destination, next_space,
departed_at, arrives_at, paused_at, waiting_outside)`. A Wagon is the third non-combatant and shares the walking,
waiting, destroying and loss code of bearers and Builders (`noncombatants.ts`, `wagons.ts`, `builders.ts`); it is not a unit, so it
takes no order and gives no vision. Its cargo is rows of `stores` with `place_kind` `wagon` and the Wagon's id; on
arrival at a hold it joins the supply up to the cap, at a town it goes into the town's refining lines and pool (#504,
below). A loss is a `losses` row of kind `wagon` with the cargo as
JSON. The speed is `wagon_seconds_per_hop` (ruleset version 24, a placeholder), slowed by rough ground and damaged
roads as for units. A seat view carries `wagons: {own, others}`. An own one whose space is in the seat's vision is
`{id, travel, cargo, arrivesAt}`; out of it (#586) it is `{id, away: true, destination, cargo}`, with no step, wait or
arrival time. Another seat's is sent only while its space is in the viewer's vision, with its seat, step, destination
and cargo, and no `arrivesAt`; the step carries its own end time, so on the last step that is when it arrives
(accepted, #523; bearers send the same step times). Towns send them (#504), and so does a QA command.

**As built (#586, own Wagons out of sight).** `wagonViews` tests the space an own Wagon is in with `visionOf`, as for
another seat's. `loseWagon` stores the loss's `space` only if the owner sees it at that moment (migration 0043), and
`forgetUnseenLossPlaces` covers Wagons too; losses noted before keep their space. Still open to inference: a Wagon
leaving the list when it delivers, the goods then showing at the hold, town or site, the revision moving on each hop,
and a travel time worked out from the public roads.
The client draws the path of each Wagon its open Wagon popup shows, another seat's too, in its owner's colour (#549),
worked out like a unit's route (`RouteFinder.wagon_route`, see the unit routes section); nothing more is sent for it.
`WagonState` (`scripts/game/wagon_state.gd`) reads the list: seen Wagons into `GameView.wagons`, away ones into
`GameView.away_wagons`, which has no place, so the map and the popup cannot show them. Only `has_own_wagon_to` reads
it, for the claim.

**As built (#457, town names).** Migration 0045 adds `town_names(game_id, space, name)`, one row for every town on the map,
unclaimed ones included, with each name once in a game. `createGame` draws them from `town-names.ts` with the system's
random source, not the rules' generator or the map seed. When the server starts, and in `npm run migrate`,
`nameUnnamedTowns` names the towns of games that have none (Remove when: no game made before #457 is left). It runs on one
connection without the time limits, so a locked game row makes the start wait. A game it cannot name is logged and
skipped; its views fail until it can be. A stored map without `outerTowns` gets its starting towns named (Remove when:
no game made before #345 is left). A name is
sent only in `map.places.towns`; other messages give a town's space. The client calls a town by that name
alone, on the map and in text, its own, another seat's or unclaimed (`MapMarkers.place_name`); the owner shows by
colour, flag and the unclaimed town's seat number.

**As built (#504, towns).** Migration 0033 adds `towns(game_id, space, seat)`, a row for every owned town (the
starting towns at creation; a claim, #505, adds more), `town_lines(game_id, space, good, request_hours, disabled, done_at)`, one
per raw good, and `town_command_keys`. A town's goods are `stores` rows at its space: `town` (the general pool) and
`refinery` (the lines' storage).
`town-store.ts` takes goods in and refines: a line takes one piece out of its storage, works `town_refine_hours` on it
(event `town_refined`), puts the refined good in the pool and refills from the pool. `towns.ts` has two repeating
events: `town_gold` (every `town_gold_interval_hours`, into every pool) and `town_clock` (every
`town_wagon_interval_hours`, 3): each town sends its pool to its hold in one Wagon, then each due line that is not disabled
(`now` a multiple of its `request_hours`) takes up to `town_request_amount` from the hold, less what it stores and
what is in Wagons heading to the town, a short good shared evenly with leftovers in map order, one Wagon per town.
The towns' numbers came with ruleset version 28. Frozen and empty seats go on like any other. A player's two commands are
`POST /games/:id/towns/:space/request` (`good`, `hours`: 0 for never, 3, 6, 12 or 24; `idempotencyKey`) and
`.../disable` (`good`, `disabled`: true or false; `idempotencyKey`): a disabled line gives its storage to the pool,
takes nothing from it and asks for nothing. The seat comes from the account, a frozen seat is 409, and any town not the
seat's own is 400 `not_your_town`. A seat view carries `towns` (its own only: `space`, `nextWagonAt`, `leaving`,
`lines`) and `requestChoices` (`hours`, `perDay`); no other view holds any town's goods, and QA reveal shows none.
The event order at one time is gold first, so it leaves with that moment's Wagon. The game-wide `revision` moves with
every town event and every command that changes a line (not one that leaves it as it was), so a seat can tell that
something happened somewhere, not what or whose.

**As built (#508, training at the hold).** `server/src/world/training.ts`. Migration 0034 adds
`training_jobs(id, game_id, seat, kind, position, finishes_at)`, one queue a seat for Scouts and Soldiers, and
`training_job_keys`. Only the job in training has `finishes_at` (a unique index keeps it at one) and a `unit_trained`
event; that event creates the unit at the hold and starts the next job at its own due time, so a queue runs on while
nobody is online. A player's two commands are `POST /games/:id/training` (`kind`: `soldier` or `scout`;
`idempotencyKey`; answers `jobId`) and `POST /games/:id/training/:jobId/cancel`, both behind the build queue's checks
(the seat comes from the account and is checked under the game lock, 409 `seat_frozen`, 409 `game_finished`). An add
takes the whole cost from the supply or refuses (409 `queue_full`, 409 `cannot_afford`) and takes nothing; a repeated
key answers the first job and charges nothing. A cancel puts the cost back up to the cap; a job not in the seat's queue
is 404 `job_not_found`. The refund is read from the game's ruleset, which never changes, so it is not stored per job.
Costs, hours and the queue limit are ruleset version 29 (the limit counts the unit in training). A seat view carries
`training`: `limit`, `units` (`kind`, `durationMs`, `cost` as `good` and `amount`) and `queue` (`id`, `kind`,
`finishesAt`, null while waiting), the viewing seat's only; the client works out what is unaffordable from `supply`.
No other view and no QA reveal carries a queue. The game-wide `revision` moves when a queue changes or a unit finishes.
On the client the header's "Recruit" button, beside "Build", opens `HoldPanel` where a town's panel would open;
`HoldDesk` owns both and sends the panel's commands (#588; before it, a tap on the own hold opened the panel). `TrainingState` parses `training`. `TrainingCommands` keeps an unanswered add's key, so
pressing again cannot pay twice, until a view shows a job of that kind that was not queued at the first send, or one
from at least that kind's training time after the first send (the unit may have finished unseen), or the player cancels
a unit or leaves the game. The open panel takes a fixed part of the screen's height (`TownDesk.RECRUIT_SHARE`), reserves the scrollbar's width
and keeps room for each "Not enough" line, so that its Train buttons do not move as units are queued. It gives way
where an open fight or repair strip or the composer would be cut off, and with the keyboard open it has only the
lists' third.

**As built (#506, build sites and resource buildings).** `server/src/world/buildings.ts`; rules in `docs/design.md`
section 5.

- Migration 0037: `buildings` (one row from site to building: `seat`, `kind`, `space`, `access`, `built`, `revealed`,
  `work_done_ms`, `counted_at`), `build_jobs.kind` `build` with `building`, `wagons.site_id`, and the `stores` place
  `site` (place id: the row's id). One row a space among the `revealed` ones; a site nobody has seen refuses only its
  owner.
- `POST /games/:id/builds` with `building` adds a build job (without, a repair). `GET
  /games/:id/builds/preview?space=&building=` answers with the checks of an add, the cost, the fishery's bank and both
  routes, and changes nothing. `POST /games/:id/buildings/:space/remove` removes an own site; a finished building is
  409 `already_built`. All three
  take the seat from the account and refuse a frozen seat.
- The site is made when its job's Builder first sets off, and `access` is fixed then. `supplySite` sends what the hold
  has of what is missing (cost less arrived less on the way), leaving what higher sites with a Builder still miss. A
  `site_supply` event repeats it every `site_wagon_interval_hours` while a Builder holds the job. A site with no
  Builder reserves nothing: it gets no Wagons, so holding goods for it could leave every Builder waiting below it.
- `syncSites`, run by `syncRepairs`, credits the work done, shows a site its Builder has reached, finishes it and queues
  `build_done` for when the materials' share of the time is reached. Whatever takes goods from a site (#507) must run
  it first.
- Wagons may also go to the seat's own site (`siteId`) and leave its own site or building (`fromSiteId`), only where
  that one's Wagons stop. `turnHome` turns a site's Wagons back when it is removed.
- A finished building stores nothing: its `building_output` event sends `building_output_amount` to the nearest own
  town (#587).
- `createGame` places one finished farm for every seat on a generated map (`placeStartingFarm`); the generator is
  unchanged.
- View: `buildings.own` (`space`, `kind`, `built`, `onMap`, `access`; a site: `cost`, `arrived`, `progress`, null out of
  vision; a building: `makes`, `nextWagonAt`) and `buildings.others` (`seat`, `space`, `kind`, `built`; only those on
  the map). `builds` entries of a build job carry `building`.
- Ruleset version 31: `build_cost_<kind>_wood`, `building_build_hours`, `building_output_amount`,
  `site_wagon_interval_hours`, and `builder_seconds_per_hop` 900.
- Client: `GameView.buildings` is a `BuildingState` (also reads the build jobs, and says which building a space could
  take, from the ground and, for a farm, an own town beside it; the server's preview is what decides). `BuildDesk` sends
  the queue's and the buildings' commands through `BuildingCommands`. `BuildingStrip` is what a tap opens over the map:
  an offer with its preview, or an own site (with Remove) or building. `MapBuildings` draws `buildings.others` and the own
  ones that are `onMap`, in their owner's colour and another seat's with its number, and dashes a preview's routes.

**As built (#587, vision from towns and buildings).** Rules in `docs/design.md` MH-03 and section 5. Ruleset version
36 (games of version 35 are not read); no migration.

- `visionOf` (`vision.ts`) adds the space of each owned town and of each finished building (`buildings.space`, so a
  fishery's water and not its `access`). Every user of the rule gets it: the view, the sender's delivery knowledge
  (`sightings.ts`), the place of a lost bearer, Builder or Wagon (`noncombatants.ts`) and QA reveal. `loadVisionSources`
  reads what it needs. A finished building and a claimed town call `noteSeenDeliveries`.
- A town's intel is an ordinary `intel` row, level full and rising, written by `refreshIntel` from the `towns` table at
  game start and on a claim, and never drained, so raids, raider appearance, camp forming and fights treat it as a
  Scout's. A claim also runs `syncFights`. A level set on an own town by QA never drains, and a lower one is full again at the next refresh. Nothing takes a
  town away yet; whatever does must call `refreshIntel`, which then lets the level drain.
- Each finished building, the starting farm included, has one `building_output` event (payload `siteId`), queued
  `building_output_interval_hours` (3) after it is finished and again by each one, also when it sends nothing (no town in
  reach, or fully damaged). `buildings.own[].nextWagonAt` is read from it. The towns' clock no longer sends buildings'
  goods.
- `removeBuilding` refuses a finished building (409 `already_built`), so `demolish` handles sites only and a building's
  damage is never dropped by a removal.

**As built (#509, upkeep).** `server/src/world/upkeep.ts`; rules in `docs/design.md` MH-17.

- One `upkeep` event a game, every `upkeep_interval_hours` from creation, goes through every seat, empty and frozen ones
  too. A unit is paid both its goods or none: healthy units first, then wounded ones, in random order within each. A
  wounded Soldier that was paid and is not fighting gets 1 health back.
- The supply is short when it does not cover all of the seat's units. Then one random unit that takes a short good and
  is in no fight is removed (`removeUnit`, so arrivals, intel, fights and the unprotected follow as for a death), before
  the others are paid.
- When all of those are fighting, `upkeep_debts` (migration 0036) keeps their ids, one row a seat. `syncFights` ends with
  `queueOwedUpkeep`: it drops a debt whose units have all died and queues an `upkeep_owed` event once one of them is out
  of its fight, so the draw happens in an event and never in a command. The next upkeep drops the row and decides afresh.
- A disbanded unit is a `losses` row with `missing` (the short goods); only such a row may have the kind `scout`. Its
  owner's view carries it in `losses` with `disbanded: {missing}`.
- A seat view carries its own `upkeep`: `nextAt`, `cost`, `short` (what the supply alone lacks) and `arriving` (the
  cost's goods on its own Wagons in sight bound for its hold whose shown `arrivesAt` is before `nextAt`; one due at that very
  moment is too late). Each list is `{good, amount}` in the goods' order. It reads only the seat's own units, supply and
  Wagons, so it says nothing about raiders. Income of the hold's population and Wagons not yet sent are not counted.
- Ruleset version 30: `upkeep_interval_hours` and `upkeep_{soldier,scout}_{food,gold}`, all placeholders.
  `heal_interval_hours` is gone. No push notification.
- Client: `GameView.upkeep` is an `UpkeepState`, and a `Loss` has `missing`, filled only for a disbanded unit.
  `UpkeepDesk` marks the "Supply" button "(!)" while `short` is not empty, and puts the warning in red and the
  `UpkeepSummary`, which counts down between views, above the goods of "Supply". No banner (designer, 2026-12-31). A disbanded unit has the loss notice and, like a lost one, a gravestone (Scouts
  too, designer 2026-12-30); both say "disbanded" and what ran short. The notice stays until its cross is pressed, so
  it also tells of a disbanding made while the app was closed.
- A disbanded unit gives its owner no sight of a bearer or Builder lost in the same instant, as a death gives none.
- Accepted (designer, 2026-12-31): a seat that sees another's wounded Soldier can tell from its health after an upkeep
  that its owner did not pay for it, and one that sees a disbanded unit sees it vanish. Health stays visible (#416);
  no amounts, goods or reason are sent.

**As built (#505, claiming an outer town).** `server/src/world/town-claim.ts`; rules in `docs/design.md` MH-25.

- A claim is a Wagon with `wagons.claim` set (migration 0038; a unique index keeps one a town). It is the one Wagon
  that goes to a town its seat does not own, and only to an outer town reserved for that seat. Otherwise a Wagon's
  towns are now those in `towns`, not the map's starting towns.
- On arrival its cargo is used up, `createTown` makes the town as a starting one is made, `addBuilder` gives the seat a
  Builder and `syncRepairs` sends it to a waiting job. From then on nothing tells the town apart from a starting one.
- `GET /games/:id/towns/:space/claim` replies `{space, cost: [{good, amount}], route: [space], onItsWay}` and changes
  nothing; `POST` to the same path (`{idempotencyKey}`) replies `{space}`, takes the cost from the supply and sends the
  Wagon. Both take the seat from the account (404 without one) and refuse a frozen seat and a finished game. Refusals:
  400 `not_reserved_for_you` (one answer for another seat's outer town, another's starting town and a space without
  one), 409 `already_claimed`, and for the `POST` 409 `wagon_on_its_way` and 409 `cannot_afford`; 400
  `unreachable_space`. A refusal takes nothing and keeps no key. A repeated key (`town_command_keys`) sends and charges
  nothing, also after its Wagon was lost.
- View: `map.places.towns[].seat` is the owner from `towns`, for every seat at once. Nothing else is new: the claim's
  Wagon is a Wagon, and `onItsWay` is only in the preview of the reserved seat.
- Ruleset version 32: `claim_cost_wood`, `claim_cost_food`.
- Client: `ClaimCommands` (`GameService.claims`) asks for the preview and sends. An unanswered send keeps its key until
  a view shows an own Wagon bound for the town (away ones too), the town claimed or a newly lost Wagon, or the player leaves the game.
  A tap on an own reserved town opens the `BuildingStrip` with the cost, "Send Wagon" and the route dashed on the map.
  The strip offers no send while the view has an own Wagon bound there, and then no route either (#586): what is left
  of the way shows through the Wagon's popup.
- Map: an unclaimed town has grey roofs, no flag and the number of the seat it is reserved for, the viewer's own too.
  A claimed town has its owner's roofs and flag, and another seat's also its number, starting towns included.

**As built (#507, raid damage to towns, buildings and build sites).** `server/src/world/damage.ts`; rules in
`docs/design.md` MH-06 and MH-15.

- `damageSpace(client, moment, space)` damages or robs everything on a space and needs no raider, for camps later.
  Protection is the caller's job (`raids.ts`), which also protects a fishery's space when its bank is (`buildings.access`).
- A raid draws one space among the raider's own and the 6 around it that has something to do: an undamaged road, a
  claimed town or finished building not yet fully damaged, or a town or site storing goods. Never the King's land.
- Migration 0039: `space_damage` gains the kinds `town` and `building` and a `level` (raids taken,
  `raid_damage_steps` at most), with repair progress per thing; `builders.repairing_kind`; `town_lines.left_ms`, a
  frozen piece's remaining time at full speed; `losses` rows of kind `raid` with `cargo` and `robbed`. Ruleset
  version 33: `raid_damage_steps`, `raid_take_percent`.
- The portion a raid takes, `raid_take_percent` (25), is a placeholder.
  Remove when: the designer sets it at playtest.
- A raid takes each good's share once over a town's pool and line storage, from the pool first.
- A Builder takes its job's space, then where it stands, then the space it was on, then the neighbour damaged longest
  ago; on a space the town or building before the road, `repair_hours` each.
- View: `map.damaged` is the damaged roads only, so road drawing and routes keep their meaning;
  `map.damagedPlaces` (`space`, `kind` town or building, `level`, `maxLevel`) is the same for every seat, also in the
  trimmed `?map=` reply. A `losses` entry of kind `raid` (owner only) has a random `unitId`, `from` town or site,
  `space` (a fishery site: the water space), `lostAt` and `cargo`. A finished own building's `makes` is what the next
  Wagon brings. An own town's line in a fully damaged town has `working` false and no `doneAt`.
- `POST /games/:id/builds` without `building` accepts a damaged road space or one with the seat's own damaged town or
  building (for a fishery the water space; the Builder stops at the bank); otherwise 409 `not_damaged`.
- QA raid: `raid.hit` lists `{kind, seat, level, taken}` for each thing hit.
- Client: `DamageState` reads the damage and says what the seat may repair. `MapView` badges every damaged town and
  building (a crack; a cross on a dark disc once fully damaged). `RepairStrip` opens for those and damaged roads,
  `TownPanel` and `BuildingStrip` say what the damage costs, and `LossNotice` shows a raid with "Show". A raid gets no
  gravestone.
- Accepted or noted: a fishery's protecting Soldier can stand beside the bank, so a raider may move 3 spaces to fight
  it; an unseen fishery site holding goods also makes its bank protect the water space; the revision moves on a raid
  that only takes goods, though no other seat sees a change.

## 5. Timed messages

### C1. The bearer carries the message (one-way)

**The brief's model** was a stored duration between send and arrival. That is right for the *visibility rule*
(a message is invisible until its arrival time has passed) but not enough for this game, because a bearer's
trip is not fixed at send: terrain and roads affect speed, roads can be damaged mid-trip, and a raider can
destroy the bearer. Arrival is the *outcome of a simulation*, not an input.

**Recommendation.**
- A bearer is a simulated unit with a route over the graph. It carries a payload reference: a message, an
  order, a trade offer or a trade acceptance.
- Each hop's travel time is computed when the bearer starts that hop, using the road condition at that moment.
  Damage that happens later affects later hops.
- Arrival is an event. It marks the message as delivered (`delivered_at` set), applies the order or posts the
  offer. Destruction is an event; the payload is discarded, the sender is told the bearer was killed (#444), and the bearer is
  replaced after the configured period (1 day, design MH-22).
- The sender may be shown an *estimate* of arrival (computed from the current route), never a promise.
- The message table holds sender seat, recipient seat, body, `sent_at`, `delivered_at` (null until delivered).
  Every read API for a recipient filters `delivered_at IS NOT NULL`. The body never leaves the server before
  delivery, so the delay cannot be bypassed by reading the network traffic.
- The sender's read shows `delivered_at` only once the sender has learned of the delivery (design OQ-24, see
  "As built (OQ-24)" below).

**As built (M1-T4).** A seat's bearers are rows in `bearers` (state `at_hold|outbound|returning`, the route, the hop in
progress and its departure and arrival times). `sendMessage` runs inside a settle's transaction: it takes the lowest-slot
free bearer, writes the `messages` row and queues the first `bearer_arrive` event; each arrival starts the next hop, so
the delivery time is the sum of the hop times as they were computed at each hop's start. Idempotency keys are stored on
the message row and are unique per sender seat (the command has no account yet), and a repeat is answered before the
bearer check. `queryVisibleMessages` is the only read of bodies for a seat and filters on `delivered_at` in its query.

**As built (#577, a place on a letter).** A message may carry one space of the game's map
(`messages.place`, migration 0040; null for none, older rows included). `POST /games/:id/messages` takes an optional
`place` (text; left out or null for none): a space that is not on the game's map is 400 `unknown_space`, another type
400 `bad_request`, and nothing is sent. A repeated idempotency key answers the first message, its place unchanged.
Only the id is stored and sent: nothing about the space, and nothing of what the sender sees there. It is part of the
message in the view (`place`, absent without one), so it reaches the recipient only with the delivered message
(`queryVisibleMessages`). The push and the QA reveal do not carry it.
Client: the place is part of the draft (`MessageDraft`) and of a send's retry key, so a changed place is a new letter.
`PlaceDesk` holds the composer's "+ Location", the row above the composer and a received letter's "Show place". While a
place is picked the next tap on a space goes to the letter and not to an order, whose row is hidden meanwhile. A failed
send keeps the place with the text, an accepted one clears both, and a send while still picking has no place. "+
Location" and "Show place" close the inbox, the panels and the strips over the map first. Only the reader has "Show
place"; the sent list does not show the place.

**As built (OQ-24, #123).** A message carries what its sender has learned: `sender_saw_delivery` (their vision covered
the bearer on its way home, the delivery instant included) and `bearer_returned_at` (when it got home).
`queryVisibleMessages` gives the sender `deliveredAt` null until one of them is set, so an unseen delivery looks like no
delivery; the recipient and the view's shape are unchanged. Sight is decided as the world changes, never at read time:
`noteSeenDeliveries` (`sightings.ts`) runs when a message bearer starts a hop home and when a unit appears, starts a hop
or stops, with the vision (`visionOf`, `vision.ts`) as it is at that point in event order. Anything new that moves a
unit or a returning bearer, or widens vision another way, must call it. A bearer destroyed on the way home takes an
unseen delivery with it. Migration 0012 marked every earlier delivery as seen, since senders were already shown them. The QA reveal view and event log show the truth, and the
game-wide `revision` still moves at a delivery.

**As built (M1-T5).** `GET /games/:id/view` (authenticated) first finds the seat the caller's account holds in the game
(`seats.account_id`); an unknown game, a malformed id and a game without a seat for the caller all return the same 404
(`game_not_found`). That check lives in the route layer because `sendMessage` and `loadView` trust the seat they are
given. The server then settles the game and reads one repeatable-read snapshot, and the pure `buildView(world, seat)`
(`server/src/world/view.ts`) filters it. `serverTime` is game time in ms; `revision` is the game's revision and moves only
when a settle or command changes the world (it is global, so a seat can tell that something happened but not what; accepted 2026-11-07, see the decisions table in `docs/design.md`). *Placeholder vision rule (bearers have no vision, decided 2026-11-07):* a space is visible when within
`vision_radius_hops` hops of the seat's hold, and only that. Every bearer, the seat's own included, is shown only while
the space it is in is visible (the space it left until it arrives, the hold while waiting; decided 2026-11-07, so a
bearer is seen at the same distance going out and coming in); a hidden bearer is
absent from the view with no slot, message id, state or travel. A bearer waiting at the seat's own hold is always shown to
its owner. Another seat's bearer is shown only while away from its hold, as edge, times and destination, with no slot,
message or state; bearers at other seats' holds are never shown, so bearer counts stay hidden. (The sender's message list
then showed `deliveredAt` at once; see "As built (OQ-24)" above.) The edge, `seat`, `departedAt` and `arrivesAt` shown for those bearers go beyond "position and destination
only" and were accepted by the designer. The database enforces one seat per account per game (partial unique index on
`seats (game_id, account_id)` where the account is set, migration 0004; decided by the designer), so `seatHeldBy` finds
at most one seat; seats with no account yet are unconstrained.

**As built (M3-T2).** A bearer carries a message or an order (`bearers.order_id`, never both). It leaves along the
fastest path (see "As built (#222)" under A2) to the space the unit is in, and at every space it re-plans to where the unit
is then (the space it left, while it is on an edge), rewriting its stored route; after meeting the unit, or finding it
gone, it takes the fastest path home. **Meeting** (designer, 2026-11-29): the order is handed over as soon as bearer and unit are in
the same space, each counted in the space it left while on an edge (MH-22). It is checked when the bearer arrives and
when the unit arrives (`deliverToArrivedUnit`, joined to `unit_arrive` in `handlers.ts`); in the second case the bearer
drops the hop it is on and turns home from that space at once. So two walking head-on cannot pass each other. A unit in the sender's own hold
receives its order at send and the bearer never leaves, though one must be free. Because an outbound order bearer
heads for its unit, **other seats that see it get `travel.destination` = `travel.to`** (decided 2026-11-29, #198); its
owner gets the real destination, a returning one shows the sender's hold to everyone, and no view carries an order id or
the unit a bearer is heading for. `destroyBearer` (server function, no route) destroys a bearer as a raider does
("As built (#419)" under A2).

**As built (M3-T3).** Replaces M1-T5's hold-only vision. A seat has one combined vision: spaces within
`vision_radius_hops` of its hold or within `unit_vision_radius_hops` of the space one of its own units is in
(`visionOf` in `vision.ts`, also used by the OQ-24 rule). Bearers, enemies and other seats' units add none.
Since #587 vision also holds the space of each own town and finished building ("As built (#587)" above).
`buildView` stays the only filter. Another seat's unit is in `units.allies` (`seat`, `id`, `kind`, `space`, `travel`
with the full destination) only while its space is in vision. An enemy is in `units.enemies` (`id`, `space`) only while
its space is in vision and at the seat's full intel, or in a running fight (#416, "As built" under A2). `intel` lists
the seat's own rows only: `space`, `level` (millionths, at `serverTime`), `rising` and `changesAt` (when it reaches full
or 0; null while held full), so a client can animate between polls. Bearer rules are unchanged apart from the wider
vision.

Intel (`intel.ts`) is a row per seat and space: a level, the time it was true and whether it is rising; the current
level is computed. A Scout that is not moving raises its own and adjacent spaces (no stacking;
`intel_rise_seconds`, times `rough_intel_time_percent` for a rough space); otherwise a level drains at
`intel_drain_seconds` per full level. Rows are rewritten only when Scout coverage changes, by `refreshIntel`, which a
spawn, a hop start and a unit stop call; anything new that moves or removes units must call it. Threshold crossings
are events: `intel_full` at the fill time, `intel_lost` 1 ms after coverage of a full space ends, and `intel_empty`,
which deletes the row. They also move the revision, so a polling client refetches; this adds to the global revision
signal accepted 2026-11-07 and kept at its Milestone 3 revisit (2026-11-29). Raiders are in the `enemies` table (see A2, "As built (#415)").
The database refuses an event or event-log payload whose `seat` is not a
whole number from 0 to 32767 (migration 0011). The intel settings came in ruleset version 3 (now 15, #415). Scouting does not change the hold: it gives no intel.

**Message content and the seat.** Messages address a *seat*, not an account, so a replacement player (MH-13)
finds the inbox with its full history, sent and received (decided 2026-10-31).

**As built (#496, waiting for a free bearer).** `server/src/world/send-queue.ts` (commands and the event) and
`send-queue-store.ts` (rows), migration 0044, ruleset version 37 (`send_queue_limit`, 10, so games of version 36 are
not read). `POST /games/:id/messages` and `.../orders` keep their requests. With no free bearer, or with earlier sends
still waiting, they check the send as usual and add it to `queued_sends`, replying `{messageId|orderId, queued: true}`
instead of `{..., sentAt}`; a full list is 409 `send_queue_full` (the former `no_bearer_available` is gone). The key is
kept in `queued_send_keys`, so a repeat answers that reply while the item waits and after it was removed; once it has
left, a repeat answers the sent reply with its `sentAt`.
`POST /games/:id/queued/:itemId/remove` and `.../move` (`{before: id|null}`) reply `{}`; an item that has left, is
unknown or is another seat's is 404 `queued_not_found`. No `orders` or `messages` row exists until departure, so no
other read can meet a waiting item; the view lists it for its own seat only
(`sendQueue: {limit, items: [{id, kind: "order", unitId, destination} | {id, kind: "message", toSeat, body, place?}]}`).
Every write of a bearer's `at_hold` state (home again, and back after being destroyed) queues a `send_queued` event
due at once when the seat has something waiting; its handler sends items first first while a bearer is free. The order
or message keeps the item's id and is stamped (`sent_at`, and an order's sequence number) with that time. A removed
unit's waiting orders are deleted with it, and a frozen seat's whole list at the freeze.

*Client.* `SendQueueState` parses `sendQueue` and `GameService.queued` (`QueueCommands`) moves and removes, without
idempotency keys; removing also drops the key of an unanswered send of the same thing. `SendQueuePanel` is the
"Waiting for a bearer" list at the top of the inbox, shown while something waits, and `SendQueueDesk` sends for it. Its
dragging is `ReorderList`, shared with the build queue's `BuildPanel`.

### C2. Order precedence: newest send wins (one-way)

When a player sends an order to a unit, the server stamps it with a per-unit sequence number taken from the
server clock (never from the client). The unit stores the highest sequence number it has received. When an
order's bearer arrives:
- if its number is higher than the unit's stored number, the order is applied: it fully replaces whatever the
  unit is doing, and the stored number is updated;
- otherwise it is ignored, and the bearer simply returns home.

So if A is sent before B: A arriving first starts A and B then replaces it; B arriving first is applied and A is
then ignored. Orders never wait for each other, a destroyed bearer's order is just lost, and orders to
different units never interact. Nothing needs a queue.

The comparison is against the highest number *received*, not the order currently running, so an old order
cannot undo a newer one that has already finished (confirmed 2026-10-31). Orders are validated twice: at send
(against the sender's own live view) and at application (the unit may have died or the order may no longer be
possible). The sender is not told that an order was ignored; they see their own units live (decided).

**As built (M3-T2).** `POST /games/:id/orders` (`{unitId, destination, idempotencyKey}`, reply `{orderId, sentAt}`,
`server/src/world/orders.ts`) takes the sender seat from the account, like the message route. A unit that is another
seat's, unknown or removed gets the same 404 (`game_not_found`) as a game the caller is not in; an unknown space is
`unknown_space`, and with no free bearer the order waits (#496, above). Orders are rows in `orders`, with idempotency keys unique
per sender seat and a repeat answered before any other check. The sequence number is per unit and strictly increasing:
the game time at send, or one more than the unit's last issued number when that is later (a paused clock). The unit
stores the highest number received (`units.order_seq`). On arrival the order is checked again (the unit still exists
and is the sender's) and applied, with M3-T1's mid-hop rule, only if its number is higher. The outcome (`applied`,
`ignored`, `unit_gone`) goes to the event log only: in the `bearer_arrive` entry, in the `unit_arrive` entry's `orders` when the
unit arrived into the bearer's space, or in an `order_at_hold` entry for an order handed over at send. `setUnitDestination`, which has no bearer, leaves `order_seq`
alone.

## 6. Identity, accounts and seats

### D1. Account separate from Seat (one-way)

**Account** = a person: id, display name, a device-bound secret (stored as a hash), and, from milestone 10, an email address.
**Seat** = a realm in one game, which at any moment is held by zero or one account. Replacement changes the
seat's account; everything the game tracks hangs off the seat. Kicks are recorded against (game, account) so
a kicked person cannot rejoin that game.

**As built (M4-T1).** The inactivity kick (`server/src/world/inactivity.ts`, migration 0013, ruleset version 5,
`inactivity_kick_days`, 3). `seats.last_opened_at` is the game time the seat's account last fetched
`GET /games/:id/view`, a `since` poll included; sending messages or orders and QA view-as do not count, and noting it
moves no revision. Each seat with an account has one pending `seat_inactivity` event. When it fires it queues itself
again if the game was opened since, and otherwise kicks: `kickSeat` clears the seat's account, records
`kicked_accounts(game_id, account_id, kicked_at)` and drops the seat's pending check, and the event log holds the
outcome. A database trigger on `seats` refuses to seat a kicked (game, account) pair, whoever writes. The game routes
find the seat before the game is settled, so view, messages and orders check the account again inside their own
transaction: a request that settles the kick is refused with the non-member 404, and the kick is kept. A QA `advance`
counts as every seated account opening the game. There are no exemptions, sandbox games included. The server code
that seats a replacement (#302) must call `startInactivityTimer`.

**As built (M4-T2).** The ally kick vote (#300, migration 0017, ruleset version 6, `kick_vote_hours`, placeholder 48).
Routes: `POST /games/:id/kick-votes` (`{targetSeat, idempotencyKey}`), `.../kick-votes/:voteId/yes` and
`.../kick-votes/:voteId/withdraw` (`{idempotencyKey}`), each replying `{voteId}` and nothing else. Naming the vote by
id means a late retry or tap cannot land on a newer vote against the same seat. The voter is the account's seat. A
non-member or kicked account gets the usual 404; refusals are 409 `seat_frozen`, `seat_empty`, `own_vote` (the target
starting, saying yes or withdrawing), `vote_already_open` and `game_finished`, and 404 `seat_not_found` and
`vote_not_found`. A repeated yes or withdraw succeeds and changes nothing, and so does a repeated key, which returns
the first reply even after the vote is gone (`kick_vote_keys`). `kick_votes` holds one row per open vote (target and
expiry, no starter) and `kick_vote_yes` the seats that said yes. Every command runs under the game lock, so of two
last votes at once one kicks and the other gets `vote_not_found`. A vote passes when its yes count reaches
`max(2, floor(other held seats / 2) + 1)` (`votesNeeded`, `server/src/world/kick-votes.ts`): `passKickVotes` then
kicks with the reason `vote`, logs `vote_kick`, and looks again, oldest vote first. It runs after a yes and after
every kick (`kickSeat`), since a freeze shrinks the electorate. A freeze also closes the vote against that seat and
takes out its yes on the others. An expiry is a `kick_vote_expiry` event at the game time the vote ends. Every view
lists `kickVotes: [{voteId, target, yes, needed, youVoted}]` in target order, the target's own entry included
(`youVoted` false); the other seats' yes are never read into the view. When this was built games had 3 seats, so counts for
4 to 12 seats are tested with bare seat rows (a game now has 4 or 8, #350).

**As built (M4-T3).** The frozen seat (#301, migrations 0015 and 0016). `seats.frozen_reason` (`inactivity`, `vote` or `qa`, else null)
marks a frozen seat; `kickSeat(context, seat, reason)` sets it (the
forced QA kick of 10.2 passes `qa`). A passed ally vote (#300) sets it through `freezeSeat`, the step `kickSeat` runs first, and
the claim of #302 must set it back to null. `sendMessage` and `sendOrder` refuse a frozen sender seat with 409
`seat_frozen`, repeats included; a kicked account still gets the non-member 404 first. **Exemption** (designer,
2026-12-12): the QA order (`orderAtOnce`) still moves a frozen seat's unit, as a tester tool. The server functions with
no route (`spawnUnit`, `setUnitDestination`) are not player orders and are not refused, and no database constraint
enforces the freeze, so a new send path must call
`requireNotFrozen` (`server/src/world/seat-access.ts`). At the freeze every outbound bearer of the seat
drops its hop and turns home empty from the space it is in (at the hold at once if it has left no further), so its
message is never delivered or pushed and its order never applied; the rows stay. Returning bearers, units, vision,
intel and deliveries to the seat carry on. Every other seat's view lists `frozenSeats: [{seat, reason}]`, whatever its
vision, for as long as the seat is frozen; the frozen seat's own view leaves itself out. Seats kicked before migration
0015 are not marked (no backfill).

**As built (M4-T4).** The invite code and the claim (#302, migration 0018). `game_invites` holds one row per game:
`host_seat`, the code encrypted (AES-256-GCM, bound to the game) and an HMAC of it, both under keys derived from
`INVITE_CODE_KEY`, so a copy of the database yields no code (`server/src/world/invite-code.ts`, `invites.ts`). The host is
seat 0 at creation; a game with no player there gets no row and has no host. A freeze of the host's seat passes the role
to the lowest-numbered seat with a player, or to nobody, and deletes the code in the same transaction. The new code is
made when the new host next fetches the view (that request bumps the revision), so the old one dies at the change and the
freeze needs no key. Every view has `isHost` and `inviteCode` (`XXXX-XXXX`, null for every seat but the host; QA view-as
of the host seat shows it). `POST /claims` (`{code, idempotencyKey}`) replies `{gameId, seat}`: the code names the game,
and under the game lock the lowest-numbered frozen seat gets the account, loses `frozen_reason` and starts its
inactivity timer; a `seat_claim` row is logged. A seat that never had a player is not frozen and cannot be claimed.
Every bad code (wrong, malformed, replaced) is one 404 `invite_not_found`; with the right code the refusals are 409
`kicked_from_game`, `already_seated`, `no_open_seat` and `game_finished`. A repeated key returns the first reply
(`claim_keys`, per account); a key already claiming another game at that moment is 409 `key_in_use`. Failed codes are
capped per account and per client IP (`CLAIM_FAILURE_LIMIT_PER_HOUR`, 10), after which every claim is 429; only
`invite_not_found` counts, and a request holds a slot while it runs so a burst cannot pass the cap
(`server/src/failure-limiter.ts`; in memory, so a restart empties it, and `RATE_LIMIT_ENABLED=false` turns it off).
Without `INVITE_CODE_KEY` the server starts with a warning, `inviteCode` stays null and claims answer 503
`invites_unavailable`; a new key makes old codes useless and each host is given a new one.

**As built (M4-T6).** The client screens (#304, migration 0019, an index for the removed lookup). `GET /games` also answers `removed: [{gameId}]`: the games in the
signed-in account's own `kicked_accounts` rows, newest game first, at most 100, and nothing else about them (designer,
2026-12-13). Entries stay for good. The picker lists them as "You were removed" and has a box that sends an invite code to
`POST /claims`. The game screen shows the host's code and the open votes in a "Seats" view, starts a vote after a second
press, sends a yes, and shows a vote against its own seat as a notice. Since #322 it also takes a yes back, lists the
other frozen seats and why, and copies the host's code. Sending a yes or a withdraw first drops the unanswered
idempotency key of the other, so the server cannot answer a later one as a repeat and change nothing. A view answered
`game_not_found` makes it re-read the list, and if the game is in `removed` it says so and stops polling.

**Why recovery matters.** A lost, reset or replaced phone would lock a player out of a month-long game, and they
would then look like an inactive player and be kicked permanently. An account must be recoverable.

**Decision (2026-10-31).** Recovery codes were rejected: players are not used to them and would not save them.
- **Until Milestone 10 there is no recovery through normal means** (accepted by the designer). An account is a device
  secret only; lose the device and that account is gone. The way back is social: register a new profile, have allies
  kick the old one (vote or inactivity timer, milestone 4), and take over its frozen seat with an invite code. If the
  frozen seat is the host's, the host role and the code pass to another seat that has a player (2026-12-11). An
  admin command that re-issues a device secret also exists for known testers. This must be stated to any early tester.
- **The saved identity belongs to one server (#61, decided 2026-11-17).** `SessionStore` saves the server URL with
  the account. The URLs are compared as exact, case-sensitive text after trimming surrounding spaces and trailing `/`.
  A build whose server URL differs sees no account and shows first run; nothing is sent. The old file stays until the
  new first run replaces it (one identity per device, not one per server). So a new server URL means a new account,
  even for the same server (a new LAN address, `localhost` vs `127.0.0.1`, hostname vs IP): keep the LAN address
  stable with a DHCP reservation (`docs/android.md`).
  An identity saved before #61 has no URL and is adopted for the current build's server on first read.
- **Milestone 10:** email becomes required at sign-up, and a new device signs in through a one-time link sent to
  that address. The real email provider and sending domain are chosen then, after checking current pricing and
  terms. Mail goes through a small mailer interface with a console implementation for development and tests.
  Earlier accounts without an email are not recoverable and are prompted to add one.
- **Security (when built):** one-time links expire quickly and are single use, are stored only as hashes, and are
  rate limited per address and per IP. Sending a link never reveals whether an address has an account.

**Game membership.** Games are created by a host and are public or invite only (MH-23). The host sets the game's size (4 or 8 players). A public game needs a config-defined minimum before it can start, then the host can start it or a timer does; an invite game starts at the host's choice with at least 4 players. The server generates the map from a seed at start, for the players present, and the roster is then fixed except for replacements (MH-13). The lobby timer and expiry details are open (OQ-23).

## 7. Hosting

### E1. One always-on container with a persistent volume (two-way)

**Needs.** Always on (the simulation must run with nobody online); one instance per database; a persistent
volume for anything the app itself stores; a reachable Postgres; HTTPS; push sending; low monthly cost; managed deploys.

**Recommendation.** A managed container host with volumes (Fly.io is the obvious fit at this budget; others
exist). Build one Docker image that is host-agnostic, and keep host files in `deploy/<host>/`. It is two-way
because the image and the storage interface keep the host swappable.

**Operational requirements.** A health endpoint; a deploy that tolerates a brief restart (game time stands still
while the server is down, and nothing is lost because state is never cached); an admin way to pause/resume a game and to read the event log;
backups to storage off the host; an uptime alert.

**When to deploy (decided 2026-10-31).** No paid hosting until it is needed: development and the early milestones run
locally, and the first deployment is its own milestone before any outside player. HTTPS from Godot and a persistent
volume stay on the risk list until then. To limit that risk cheaply, the server container image is to be built and
smoke-tested in CI before that milestone (not built yet: there is no Dockerfile or CI job for it; #43).

### E2. Phone to PC over the home network until hosting (two-way; decided 2026-11-07, issue #56)

Until the first deployment (Milestone 9) the phone reaches the server on the designer's PC over **plain HTTP on the home
wifi, in debug builds only**. No tunnel or other third party is used: the first real HTTPS test belongs in Milestone 9,
and a tunnel would only partly prove it while adding an account and terms to manage. The build is arranged so that the
move to a hosted server is a URL change and nothing more:

- **The URL is the only per-environment value.** It is baked into the build at export time in a generated, git-ignored
  file (`build_config.generated.cfg`) that `ServerConfig` reads after `CV_SERVER_URL` and before the project setting.
  `ServerConfig` has no LAN-specific logic, and an `https://` URL works without special-casing.
- **Cleartext is enforced at export, not in game code.** The Android Gradle build adds
  `android:usesCleartextTraffic="true"` through a manifest overlay that only the debug variant merges
  (`tools/android/overlay/standardDebug/`). A release export gets Android's default, which refuses cleartext;
  `tools/android/check_cleartext.sh` fails if anything a release build picks up allows it, and checks a built APK's
  manifest. The one game-code rule is the token guard: `HttpApiClient` sends the permanent device secret over plain
  http to a non-local host only when `OS.is_debug_build()` (a release build keeps "https, or this machine").
- **Cleartext exposes the device token on the wifi.** A debug build sends the account's permanent bearer token (and the
  QA token, if used) over plain http, so anyone who can see the wifi traffic can read it. `build_debug.sh` therefore
  refuses an http URL that is not on a private network. This is accepted for a home test until Milestone 9.
- **`--check-server`** calls `/health` on the baked-in URL and prints the build label, the URL and the result, for
  `http://` and `https://` alike. Debug builds show the same check on screen. Milestone 9 reuses it from a built client.
- **LAN binding is a setting, not a code change.** The server listens on `127.0.0.1` unless `LISTEN_HOST` says
  otherwise (for example `0.0.0.0`). While it listens on the network, the server refuses to start with the QA API
  enabled and the public local QA token (`PUBLIC_DEV_QA_TOKEN`), and `tools/local/dev.sh` refuses it earlier. The QA API
  stays off, or protected by a private token that is not in the repository. This replaces the old `0.0.0.0` default.
- **Debug builds point at the LAN; release builds are expected to point at the hosted HTTPS URL in Milestone 9.**
  `tools/android/build_release.sh` already insists on an `https://` URL and a signing key from environment variables.

Setup and troubleshooting are in `docs/android.md`.

## 8. How clients get updates

### F1. Filtered snapshot, foreground polling, push when closed (two-way except the view contract)

**View.** `GET /games/:id/view` returns everything this seat may know right now: its realm, the units it can
see, visible infrastructure and terrain, delivered messages, the market, plus `revision` and `serverTime`.
The server builds it from the world and the seat's knowledge (intel levels and vision). The view is a full
snapshot, since it is tiny at this scale. `GET /games/:id/view?since=<n>` answers `{ unchanged: true, revision,
serverTime }` and nothing else when `<n>` is the game's current revision, and the full view for any other `<n>`;
the revision is global (decided 2026-11-07), so this reveals only what every view already does. The client sends
`since` once it holds a view. Every view's `map.version` tags its `spaces`, `terrain` and `deposits` (#395), which never change after creation; `?map=<version>` (sent with `since` once a view is held) makes the server leave all three out when the tag matches, and the client takes them from the view it holds (#341). `places` and `edges` stay in every view, since towns and roads change. Deltas are added only if needed. The view also carries `refreshIntervalMs`, the QA override of the client's refresh interval for a
sandbox game (null when unset; the QA route bumps the revision, so a polling client sees it).
It also carries `clockSpeed` (the game clock's multiplier, above 0) and `clockPaused`, the same for every seat and not hidden
information. The client advances game time at that speed between views and holds it while paused. A speed or pause change moves the
revision, so the `unchanged` reply (time only) never leaves the client with a stale speed.

**Movement rendering.** For each visible moving unit the client receives the current edge, departure and arrival
times, and animates locally from the synchronized server clock. For allied units inside vision (decided 2026-10-31), send the
current edge, the next arrival and the unit's destination. Enemy units are shown by position only.

**Transport.** While the app is in the foreground, poll every 15 to 30 seconds, plus on resume, with an
in-flight guard and revision check so a late response never overwrites newer state. Events here arrive in
minutes to hours and motion is interpolated, so streaming adds mobile-lifecycle complexity for little gain.
A WebSocket or SSE channel can be added later without changing the view.

**Push.** When the server settles an event that matters to a seat (a message delivered, a siege warrior
seen, a hold under attack; not a vote, whose target gets an in-game notice only, decided 2026-12-11), it sends a push through the platform
service (Firebase Cloud Messaging for Android). The notification text must reveal only what that seat is already allowed to know.

**Push implementation (decided 2026-11-07 for Android, issue #57; details in `docs/push.md`).** Sent through FCM HTTP v1
from the server. The settle writes a `push_outbox` row in its own transaction and a dispatcher sends after the commit,
outside the game lock, so a slow push service never delays a settle. The push goes to the recipient seat only, when the
message is received, with fixed generic text.

**Push client plugin (issue #125).** godot-x/firebase **3.1.0** (MIT; commit `188d9ed`), Core and Messaging only
(Analytics and Crashlytics off), kept behind `scripts/push/push_service.gd`. The Android parts are vendored
(`third_party/godotx-firebase/3.1.0/` and `addons/godotx_firebase/`, pin and checksums in `docs/push.md`), so a build
does not need the upstream repository; Google's Firebase libraries still come from Maven. The plugin does not pass tap
data to GDScript, create a notification channel or delete the token, so `push_service.gd` does those through Godot's
`AndroidRuntime` and `JavaClassWrapper`, with no native code of ours (designer's choice 2026-11-25). Known gap,
accepted for the Milestone 2 debug builds: the plugin writes the device token to logcat (#186). **Fallback** if the
plugin stops working: a thin custom Android plugin (about 100 to 250 lines of Kotlin), changing only that one script.

### F2. Commands with idempotency keys (one-way)

Every command (`send order`, `send message`, `offer trade`, ...) carries a client-generated UUID; the server
remembers recent keys per account and returns the original result on a repeat. Mobile networks time out
after the server has already acted, and a retry must never launch a second bearer.

**Errors and versions.** One error shape with stable codes. The client sends its version; the server can
refuse an out-of-date client with a clear "update required" code, because a month-long game will outlive
several client releases.

**As built (M1-T7).** The client shell is `scripts/net/` (`ApiClient`, `ApiResult` with a `kind` for network, timeout,
unauthorized, client error, server error and bad JSON, `HttpApiClient` with one overridable `_transport` and the
`X-Client-Version` header, `ServerConfig`), `scripts/game/` (logic in `RefCounted` classes: `ServerClock`, `ViewPoller`,
`GameService`, `MessageDraft`, `Inbox`, `MapLayout`, `GameView`) and thin screens in `scripts/ui/`. The server URL is
the `CV_SERVER_URL` environment variable, then the project setting `cooperative_vassals/server_url`, then
`http://127.0.0.1:3000`. The poller refreshes every `CV_REFRESH_SEC` seconds (0.5 to 60, default 5 for now; the 15 to 30 s above is the
mobile target), or the sandbox game's `refreshIntervalMs` when the view carries one (set by the QA `refresh` command). Two authenticated routes were added: `GET /games` (the caller's seats as `{gameId, seat, seatCount}`, and since #304 `removed`; the
client offers every other seat index as a recipient, labelled "Seat N") and `POST /games/:id/messages` (body `{toSeat,
body, idempotencyKey}`; the sender seat comes from the account's seat, never the request, and a non-member gets the same
`game_not_found` 404 as an unknown game). A command retry after a timeout reuses its idempotency key.

**Network loss (issue #42).** A red `ConnectionBanner` (`scripts/ui/connection_banner.gd`) at the top of the picker and the
game screen shows while requests fail with a network, timeout or 5xx result and hides on the next success; other failures
stay in the screen's status line. The game screen keeps polling at its normal interval; the picker reloads the game list
at the client's default poll interval while the server cannot be reached. Neither backs off; the picker's reloads cost the
server no more than a game screen polling at that default. Any other server answer (bad JSON, 4xx, 401, a refused
redirect) hides the banner, since something answered; after a redirect the picker waits for the player to tap Reload. A send is never resent by itself, so a send that cannot get through says "Message not sent"
in the status line instead of showing the banner.

**Phone layout (decided 2026-11-12, issue #59).** On a phone one UI unit is one Android dp: `main.gd` sets the window's
content scale size to the window size divided by `dpi / 160` (`scripts/ui/touch_layout.gd`). PC windows keep the
`project.godot` stretch settings (`canvas_items`, `expand`). Handhelds run in portrait. Each frame on a phone the screens
are inset away from the display safe area (camera cutout, system bars) and the on-screen keyboard height. The reported
height counts only for a `LineEdit` (`scripts/ui/keyboard_height.gd`, #439), so another kind of text field needs adding
there. Buttons and
text boxes are at least 48 dp in both directions. The game screen puts the composer in the bottom row, so it sits just
above the keyboard. While the keyboard is open the map stays visible but ignores taps (#235). The debug server check is
a top strip above the screens. Later touch UI (Milestone 3) builds on these dp units.

**As built (M3-T6).** The view also carries `vision`, the spaces in the viewing seat's vision in map order, so the client
draws fog without knowing the vision ranges; it follows from the seat's hold and own units alone (designer, 2026-11-29).
`GameView` parses terrain, roads, vision, own, allied and enemy units and intel as strictly as the older fields.
`MapView` draws pointy-topped hexes read from the space ids (`MapLayout`: an id is the hex "q,r"). A unit is drawn in
the view's `space`. A rising or draining intel level does not move the revision, so the client works the shown percent out from
`level`, `changesAt` and the server clock. Orders: `OrderDraft` holds the selected unit and destination, the `OrderBar`
row confirms, and `GameService.send_order` reuses the idempotency key on a retry of the same unit and destination; a new
destination for that unit gets a new key, as does an order given up by Cancel or by leaving the
screen.

**As built (#391, visual style).** Why it looks as it does is in `docs/style.md`.

- `GamePalette` holds every colour of the menus and the map; `test_style_rules.gd` fails on a colour anywhere else in
  `scripts/ui/`. The eight player colours go by seat.
- `GameTheme` builds the one theme from it. Each screen calls `GameTheme.apply` once: in the seat's colour inside a
  game, in stone outside one. A control that is more than a plain button, label or panel names a variation.
- `MapGround` paints terrain, roads, hex edges and fog (`map_ground.gdshader`) and the trees and hills into one picture,
  a pixel per pixel of art, and shows it at the camera's zoom. It paints again only when the terrain, capital, places,
  roads or vision change, so panning and zooming cost nothing. `MapRoads` says which sides of a hex have a road.
- `MapSprites` cuts the pictures out of `assets/toen/tiles.png` when they are first needed, gives them a player's
  colours and keeps them. Licences: `assets/CREDITS.md`.
- `CreditsScreen` (#517), opened from the list of games, shows `assets/CREDITS.md` (exported by name in both
  presets) and takes the other licences from the engine at run time. The push plugin and the libraries it adds to the
  Android app are listed in `credits/` (exported by name), which tests hold to the vendored plugin and its export script.

**As built (#353, clicking a unit).** `MapView.space_tapped` carries the hex and, for a mouse click on an own unit's
disc, that unit's id (`MapView.own_unit_at`). A touch is told apart by the emulated mouse event's device,
`InputEvent.DEVICE_ID_EMULATION`, and names no unit. With nothing selected, `OrderDraft.tap` selects the unit named,
or the first own unit in the hex for an empty id. With a unit selected, a click is always the destination hex. Allied,
enemy and "+N" discs and progress markers name none.

**As built (#233, unit routes).** No view carries a route. The selected moving unit's line is worked out on the client
(`scripts/game/route_finder.gd`): the server's current hop, then the same least-time search as `movement.ts` from the
space that hop ends in, with ties settled by the order of the view's spaces. The line runs to the destination, inside
and outside vision (changed 2026-12-19 from "cut at the edge of vision": a unit sees one hex around itself, so away from
the hold the cut line was about one and a half hexes long; terrain, roads and road conditions are public and the player
chose the destination, so the full line reveals nothing new). The client copies `unit_seconds_per_hop`,
`rough_terrain_time_percent` and `road_time_percent`; the server contract test writes them and a table of path cases to
`tests/contract/` (`travel_numbers.json`, `path_cases.json`), which the client tests run. A game's own ruleset cannot
differ in these three: no route creates a game with overrides, and only the current ruleset version loads. Revisit if a
game may set them, or if routes come to depend on things the client cannot see (Milestones 6 and 8): then the server
would send the route. Likewise, if road damage outside vision is ever hidden from players (undecided), the route must
use only what the player knows.

**As built (#363, route preview).** While an order has a unit and a destination and is not yet sent, `MapView` draws a
dashed line along the route it would give (`MapView.preview_route_points`), over the solid line of a route being
followed, which is in the player's colour; the preview is white, so it shows where the two share hexes (#586). It is `RouteFinder.fastest_path` from the unit's `space`, which for a moving unit is the hex it is leaving:
that is where `applyDestination` (`server/src/world/units.ts`) plans a new order from, so a preview that goes back the
way the unit came is right. The unit may have moved on when the bearer reaches it, so for a moving unit it is an
estimate. It is worked out again only when the view, unit or destination changes.

## 9. Server stack

### G1. TypeScript on Node (two-way)

Strict TypeScript for a simulation with many entity kinds, matching the strict-typing rule on the client.
Fastify for HTTP, `pg` (node-postgres) with plain SQL behind the storage module, and `node --test` plus an injected clock for tests. Decided in M1-T1 (2026-11-02): Node 24 (pinned in `.node-version`) runs the `.ts` files directly by
stripping types, so there is no build step; `tsc --noEmit` in `npm run lint` and CI does the strict type-check.
This limits TypeScript to erasable syntax (no `enum`) and needs `.ts` extensions in imports. Revisit if the Docker
image (#43) or a dependency needs compiled output. The simulation core is a pure module
with no I/O: `(state, events, clock, rng) -> state`.

## 10. Testing and QA tooling

### 10.1 Automated tests that follow from this design

- Simulation unit tests: pure, deterministic, a fake clock; "advance 30 days" is a normal test.
- View-filter tests for every hidden-information rule in `docs/design.md`: for each rule, a test that the
  secret field is absent from another seat's view.
- HTTP tests with `inject()`; storage tests against a real Postgres, including two concurrent settles on one game.
- Headless end-to-end scripts driving the real client against a real server; and a hand click-through per
  milestone.

### 10.2 QA tooling for a solo tester (decided 2026-10-31)

A solo tester has to play several seats, control time and set up situations quickly, so QA tools are a
first-class part of the server, not an afterthought.

**One rule.** Every QA action is a command into the normal simulation, recorded in the event log as an event
with actor `qa`. QA never edits tables behind the simulation's back. This keeps the world consistent and
replays deterministic, and a bug found with QA tools can be reproduced.

**Capabilities.**
- **Time:** pause, set speed, advance by a duration (running the normal settle loop), jump to a timestamp. Built
  on the `GameClock` (A3).
- **World:** spawn or remove units; spawn a raider or a siege now; start the final battle; set stockpiles; damage
  or repair a tile; choose the map seed when creating a game; kill or kick a seat.
- **Knowledge:** view as any seat; a reveal-all god view; set intel directly.
- **Orders:** apply an order instantly (no bearer), deliver a bearer now, destroy a bearer.
- **Checkpoints:** save and restore a named snapshot of a game's state.
- **Scenario fixtures:** a JSON file describing a world setup, loaded into a sandbox game with one command.
  Automated tests load the same files, so a hand-built scenario is also a regression test.
- **Seat switcher:** one client can act as any seat of a sandbox game and flip between them to see each
  player's fog.

**Safety.**
- QA commands work only on games created with a `sandbox` flag, stored in that game's config snapshot (A4).
  They never work on a real game; real games are only repaired by separate, narrower admin commands (pause,
  kick, restore from backup).
- The QA routes are not registered at all unless an environment variable enables them, and then need a token.
  The production deployment leaves them off.
- QA changes are security-sensitive: each gets a `/security-review` in addition to the normal code review.

**As built (M1-T6).** `QA_ENABLED=true` with a `QA_TOKEN` of at least 16 characters registers `/qa/*` (otherwise the
routes do not exist and answer 404; a shorter token fails config validation). The `X-QA-Token` header is compared
by SHA-256 digest with `timingSafeEqual`; a missing and a wrong token get the same 401, and QA routes are limited
per client IP (`QA_RATE_LIMIT`, default 60 a minute) before the token is checked. Routes: `POST /qa/games` (3
account ids, optional map seed), `GET /qa/games` (sandbox games only), `POST /qa/games/:id/{pause,resume,speed,advance,
deliver}`, `GET /qa/games/:id/view/:seat`. Clock changes run through the settle path and write an `event_log` row
with actor `qa`; game creation and deliver-now are `qa` events (`qa_create_game`, `qa_deliver_now`) that the
settle loop processes. Deliver-now cancels the bearer's pending arrival and delivers at the current game time.
Migration 0005 makes `games.sandbox` immutable. The CLI is `npm run qa -- --help` (`QA_URL`, `QA_TOKEN`).

**As built (M3-T5).** Units, orders and fog (#200). Routes, behind the same token, rate limit and sandbox check:
`POST /qa/games/:id/units` (`kind` `soldier|scout` with `seat`, or `enemy`, a raider, with none, and `space`),
`POST /qa/games/:id/units/:unit/remove` (a unit or a raider), `POST /qa/games/:id/units/:unit/order` (`destination`),
`POST /qa/games/:id/intel` (`seat`, `space`, `percent` 0 to 100) and `GET /qa/games/:id/reveal`. Each change is a `qa`
event (`qa_spawn_unit`, `qa_remove_unit`, `qa_order`, `qa_set_intel`) whose payload holds the new ids. A refused one
is rolled back and not logged. The CLI commands are `spawn`, `remove`, `order`, `intel` and `reveal`. Designer,
2026-11-29: a QA order counts as an order sent now, so it takes the unit's next sequence number, an `orders` row and no
bearer, and an older order on the way is ignored. Set intel follows the normal rules from the set level: it rises
under the seat's Scout and drains otherwise, so uncovered full intel reveals only until game time moves (pause first),
and nothing outside vision. Raiders are seatless. Reveal-all (`world/qa-reveal.ts`, imported only by the QA
routes; the per-seat view has no switch for it) shows units, raiders, bearers with real destinations, orders, every
seat's vision and intel, and messages without bodies.

**As built (M4-T5).** Kicks and frozen seats (#303). Routes, behind the same token, rate limit and sandbox check:
`POST /qa/games/:id/seats/:seat/kick` (no body fields), `POST /qa/games/:id/seats/:seat/last-opened` (`idleMs`) and
`GET /qa/games/:id/frozen-seats` (`[{seat, reason}]`, after settling). The two POSTs are `qa` events (`qa_kick_seat`,
`qa_set_last_opened`); the CLI commands are `kick`, `opened` and `frozen`. An unknown seat is 404 and a seat no account
holds 409 `seat_empty`, with nothing changed or logged. The kick is `kickSeat` with the reason `qa` (designer,
2026-12-13), so it is permanent for that account in that game. Designer, 2026-12-13: the last-opened time is given as
idle time before the current game time (400 `idle_too_long` past the game's age) and the seat's pending inactivity check
moves to that time plus the grace period, so an overdue seat is kicked in the same call, logged as the usual `system`
`seat_inactivity` check. A client that keeps polling the seat's view counts as opening it again.

**As built (#466).** Raid now. `POST /qa/games/:id/units/:unit/raid` (no body fields, CLI `raid <game> <raider>`),
behind the same token, rate limit and sandbox check, is a `qa` event (`qa_raid`) that runs the raider's own raid code
(`raids.ts`), so a fighting raider does nothing and protection starts a battle (#441). It is an extra raid: the queued
raid times stay. The answer's `raid` holds `target`, `damaged`, `movedTo`, `fighting` and `hit` (#507). Nothing happens
when the raider fights, is unprotected with nothing in reach to raid, or is protected and cannot reach a protecting
Soldier.
An id that is no raider of the game is 404 `raider_not_found`, with nothing changed or logged.

**As built (#502).** Set a supply. `POST /qa/games/:id/seats/:seat/supply` (`good`, `amount`; CLI
`supply <game> <seat> <good> <amount>`), behind the same token, rate limit and sandbox check, is a `qa` event
(`qa_set_supply`). Any seat of the game, empty and frozen ones too. The amount is a whole number from 0 to the game's
cap; anything else and an unknown good are 400, an unknown seat 404, with nothing changed or logged.

**As built (#503).** Send a Wagon. `POST /qa/games/:id/seats/:seat/wagon` (`from`, `to`, `cargo`: a list of `good`
and `amount`; CLI `wagon <game> <seat> <from> <to> <good>=<amount>...`), behind the same token, rate limit and sandbox
check, is a `qa` event (`qa_send_wagon`). `from` and `to` are the seat's own hold or one of its own towns and differ;
amounts are whole numbers from 1 to 1,000,000; the cargo comes from no store. The answer holds `wagonId`. A refused
request changes and logs nothing.

**As built (#504).** Stock a town. `POST /qa/games/:id/seats/:seat/town` (`space`, `goods`: a list of `good` and
`amount`; CLI `town <game> <seat> <space> <good>=<amount>...`), behind the same token, rate limit and sandbox check, is
a `qa` event (`qa_stock_town`). The town must be the seat's own; amounts are whole numbers from 1 to 1,000,000. The
goods come from no store and go in as a delivery does: line storage first, the rest into the pool.

**As built (M1-T8).** Local run: `docker-compose.yml` (Postgres 16, named volume `cv-pgdata`, port bound to 127.0.0.1) and `tools/local/dev.sh` (`up`, `down`, `qa`, `logs`); the server runs on the host. The steps are in `docs/local-run.md`.

Notes on the QA API. (a) The QA rate-limit key is the client IP, which is only trustworthy when `CLIENT_IP_HEADER` is
set solely behind a proxy that overwrites that header; otherwise a caller can spoof it. The QA limiter runs even
when `RATE_LIMIT_ENABLED=false`. (b) Deliver-now skips the remaining hops with no side effects (the cancelled arrival
and skipped spaces are recorded in the event log outcome), so the bearer appears to teleport in the view; once
events happen along a route (ambushes, tolls) this needs rethinking. (c) The sandbox-immutable trigger protects
against accidents by the app's database role, not against someone with database owner rights.

**Where it lives first.** A server QA API plus a command-line tool. It is cheap to build, scriptable, and used
directly by automated tests and end-to-end scripts. A debug panel in the Godot client, built on the same API,
comes later.

**Suggested priority (inputs to the roadmap).**
- *Must, early:* time control, view-as, instant order, spawn unit, sandbox flag, and the command-line tool. The
  reveal-all view became a Must in Milestone 3 (built, #200).
- *Should:* checkpoints, scenario fixtures, forced siege and raider spawns.
- *Later:* the Godot debug panel.
- *Stretch goal, very low priority:* scripted bots that play filler seats (train, trade, answer messages). Do
  not build or plan around bots unless the designer says otherwise. The seat switcher is the intended way to
  playtest alone.

## 11. Riskiest unknowns (inputs to the roadmap)

1. **Lazy event simulation with per-seat filtered views.** The architecture's core; it must exist, ugly, in the
   skeleton.
2. **A real host, HTTPS from Godot, a Postgres container on that host and a restore.** Deliberately deferred to the first
   deployment milestone; retired then, not in the skeleton.
3. **Push notifications from a Godot Android build.** Godot has no built-in push; it needs a plugin and
   Firebase. Treat as a spike with its own milestone.
4. **Godot Android export and signing from Windows.** Export, signing and the phone-to-PC connection are built in
   Milestone 2 (see E2 and `docs/android.md`); the on-phone check is done by the designer.
5. **Time-scaled testing** (a month in minutes) of a pause/speed clock.
6. **Map generation** for 4 or 8 players (holds placed by per-player slices) with the three-ring constraints.
7. **Touch UI for a map with fog.** Not architecture, but the slowest to iterate on.

## 12. Lessons checklist (from the earlier project's `docs/lessons.md`, used as pitfalls, not defaults)

| Lesson | Where it lands in this design |
|--------|-------------------------------|
| `localhost` hangs in Godot (IPv6) | Client defaults to `127.0.0.1` |
| One class owns `HTTPRequest`, one result type, timeouts | Client API layer (F1, F2) |
| Late responses overwrite newer state | Revision on every view; generation counter in the poller |
| Background refresh overwrites typing | Message and order drafts keep a baseline and are not replaced while editing |
| Never silently re-register after a 401 | Clear the saved identity and tell the player (D1); email recovery arrives in milestone 10 |
| Count down on the server clock | Mandatory here: all travel times and ETAs use server time (A3, F1) |
| Logic out of scene scripts | Same rule; the view is rendered by thin scene scripts |
| Two clients on one machine; headless e2e driver | Needed for co-op testing from the skeleton on |
| Zero-test = fail; strict typing; `.uid` files | Already in the repo tooling |
| App factory without listening; inject clock | G1 |
| Derive state, idempotent operations | F2, and derive ETAs and views rather than storing them |
| SQLite single-writer rules and backup API | Superseded by B1 (Postgres); the lessons that still apply are "serialize check-then-write steps" (advisory lock) and "test races against a real database" |
| Hash tokens; constant-time admin check; no admin route when unset | D1 and the admin tools |
| One error shape; 404 for hidden things | F2 and the view layer. A hidden entity must look the same as a nonexistent one |
| Env-only, validated config | Separate from per-game rules config (A4) |
| Host needs always-on, volume, one instance, HTTPS | E1 |
| Build tools, non-root volume, healthcheck, image CI job | E1 |
| Review each milestone; click through by hand | Workflow rules |
| Extras inflate milestones; deploy early; scope in the issue | Roadmap rules (Must / Should / Later) |
