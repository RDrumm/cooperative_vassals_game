# Architecture – Co-op Siege Game (working title)

Last updated: 2026-10-31 | Status: draft for approval (step 2). Design rules live in `docs/design.md`; this
document only covers how to build them. Feature IDs (MH-, WL-, OQ-) refer to that document.

**Reading guide.** Each decision below is marked **one-way** (expensive to change once built on) or
**two-way** (cheap to change later). The one-way ones are where review effort belongs.

## 1. What this game demands of the architecture

These requirements come from `docs/design.md`, not from any earlier project.

1. **A shared world that keeps running with nobody online.** Raiders spawn, bearers arrive, fights resolve and
   a hold can fall at 3 a.m. (Continuous real time, decided 2026-10-31.)
2. **Hidden information is the core mechanic.** Each player sees a different world (fog, vision, intel,
   hidden stockpiles, hidden pool, hidden siege schedule). A single leaked field breaks the game.
3. **Slow cadence, long duration.** Events happen over minutes to hours. A game lasts about a month, so losing
   state or corrupting the world is catastrophic, and a one-hour outage must not change who wins.
4. **Small scale.** 4 to 12 players per game, probably few games at a time. Throughput is irrelevant;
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
| A2 | Simulation style | Event-driven over a graph of spaces, lazily caught up to "now", deterministic from a seed | One-way |
| A3 | Game clock | A `GameClock` abstraction (wall time plus pause and speed), never raw `Date.now()` in rules | One-way |
| A4 | Per-game config | Rules/config snapshot stored on each game at creation | One-way |
| B1 | Persistence | Managed Postgres behind a storage interface; the world is loaded per settle, not cached; provider still to choose (see B1) | Two-way (if the interface is kept) |
| C1 | Timed messages | A bearer is a unit in the simulation that carries the message; delivery is an event | One-way |
| C2 | Order sequencing | Per-target-unit sequence numbers assigned by the server at send | One-way |
| D1 | Identity | Account (device-bound secret + recovery code) separate from Seat (realm) | One-way |
| E1 | Hosting | One always-on container with a persistent volume on a managed host | Two-way |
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

**Map.** Spaces form a graph (hex or region cells; edges are movement links, roads are edge attributes).
Movement means hopping edges. "Position" is derived from the current edge, departure time and arrival time. No
continuous 2D physics.

**Events.** The world is state plus a time-ordered queue of events: unit arrives at a space, combat interval
elapses, raider spawns or expires, intel level crosses a threshold, upkeep and production tick, recurring
trade fires, bearer delivers, siege spawns, inactivity timer fires. Processing an event may schedule more.

**Catch-up.** Before any read or write, the server settles every event with a timestamp at or before "now"
(per game, serially). A timer also wakes the process for the next event so notifications and hold
destruction do not wait for someone to open the app. Correctness never depends on the timer: if it is late,
or the server was down, the next request settles the backlog in timestamp order.

**Determinism.** One seeded PRNG per game; the seed and RNG state are persisted. Same state, same events and
same seed give the same outcome. This makes bugs reproducible and a 30-day game testable in milliseconds.
Combat rolls come from this PRNG when their event runs, in event order, never from request order.

**Encounters.** Because movement is hop-based, "a raider and a bearer meet" is an event at a space's entry
or when a battle starts there. There is no need to predict intersections on continuous paths.

**Concurrency.** One writer per game, enforced with a Postgres advisory lock on the game id taken inside the settle transaction. Different games can proceed independently. A settle loads that game's rows, processes events and commits; nothing authoritative is cached between settles, so a live edit made in a database client is picked up at the next settle.

**Rejected:** fixed ticks (decided against), because events are sparse and a tick loop does nothing for hours.
Per-request-only simulation with no timer (cannot send pushes or run events at all while nobody is online).

### A3. GameClock (one-way)

Rules use an injected `GameClock` that converts wall time to game time. It supports pause and a speed
multiplier. Uses: (1) end-to-end tests that run a month in minutes; (2) the admin pausing a game after an
outage ("compensation"); (3) fast playtests. Adding this abstraction late means finding every timestamp.

Rule: all stored timestamps are UTC, and all durations are in game time. Clients receive the server's current
game time with every response and compute offsets from it (never trust the device clock).

### A4. Rules/config snapshot per game (one-way)

Because numbers are tunable config, changing a number must not alter games already running. At creation, a
game stores its full resolved config (a ruleset version plus values). Tuning produces a new version; old
games keep theirs. Cheap now, painful to retrofit.

## 4. Persistence

### B1. Managed Postgres behind a storage interface (two-way, if the interface is kept)

**Recommendation.** Postgres, loaded per settle. A settle opens a transaction, takes the game's advisory lock,
loads that game's rows (hundreds of spaces, dozens of units, a few thousand events a month: cheap), processes
events, writes the changes and appends to the event log, then commits. There is no long-lived in-memory world.

**Why this replaced the earlier SQLite recommendation (2026-10-31).** The designer needs to inspect and
repair a live server with a normal database client such as DBeaver. A SQLite file on the server's volume
cannot be edited safely while the server runs (single writer), and an in-memory world would ignore or
overwrite hand edits anyway. Postgres accepts a direct client connection, and loading per settle makes
an edit between settles take effect. Scale was never the deciding factor: 4 to 12 players per game fits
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

**Provider (decided 2026-10-31, to be verified): Neon Free for the skeleton, playtests and early milestones.**
Only the storage module and a connection string depend on it, so this is two-way. Conditions:
- **Verify the official terms before relying on it** (third-party sources disagreed): the storage and compute
  allowances, when compute suspends, restore/backup retention, and whether connections are rate-limited. The
  walking-skeleton deploy task starts with this check and records the real numbers here.
- **Use transaction-scoped advisory locks only** (`pg_advisory_xact_lock`), never session-level ones, so the
  code also works through a pooled connection endpoint.
- **Expect cold starts.** A suspended compute wakes on the first query. The server must tolerate a slow first
  query after idle (retry with a short timeout) and the scheduler's timers must not assume instant database
  access. Measure how often timers wake the database against the free compute-hour allowance.
- **Insurance.** A nightly `pg_dump` to storage outside Neon, plus a restore drill, before any game with
  other players. The free plan is not trusted as the only copy of a month-long game.
- **Upgrade trigger.** Move to a paid plan before the first real month-long game with outside players, or
  sooner if the allowances are hit.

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
  offer. Destruction is an event; the payload is discarded, the sender is not told, and the bearer is
  replaced after the configured period.
- The sender may be shown an *estimate* of arrival (computed from the current route), never a promise.
- The message table holds sender seat, recipient seat, body, `sent_at`, `delivered_at` (null until delivered).
  Every read API for a recipient filters `delivered_at IS NOT NULL`. The body never leaves the server before
  delivery, so the delay cannot be bypassed by reading the network traffic.

**Message content and the seat.** Messages address a *seat*, not an account, so a replacement player (MH-13)
finds the inbox. See question Q-A1 below.

### C2. Order sequencing (one-way)

When a player sends an order to a unit, the server assigns the next sequence number *for that unit*. An order
applies when its bearer arrives *and* all earlier orders for that unit have been applied or dropped. A
destroyed bearer drops its order and releases the later ones. Orders are validated twice: at send (against the
sender's own live view) and at application (the unit may have died or the order may no longer be possible).

## 6. Identity, accounts and seats

### D1. Account separate from Seat (one-way)

**Account** = a person: id, display name, a device-bound secret (stored as a hash), and a recovery code.
**Seat** = a realm in one game, which at any moment is held by zero or one account. Replacement changes the
seat's account; everything the game tracks hangs off the seat. Kicks are recorded against (game, account) so
a kicked person cannot rejoin that game.

**Why not anonymous per-device tokens only.** A lost, reset or replaced phone would lock a player out of a
month-long game, and they would then look like an inactive player. Recovery must exist from day one.

**Recommendation.** Server-issued account id plus secret on first run; a recovery code shown once at
registration; a "move to new device" flow using that code. Email or third-party sign-in is Later: it needs
an email service or store-compliance work and is not needed for small friend groups.

**Game membership.** Games are created by a host and joined by invite code. The host sets the player count
(4 to 12); the server generates the map from a seed once the roster is fixed and the game starts. How joining and
starting work in detail is a design question (Q-A2).

## 7. Hosting

### E1. One always-on container with a persistent volume (two-way)

**Needs.** Always on (the simulation must run with nobody online); one instance per database; a persistent
volume for anything the app itself stores; a reachable Postgres; HTTPS; push sending; low monthly cost; managed deploys.

**Recommendation.** A managed container host with volumes (Fly.io is the obvious fit at this budget; others
exist). Build one Docker image that is host-agnostic, and keep host files in `deploy/<host>/`. It is two-way
because the image and the storage interface keep the host swappable.

**Operational requirements.** A health endpoint; a deploy that tolerates a brief restart (restart implies
catch-up, which the simulation is built for, and nothing is lost because state is never cached); an admin way to pause/resume a game and to read the event log;
backups to storage off the host; an uptime alert.

**Deploy early.** Hosting is a walking-skeleton item, not a final-milestone one, because HTTPS from Godot and
a persistent volume are among the riskiest unknowns.

## 8. How clients get updates

### F1. Filtered snapshot, foreground polling, push when closed (two-way except the view contract)

**View.** `GET /games/:id/view` returns everything this seat may know right now: its realm, the units it can
see, visible infrastructure and terrain, delivered messages, the market, plus `revision` and `serverTime`.
The server builds it from the world and the seat's knowledge (intel levels and vision). Start with a full
snapshot, since it is tiny at this scale; add `?since=revision` deltas only if needed.

**Movement rendering.** For each visible moving unit the client receives the current edge, departure and arrival
times, and animates locally from the synchronized server clock. For units belonging to others, send only the
current edge and the next arrival, **not the final destination or later route**, because destinations of allied
units are hidden information (see Q-A3).

**Transport.** While the app is in the foreground, poll every 15 to 30 seconds, plus on resume, with an
in-flight guard and revision check so a late response never overwrites newer state. Events here arrive in
minutes to hours and motion is interpolated, so streaming adds mobile-lifecycle complexity for little gain.
A WebSocket or SSE channel can be added later without changing the view.

**Push.** When the server settles an event that matters to a seat (a message delivered, a siege warrior
seen, a bearer lost, a hold under attack, a vote started against you), it sends a push through the platform
service (Firebase Cloud Messaging for Android). The notification text must reveal only what that seat is already allowed to know.

### F2. Commands with idempotency keys (one-way)

Every command (`send order`, `send message`, `offer trade`, ...) carries a client-generated UUID; the server
remembers recent keys per account and returns the original result on a repeat. Mobile networks time out
after the server has already acted, and a retry must never launch a second bearer.

**Errors and versions.** One error shape with stable codes. The client sends its version; the server can
refuse an out-of-date client with a clear "update required" code, because a month-long game will outlive
several client releases.

## 9. Server stack

### G1. TypeScript on Node (two-way)

Strict TypeScript for a simulation with many entity kinds, matching the strict-typing rule on the client.
Fastify for HTTP, `pg` (node-postgres) with plain SQL behind the storage module, and `node --test` plus an injected clock for tests. Verify at task time how the pinned Node version runs
TypeScript (directly or through a build step) and pin whichever is chosen. The simulation core is a pure module
with no I/O: `(state, events, clock, rng) -> state`.

## 10. Testing approach that follows from this

- Simulation unit tests: pure, deterministic, a fake clock; "advance 30 days" is a normal test.
- View-filter tests for every hidden-information rule in `docs/design.md`: for each rule, a test that the
  secret field is absent from another seat's view.
- HTTP tests with `inject()`; storage tests against a real Postgres, including two concurrent settles on one game.
- Headless end-to-end scripts driving the real client against a real server; and a hand click-through per
  milestone.

## 11. Riskiest unknowns (inputs to the roadmap)

1. **Lazy event simulation with per-seat filtered views.** The architecture's core; it must exist, ugly, in the
   skeleton.
2. **A real host, HTTPS from Godot, a Neon connection from the host and a restore.** Found late last time. Includes Neon Free's cold starts and allowances.
3. **Push notifications from a Godot Android build.** Godot has no built-in push; it needs a plugin and
   Firebase. Treat as a spike with its own milestone.
4. **Godot Android export and signing from Windows.**
5. **Time-scaled testing** (a month in minutes) of a pause/speed clock.
6. **Map generation by slices** for 4 to 12 players with the three-ring constraints.
7. **Touch UI for a map with fog.** Not architecture, but the slowest to iterate on.

## 12. Lessons checklist (from `docs/lessons.md`, used as pitfalls, not defaults)

| Lesson | Where it lands in this design |
|--------|-------------------------------|
| `localhost` hangs in Godot (IPv6) | Client defaults to `127.0.0.1` |
| One class owns `HTTPRequest`, one result type, timeouts | Client API layer (F1, F2) |
| Late responses overwrite newer state | Revision on every view; generation counter in the poller |
| Background refresh overwrites typing | Message and order drafts keep a baseline and are not replaced while editing |
| Never silently re-register after a 401 | Account recovery flow (D1); clear and tell the player |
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

## 13. New design questions raised by the architecture

These are not decided. Resolve them before the roadmap tasks that need them.

- **Q-A1.** When a seat is taken over, does the replacement see the old messages (sent and received), or only
  new ones? I recommend: they inherit the realm's map knowledge and see the inbox, because a replacement who
  cannot read what allies promised cannot continue the game.
- **Q-A2.** How are games created, joined and started? Who starts them, and does it need all seats filled? Can
  seats be left empty (as frozen realms) at the start? Can a game start with fewer than the chosen count?
- **Q-A3.** What do players see of allied units' orders and destinations? Recommended: only position and the
  current hop, never the final destination.
- **Q-A4.** What happens if the server is down for a long time? Recommended: the admin can pause the game
  clock and resume it; the design should say whether a pause is announced to players.
