# Running everything locally

Local development only: the server and Postgres on your own PC. No hosting, TLS or backups. Run every command in
Git Bash (Windows) or a normal shell (Linux), from the repository root.

## One-time setup

1. Install Docker Desktop (Windows) or Docker Engine with the compose plugin (Linux), and start it.
2. Install Node from `.node-version` (24.20.0 or newer), then `cd server && npm ci && cd ..`.
3. `bash tools/godot/ensure.sh` installs the pinned Godot into `.godot-engine/` (the client needs it).

## Start the database and the server

```bash
bash tools/local/db-up.sh     # Postgres 16 in Docker, named volume cv-pgdata, listens on 127.0.0.1:5432
bash tools/local/server.sh    # the server on http://127.0.0.1:3000 (leave this terminal open)
```

`server.sh` applies pending migrations on start, so `bash tools/local/migrate.sh` is only needed to migrate without
starting the server. Check it: `curl http://127.0.0.1:3000/health`.

Local defaults set by `server.sh` (anything you set yourself in the environment wins):

| Variable | Default | Why |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@127.0.0.1:5432/cooperative_vassals` | The compose database (throwaway password, port bound to loopback only). |
| `QA_ENABLED` | `true` | Turns on the `/qa/*` routes. |
| `QA_TOKEN` | `local-dev-qa-token` | Not a secret; it only works against a server on your machine. The server needs at least 16 characters. |
| `REGISTRATION_RATE_LIMIT_PER_HOUR` | `1000` | The server default (10 an hour per IP) gets in the way of repeated local runs. |
| `PORT` | `3000` (server default) | |

`server.sh` refuses to start when `QA_ENABLED=true` with this public token but `DATABASE_URL` is not the local database. Use your own `QA_TOKEN`, or only if you know why, `CV_ALLOW_QA_ON_NONLOCAL=1`.

If port 5432 is already used by another Postgres on your PC, pick another one for both scripts:
`CV_DB_PORT=5433 bash tools/local/db-up.sh` and `CV_DB_PORT=5433 bash tools/local/server.sh`.

Stop the database with `bash tools/local/db-down.sh` (data is kept). Delete all local data and start clean with
`bash tools/local/db-reset.sh` (prints what it will delete, asks you to type `reset`, and refuses if `DATABASE_URL` is not the compose database: local host, database `cooperative_vassals`, port `CV_DB_PORT`).

## Two clients on one Windows PC

Both clients would save their identity to the same `user://session.json`, so they would be the same account. Godot
puts the user data folder under `%APPDATA%\Godot\app_userdata\Cooperative Vassals Game\` and reads `APPDATA` from the
environment (checked with Godot 4.7: with `APPDATA=C:\x`, the folder is `C:\x\Godot\app_userdata\Cooperative Vassals Game`).
Start each client with its own `APPDATA`. Note: the exact folder path and Godot honouring `APPDATA` were checked only on the implementer's PC with a headless Godot run, not during a real run of this click-through. If the path differs for you, print it with `OS.get_user_data_dir()` (for example from a one-line script, or `print(OS.get_user_data_dir())` in `_ready`).


```bash
GODOT=.godot-engine/4.7-stable/Godot_v4.7-stable_win64.exe     # from the repository root; the version is in .godot-version
APPDATA="$(cygpath -w "$HOME/cv-client-a")" "$GODOT" --path . &
APPDATA="$(cygpath -w "$HOME/cv-client-b")" "$GODOT" --path . &
```

(PowerShell: `$env:APPDATA = "$HOME\cv-client-a"; & .\.godot-engine\4.7-stable\Godot_v4.7-stable_win64.exe --path .`, once per
window, in separate PowerShell windows.) On Linux the folder follows `XDG_DATA_HOME` instead
(`XDG_DATA_HOME=$HOME/cv-client-a godot --path .`). `--path .` runs the project's main scene; you can instead press F5
in the editor for one of the two. The client talks to `http://127.0.0.1:3000` unless the `CV_SERVER_URL` environment
variable is set (for example `CV_SERVER_URL=http://127.0.0.1:3001` in front of the command, when you changed `PORT`).
The third account (below) needs no window.

## Scripted setup and cleanup

Three scripts replace the manual setup below. Run them from the repository root in Git Bash.

```bash
bash tools/local/fresh.sh              # reset the database (asks you to type 'reset'), start a new server in the background
bash tools/local/seed.sh --sessions    # register 3 accounts, create one sandbox game, sign the two clients in
bash tools/local/cleanup.sh            # stop the server, delete the seeded sessions, stop the database (data kept)
bash tools/local/cleanup.sh --wipe     # the same, and also delete the database volume (asks first)
```

- `fresh.sh` deletes ALL local data. It starts the server with the same settings as `server.sh`, keeps its pid and log
  in `.local-run/` (git-ignored) and waits for `/health`. It stops only a server it started itself; if something else
  already answers on the port it refuses. `--yes` skips the prompt.
- `seed.sh` creates one game per run (run it again for another) and prints its id and the account id of every seat;
  seat 3 is the observer. With `--sessions`, the seat 1 and seat 2 accounts are saved as the sessions of the clients that use
  `$HOME/cv-client-a` and `$HOME/cv-client-b` as `APPDATA` (set `CV_CLIENTS_DIR` to use another parent folder), so they
  start signed in and skip the "Choose your name" screen. It overwrites any session saved there. Then launch the
  clients as in the previous section and press Reload.
- `cleanup.sh` deletes only the session files `seed.sh --sessions` wrote (not the folders), `.local-run/`, and stops the
  database container.
- Watching the server log (the server runs in the background, so it prints nothing in your terminal):
  `tail -f .local-run/server.log` follows it live; Ctrl+C stops only the `tail`, not the server. Add `&` to keep your
  prompt (`tail -f .local-run/server.log &`), and stop it later with `kill %1` (`jobs` lists the job numbers).
  `tail -n 20 .local-run/server.log` shows the last 20 lines once.

Registering through the client (step 1 below) is not covered by `seed.sh --sessions`; do it by hand to test that screen.

## The Milestone 1 click-through

1. **Register two accounts.** In each client window the first screen is "Choose your name". Type a name and press
   Start. The client then shows "Your games" with "You have no games yet." Each client saved its account id and token in
   its own `session.json`.
2. **Find the account ids.** The client does not show them. Read them from the saved files (adjust the folders to what you
   used above):
   ```bash
   cat "$HOME/cv-client-a/Godot/app_userdata/Cooperative Vassals Game/session.json"   # {"account_id": "...", "token": "..."}
   cat "$HOME/cv-client-b/Godot/app_userdata/Cooperative Vassals Game/session.json"
   ```
   A game has 1 to 3 seats (`--seats <n>`, default 3) and 1 to that many accounts, account i filling seat i; unfilled seats keep their hold. This walkthrough uses three accounts. The third seat needs a third account that is not one of your two. Register one without a client:
   ```bash
   curl -s -X POST http://127.0.0.1:3000/accounts -H 'content-type: application/json' -d '{"name":"Observer"}'
   ```
   (this prints the new `account_id` and `token`; the QA tool needs only the account id).
3. **Create a sandbox game** (the accounts become seats in the order you give them; the JSON output shows the game id
   and which account holds each seat):
   ```bash
   bash tools/local/qa.sh create <account-id-A> <account-id-B> <account-id-observer>
   bash tools/local/qa.sh list
   ```
   `qa.sh` sets `QA_URL=http://127.0.0.1:3000` and the local `QA_TOKEN`. `bash tools/local/qa.sh --help` lists every
   command.
4. **Open the game in each client.** Press Reload on "Your games"; a "Game xxxxxxxx - Seat N" button appears. Click it.
   The game screen shows "You are Seat N", the game time, the map (nodes, your hold highlighted), the composer
   (recipient, message, Send) and the Received and Sent lists. The view refreshes every 5 seconds.
5. **Send a message.** In client A pick the recipient seat for B, type a message, press Send. A bearer leaves A's hold on
   A's map, and A's Sent list shows "on its way". B's Received list stays empty until the bearer arrives.
6. **Control time with the QA tool** (game id from `list`):
   ```bash
   bash tools/local/qa.sh pause <game>
   bash tools/local/qa.sh resume <game>
   bash tools/local/qa.sh speed <game> 60         # clock multiplier; 1 is real time
   bash tools/local/qa.sh advance <game> 10m      # milliseconds, or 90s, 10m, 2h, 1d
   bash tools/local/qa.sh deliver <game> <seat> <slot>   # deliver that seat's bearer now
   ```
   Speed time up or advance until the bearer arrives: A's Sent entry becomes "delivered" and the message shows in B's
   Received list.
7. **View as the third seat.**
   ```bash
   bash tools/local/qa.sh view <game> <seat-of-observer>
   ```
   The JSON for that seat contains neither the message nor A's bearer (unless it is inside that seat's vision).
