# Running everything locally

Local development only: the server and Postgres on your own PC. No hosting, TLS or backups. Run every command in
Git Bash (Windows), from the repository root. Opening the Godot windows is Windows-only.

## One-time setup

1. Install Docker Desktop and start it.
2. Install Node from `.node-version` (24.20.0 or newer). The first `up` runs `npm ci` in `server/` for you.
3. `bash tools/godot/ensure.sh` installs the pinned Godot into `.godot-engine/` (the Claude Code SessionStart hook runs it).
   The pin is `.godot-version` (4.7.2-stable). Your own Godot editor should be exactly that version, and the export
   templates installed for it must be the same version (`4.7.2.stable`); templates for another version do not work.

## Daily use: one script

```bash
bash tools/local/dev.sh up              # clean database, server, 2 signed-in Godot windows
bash tools/local/dev.sh up --players 3  # 1 to 3 players; the game always has 4 seats
bash tools/local/dev.sh qa advance 10m  # control time (see below)
bash tools/local/dev.sh logs            # follow the server log
bash tools/local/dev.sh down            # close the windows, stop the server and the database
```

The game has 4 seats on a generated map (seat 3, and any other seat without a window, stays empty). The windows
draw the generated map: drag to pan, mouse wheel to zoom, and a tap on a hex still orders. `qa view` and `qa reveal`
show it as text.

`up` always starts from nothing and can be run again at any time to start over. In order it:

1. stops the windows and server a previous `up` started;
2. deletes ALL local data (the compose Postgres volume `cv-pgdata`) and starts a new Postgres 16 on `127.0.0.1:5432`
   (it refuses unless `DATABASE_URL`, if set, is that local database: host `127.0.0.1` or `localhost`, database
   `cooperative_vassals`, port `CV_DB_PORT`);
3. starts the server in the background on `http://127.0.0.1:3000` (migrations run at start; log in
   `.local-run/server.log`, git-ignored);
4. registers one account per player (`Player1`, `Player2`, ...) and creates one 4-seat sandbox game.
   Seats are numbered from 0, so `Player<i>` is in seat i-1; the list `up` prints at the end shows each player's seat;
5. saves each account's sign-in in its own client data folder `$HOME/cv-client-<i>` and opens one Godot window per
   player with that folder as its `APPDATA`, tiled side by side. The windows start signed in, so there is no
   "Choose your name" screen. Click the game's button in each (press Reload if it is not there yet).

`down` closes only the windows and the server it started, deletes the session files it wrote (not the folders) and
`.local-run/`, and stops the database container. It does not delete data; the next `up` does.

### Controlling the game

`dev.sh qa <command>` runs the QA command-line tool against the local server and fills in the current game id for the
commands that need one, so you never paste it:

```bash
bash tools/local/dev.sh qa pause
bash tools/local/dev.sh qa resume
bash tools/local/dev.sh qa speed 60            # clock multiplier; 1 is real time
bash tools/local/dev.sh qa refresh 1          # how often the windows refresh the view, 0.5 to 60 seconds
bash tools/local/dev.sh qa refresh default    # back to the client's own setting
bash tools/local/dev.sh qa advance 10m         # milliseconds, or 90s, 10m, 2h, 1d
bash tools/local/dev.sh qa deliver <seat> <slot>   # deliver that seat's bearer now
bash tools/local/dev.sh qa view <seat>         # what that seat can see, as JSON
bash tools/local/dev.sh qa spawn 0 scout -3,2       # a soldier or scout for a seat
bash tools/local/dev.sh qa spawn enemy -2,2         # a raider (no seat), outside the King's land
bash tools/local/dev.sh qa order <unit> 0,0         # move a unit now, no bearer (spawn and reveal print unit ids)
bash tools/local/dev.sh qa remove <unit>            # a unit or a raider
bash tools/local/dev.sh qa raid <raider>            # that raider raids now; "raid" in the answer says what it did
bash tools/local/dev.sh qa intel 0 -2,2 100           # a seat's intel on a space, 0 to 100; pause first to keep 100
bash tools/local/dev.sh qa reveal                   # everything in the game, no fog (no message bodies)
bash tools/local/dev.sh qa supply 0 gold 150          # set seat 0's amount of a good, 0 to its cap
bash tools/local/dev.sh qa kick 1                  # kick seat 1's account now; the seat freezes (reason qa)
bash tools/local/dev.sh qa opened 1 2d             # seat 1 last opened the game 2 game days ago; past the grace it is kicked
bash tools/local/dev.sh qa frozen                  # frozen seats and why
bash tools/local/dev.sh qa list                # all sandbox games (create, list and --help take no game id)
```

`qa advance` and an open game window both reset the idle time that `qa opened` sets.

Space ids are hex coordinates `q,r`; `0,0` is the market. `qa reveal` lists every space, the holds, the units
and the roads. Games start with a Scout and a Soldier beside every hold, and two Builders (one per town) in it.

`qa refresh` is saved on the game and the open windows pick it up at their next refresh, no restart. A window's own
default is the `CV_REFRESH_SEC` environment variable (0.5 to 60 seconds, default 5; an invalid value means 5); a
game's `qa refresh` setting wins over it.

`qa --help` lists every command. `list` and `create` are passed through unchanged, so you can make a second game by
hand if you want one.

### Settings

Anything you set yourself in the environment wins over these local defaults:

| Variable | Default | Why |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals` | The compose database (throwaway password, port bound to loopback only). |
| `QA_ENABLED` | `true` | Turns on the `/qa/*` routes. |
| `QA_TOKEN` | `local-dev-qa-token` | Not a secret; it only works against a server on your machine. The server needs at least 16 characters. |
| `INVITE_CODE_KEY` | a new random key each `up` | The server key for invite codes (32 bytes in base64). Without it the server runs, but hosts get no code and claims answer 503. On a server that keeps its database, keep one key: a new one replaces every code. |
| `REGISTRATION_RATE_LIMIT_PER_HOUR` | `1000` | The server default (10 an hour per IP) gets in the way of repeated local runs. |
| `PORT` | `3000` | The windows get the matching `CV_SERVER_URL`. |
| `LISTEN_HOST` | `127.0.0.1` | The address the server listens on: this machine only. `0.0.0.0` makes it reachable from your home network (for the phone, see `docs/android.md`); then `up` refuses to run with the public QA token, so set your own private `QA_TOKEN` (or `QA_ENABLED=false`). |
| `CV_DB_PORT` | `5432` | Use another host port if a different Postgres already uses 5432, for example `CV_DB_PORT=5433 bash tools/local/dev.sh up`; set it for `down` too. |
| `CV_CLIENTS_DIR` | `$HOME` | The parent of the `cv-client-<i>` folders. |

The server start refuses `QA_ENABLED=true` with the public token when `DATABASE_URL` is not the local database, and when `LISTEN_HOST` exposes the server to the network (the server itself refuses that too). Use your
own `QA_TOKEN`, or only if you know why, `CV_ALLOW_QA_ON_NONLOCAL=1`. `up` also refuses if something it did not start
already answers on the server port.

Why each window needs its own `APPDATA`: both clients would otherwise save their identity to the same
`user://session.json` and be the same account. Godot puts user data under
`%APPDATA%\Godot\app_userdata\Cooperative Vassals Game\`. To start an extra window by hand (for example to test the
"Choose your name" screen), use a folder that has no saved session:

```bash
APPDATA="$(cygpath -w "$HOME/cv-client-extra")" .godot-engine/4.7.2-stable/Godot_v4.7.2-stable_win64.exe --path .
```

## Raiders, fights and repair (Milestone 6)

`bash tools/local/dev.sh up`, then open the game in window 1 (seat 0). Below, `<hold>` is that seat's hold and `q,r`
are spaces near it; `dev.sh qa reveal` lists the spaces, holds, roads and unit ids. A raider cannot be placed on a
hold or in the King's land, and the game also adds its own every 6 game hours.

1. **Place a raider.** `dev.sh qa spawn enemy <q,r>` two spaces from your hold. Nothing shows in the window: you have
   not scouted it.
2. **Scout it.** `dev.sh qa pause`, then `dev.sh qa intel 0 <q,r> 100`, then `dev.sh qa refresh 1`. The raider shows
   as a goblin in red. (In real play a Scout standing next to the space does this in an hour.)
3. **Fight it.** `dev.sh qa resume`. Tap your Soldier, tap the raider's space, Send, and `dev.sh qa advance 10m` until
   the Soldier stands there (a bearer carries the order to it first). Your intel drains meanwhile and a fight needs it
   full, so usually none has started: run `dev.sh qa intel 0 <q,r> 100` again now that the Soldier is there. A red ring
   with crossed swords marks the fight; select the Soldier to read its state.
   `dev.sh qa advance 1h` rolls one round. A Soldier usually wins unhurt. To see a wounded Soldier (two health boxes)
   or the loss notice, place more raiders and fight again: a raider hits 2 times in 10 and a Soldier 4 (#572).
   Tap the fight space (with no unit selected): a strip says who is attacking and what applies, and "Fights" notes it
   under each round once the fight is over. For a town penalty, put the fight on a town; for rough, on a forest or hill.
   For "+2 together", send a Soldier of seat 1 into the same fight.
4. **Let one raid a road.** Place a raider beside a road, with no Soldier on or next to that road space or the raider:
   `dev.sh qa spawn enemy <q,r>`, then `dev.sh qa raid <raider>` with the id it printed (or `dev.sh qa advance 1d`).
   A damaged space has a broken orange outline, and its roads have gaps and scorched spots.
5. **Repair it.** Tap the damaged space and press "Repair" on the strip that opens. Press "Build": a Builder is on
   the way. The repair countdown shows only while the Builder is in your vision (2 spaces from your hold, or near a
   unit of yours); farther out the panel reads only "Builder 1 away". `dev.sh qa advance 1h` until it counts down or,
   out of vision, `dev.sh qa advance 1d`; then `dev.sh qa advance 4h`. The marks go and the Builder walks home.
6. **Queue more.** Damage and queue three spaces (only two Builders leave). Drag the third by its ≡ handle, remove one
   with ✕, and check that window 2 sees nothing of the queue.
7. **Lose a bearer or Builder.** Add the repair of a damaged space, then put a raider on it (no Soldier there) before
   the Builder arrives: the strip names the loss and "Build (1 paused)" shows; press "Resume" a day later. For a bearer, send a message to seat 1, find the space it is in with
   `dev.sh qa reveal` and put a raider on it: a grey ring beside your waiting bearers shows it, with the time until it is back.

### Raids on towns, buildings and build sites (#507)

A game made before #507 cannot be loaded (ruleset version 33).

1. **Damage your town.** Place a raider on or beside one of your towns, with no Soldier near either, and run
   `dev.sh qa raid <raider>`. A raid picks one space in reach at random, so repeat it until the answer's `hit` names
   the town. The town gets a crack badge, its panel says "Damaged: refining slowed", and if it stored goods a strip
   says "Raid on <name>", the town's name, with what was taken; "Show" goes there. Window 2 shows the badge and nothing of the theft.
2. **Raid it again** until the badge is an orange cross on a dark disc: the panel says "Damaged: no refining".
3. **Repair it.** Tap the town and press "Repair". With its road damaged too, the Builder takes 4 hours for the town
   and then 4 for the road.
4. **A building or build site.** Do the same beside your farm (it sends half, then nothing) and beside a site with
   materials (they are taken, the site is not damaged, and the hold sends them again).

## Raider camps (#573)

Players are shown nothing of camps yet (#574), so this is all read from the QA answers. A game made before #573 cannot
be loaded (the server reads ruleset version 36, #587): run `bash tools/local/dev.sh up` again.

1. `dev.sh qa reveal` lists the spaces, holds and towns. Make a camp more than 3 spaces from every hold, owned town, camp
   and ruins, and from any raider's space: `dev.sh qa camp <q,r>`, or with units, `dev.sh qa camp <q,r> 2 3` (trolls,
   then warriors). Nothing changes in either window.
2. `dev.sh qa camps` lists the camps and ruins with their ids and units.
3. `dev.sh qa advance 3d`, then `dev.sh qa camps`: raiders turned away from the camp have given it units. `dev.sh qa
   reveal` shows no new raider within 3 of it. With 4 seats, camps also form by themselves, one every 2 days.
4. `dev.sh qa ruin <camp>`: it is listed as ruins, without units. `dev.sh qa spawn enemy <a space within 3 of it>` is
   refused.

## Supplies at the hold (#502)

`bash tools/local/dev.sh up`, then open the game in both windows.

1. In window 1 press "Supply": all ten goods with their caps, with a starting stock of wood, food and gold.
2. `dev.sh qa advance 6h`: gold in both windows goes up, each in its own supply.
3. `dev.sh qa advance 7d`: gold stops at its cap. (A long jump is slow, and the windows get "busy" meanwhile.)
4. `dev.sh qa supply 0 stone 40`: window 1 shows the stone at its next refresh, window 2 does not.

## Wagons (#503)

`bash tools/local/dev.sh up`, then open the game in both windows. Towns send them (see Towns below); QA can send any.
`dev.sh qa view 0` and `dev.sh qa reveal` show the space ids of seat 0's hold and towns.

1. `dev.sh qa wagon 0 <hold> <town> wood=5 food=3`: window 1 shows a cart in seat 0's colour. Tap it to see
   where it goes, what it carries and how long until it arrives. While that popup is open, a line in your colour
   runs from the cart to its destination (#549); it goes when you close the popup or tap elsewhere. Window 1 shows the
   cart only while it is inside its own vision (#586).
2. `dev.sh qa advance 2h`: it arrives and is gone. Send one from a town to the hold to see the supply go up.
3. Send another, then `dev.sh qa spawn enemy <a space on its way>` and advance: window 1 shows "Wagon lost" with the
   cargo, and a gravestone only if window 1 could see the space.
4. Window 2 sees seat 0's Wagon only while it is inside window 2's vision, with seat number, destination and cargo.
   Tap it: its path is drawn in seat 0's colour, and goes when the Wagon leaves window 2's sight.

## Towns (#504)

`bash tools/local/dev.sh up`, then open the game in both windows. `dev.sh qa view 0` shows the space ids of seat 0's
towns.

1. In window 1 tap one of your towns: its panel opens below the map, with every line at 12 a day. Window 2 gets no panel
   for it.
2. `dev.sh qa town 0 <town> ore=15 logs=4`: ore stores 10 (one is being refined, the rest waits under "Leaving for your
   hold"), logs 3.
3. `dev.sh qa advance 3h`: metal and wood are made, gold and surplus leave for the hold by Wagon.
4. `dev.sh qa supply 0 stone 40`, then `dev.sh qa advance 6h`: a Wagon brings stone to each town.
5. Set a line to Never, and tick "Disable" on another: its storage leaves with the next Wagon, and nothing enters it
   until the tick is taken away.

## Training at the hold (#508)

`bash tools/local/dev.sh up`, then open the game in both windows.

1. In window 1 press "Recruit", beside "Build": the panel opens below the map, with "Train Soldier" and "Train Scout",
   each with its cost and time. A seat starts with 20 gold, 20 food and 20 wood, so both buttons are on. A tap on your
   hold does not open it.
2. `dev.sh qa supply 0 food 5`: "Train Soldier" is off and says 5 more Food is needed; the Scout stays on.
   `dev.sh qa supply 0 food 100`: both buttons are on again. Press "Train Soldier", then "Train Scout": the goods leave the
   Supply view at once, and the queue lists the Soldier with its time left and the Scout as waiting. Neither Train
   button moves, also when one goes off for lack of goods.
3. Press the cross beside a unit, also the one in training: it leaves the queue and its whole cost comes back.
4. With units queued, `dev.sh qa advance 4h`: the Soldier appears at your hold, and the next in the queue starts.
5. Queue 10 units (`dev.sh qa supply 0 food 100`, `gold 200` and `wood 100` as needed): the panel says the queue is full
   and both buttons are off.
6. `dev.sh qa view 1` never shows seat 0's queue.

## Upkeep (#509)

`bash tools/local/dev.sh up`, then open the game in window 1.

1. Press "Supply": above the goods is "Next upkeep in ..." with what your units cost then. No warning shows while the
   supply covers it.
2. `dev.sh qa supply 0 food 0`: within one refresh the button reads "Supply (!)", and inside, a red box above the cost
   says how much food the supply lacks. `dev.sh qa wagon 0 <town> <hold> food=20` adds what Wagons due in time bring, if the
   Wagon gets there before the upkeep; the warning stays.
3. With food at 0 and no Wagon, `dev.sh qa advance 1d`: one of your units is gone, a strip over the map says which was
   disbanded, where, why and when, and a gravestone marks the space. Once the strip's cross is pressed, a tap on the stone
   says it too. Close window 1 before the advance to see that the strip is there when the game is opened again. Window 2 shows none of this.
4. Give the food back and `dev.sh qa advance 1d`: the upkeep leaves the supply, and a wounded Soldier that was paid has
   1 health more.
5. `dev.sh qa view 0` shows what the server sends: `upkeep` (`nextAt`, `cost`, `short`, `arriving`) and, in `losses`,
   `disbanded.missing`.

## Build sites and resource buildings (#506)

`bash tools/local/dev.sh up` starts a clean game (it deletes the local test games). In a window:

1. Each seat has one finished farm next to a starting town. Tap it: what it makes and when its next Wagon leaves (the
   first leaves 3 hours into the game). It has no "Remove".
2. Tap a deposit near your hold (or open ground next to your town, for a farm). The strip shows cost and output, and the
   Wagons' routes are dashed on the map. A place out of range or contested says why. Press "Build".
3. "Build" in the header lists the job. `bash tools/local/dev.sh qa advance 1h` lets the Builder and the Wagon arrive.
   Tap the site: what has arrived and, while it is in your vision, the progress. Another window shows the site in your
   colour once the Builder is there, if it has the space on its map.
4. `qa advance 6h` finishes it. Nothing leaves yet: its first Wagon goes to the nearest town 3 hours after it was
   finished, then every 3 hours. The finished building's space is now in your vision, and its strip has no "Remove".
5. Queue another building and press "Remove" on its site's strip before it is finished: it goes. Removing a started job
   from the queue removes its site too.
6. Your towns' spaces show full intel from the start, without a Scout, and a claimed town's does when its Wagon arrives.
   `dev.sh qa spawn enemy <a town's space>` shows the raider at once. On a building without a Scout it stays hidden.

## Claiming an outer town (#505)

`bash tools/local/dev.sh up` starts a clean game (it deletes the local test games). In window 1:

1. Seat 0 has 20 wood at the start and a claim costs 30 wood and 10 food: `bash tools/local/dev.sh qa supply 0 wood 50`.
2. An unclaimed outer town has grey roofs, no flag and the number of the seat it is reserved for. Tap one of yours
   (your number): the cost, the dashed route and "Send Wagon". A tap on another player's opens nothing.
3. Press "Send Wagon". The wood and food leave "Supply" at once, and the panel says your Wagon is on its way.
4. `dev.sh qa advance 6h`: the town has your flag, a tap opens its town panel and "Build" lists one more Builder.
   Window 2 sees it claimed too, in your colour and with no number.

## A place on a letter (#577)

With `bash tools/local/dev.sh up`, in the first window:

1. Press "+ Location" in the letter bar. The inbox and any open panel close, and a row asks for a tap on the map.
2. Tap a space. It is outlined, and the row reads "Letter place" with the space's id.
3. Press "Remove", then pick a space again. Pick the recipient, type a text and press Send. The row goes away.
4. When the letter arrives in the second window, open its inbox and press "Show place". The inbox closes, and the
   map moves to the space and outlines it until the next tap.

## The Milestone 1 click-through

1. `bash tools/local/dev.sh up --players 3`. Each window shows "Your games" with one game; open it. The game screen
   shows the game's name, "Seat N", a small "ID <first 8 characters>", the game time, the hex map (fog outside your
   vision) and the composer (recipient, message, Send). The inbox starts closed: press Inbox in each window to see the
   Received and Sent lists. The view refreshes every 5 seconds.
2. In window 1 pick the recipient seat for window 2, type a message, press Send. A bearer leaves seat 0's hold on the
   map, and the Sent list shows "dispatched". Window 2's Received list stays empty until the bearer arrives.
3. `bash tools/local/dev.sh qa advance 10m` (or `speed 60`) until the bearer arrives: the message shows in window 2's
   Received list, and window 1's Sent entry still says "dispatched". Keep advancing: it becomes "delivered" once seat 0
   sees the bearer on its way home (it reappears on window 1's map). The bearer being back at seat 0's
   hold does the same.
4. `bash tools/local/dev.sh qa view 2` (seats are numbered 0, 1, 2, so this is window 3's seat): its JSON contains
   neither the message nor seat 0's bearer (unless it is inside that seat's vision).
5. `bash tools/local/dev.sh down`.

To test registering through the client, run an extra window with an empty folder as above.
