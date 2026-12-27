/**
 * The standard pictures of the game (#477): `node server/scripts/pictures.ts --milestone <N> [--ref <commit>]`, from the
 * repository root, on Windows with Docker running. It starts its own Postgres container, its own server on a free port
 * and one game window with its own sign-in folder, sets up the same game each time, saves the pictures into
 * `docs/history/milestone-<N>/`, rewrites `docs/history/README.md` and stops what it started. The local compose database,
 * a running `dev.sh` session and the windows of one are not touched.
 *
 * `--ref <commit>` pictures an earlier version: its files are unpacked into a temporary folder outside the repository
 * (`git archive`), which is deleted afterwards. A picture of something that version does not have is skipped, and the
 * command says so. `--page` only rewrites the page from the pictures that are there.
 *
 * The window is drawn by `tools/pictures/take_pictures.gd`, which saves the game's own viewport, never the desktop.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The pictures, in page order. The file of each is `<name>.png`, the same in every set. */
export const PICTURES = [
  { name: "01-game-list", caption: "The list of games." },
  { name: "02-map-player", caption: "The whole map, as one player sees it." },
  { name: "03-map-revealed", caption: "The whole map with nothing hidden." },
  { name: "04-hold", caption: "A hold with units and roads around it." },
  { name: "05-order", caption: "An order being given." },
  { name: "06-fight", caption: "A fight." },
  { name: "07-damaged-road", caption: "A damaged road." },
  { name: "08-phone", caption: "The game screen in a phone-shaped window." },
] as const;

export type PictureName = (typeof PICTURES)[number]["name"];

/** The same map in every set. A later generator may still make another map of it. */
export const SEED = 477;
const DESKTOP_SIZE = [900, 960] as const;
const PHONE_SIZE = [412, 915] as const;
const DRIVER = "tools/pictures/take_pictures.gd";
const POSTGRES_IMAGE = "postgres:16";
const GODOT_TIMEOUT_MS = 180_000;

export const HELP = `Usage: node server/scripts/pictures.ts --milestone <N> [--ref <commit>]
       node server/scripts/pictures.ts --page

Takes the standard pictures of the game into docs/history/milestone-<N>/ and rewrites docs/history/README.md.
Needs Windows, Docker and the installed Godot. It opens a game window for about a minute.

  --milestone <N>   The milestone the set belongs to (6, 8, 8B).
  --ref <commit>    Picture that version, unpacked into a temporary folder, instead of these files.
  --page            Only rewrite the page.
`;

export class UsageError extends Error {}

export interface Args {
  milestone: string | null;
  ref: string | null;
  page: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = { milestone: null, ref: null, page: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--page") {
      args.page = true;
    } else if (arg === "--milestone" || arg === "--ref") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) {
        throw new UsageError(`${arg} needs a value.`);
      }
      args[arg === "--ref" ? "ref" : "milestone"] = value;
    } else {
      throw new UsageError(`Unknown argument: ${String(arg)}`);
    }
  }
  if (args.milestone !== null && !/^\d{1,3}[A-Z]?$/.test(args.milestone)) {
    throw new UsageError("--milestone must be a number, with an optional capital letter (6, 8B).");
  }
  if (args.milestone === null && !args.page) {
    throw new UsageError("Name the milestone with --milestone <N>.");
  }
  return args;
}

/** `docs/history/README.md` for the folders `milestone-<N>` found under `history`. */
export function historyPage(history: string): string {
  const folders = existsSync(history)
    ? readdirSync(history).flatMap((folder) => {
        const match = /^milestone-(\d+)([A-Z]?)$/.exec(folder);
        return match === null ? [] : [{ folder, number: Number(match[1]), letter: match[2] ?? "" }];
      })
    : [];
  folders.sort((a, b) => a.number - b.number || a.letter.localeCompare(b.letter));
  const lines = [
    "# The game, milestone by milestone",
    "",
    "The same situation in each version, as far as it has it, taken with `node server/scripts/pictures.ts` (see `docs/roadmap.md`,",
    '"Milestone close-out"). Do not edit this page by hand: the command rewrites it. A note about one milestone goes',
    "in `NOTE.md` in its folder.",
  ];
  for (const { folder, number, letter } of folders) {
    lines.push("", `## Milestone ${String(number)}${letter}`);
    const note = join(history, folder, "NOTE.md");
    if (existsSync(note)) {
      lines.push("", readFileSync(note, "utf8").trim());
    }
    const missing: string[] = [];
    let found = 0;
    for (const { name, caption } of PICTURES) {
      if (existsSync(join(history, folder, `${name}.png`))) {
        lines.push("", `![${caption}](${folder}/${name}.png)`, "", caption);
        found++;
      } else {
        missing.push(caption);
      }
    }
    if (found > 0 && missing.length > 0) {
      lines.push("", `Not in this version: ${missing.join(" ")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---- the situation ----------------------------------------------------------------------------------------------

/** The parts of a player's view the command reads. Everything else is passed to the game as it came. */
export interface ViewJson {
  seat: number;
  map: {
    spaces: string[];
    edges: { from: string; to: string; road: unknown }[];
    places?: { market?: string; capital?: string[]; holds?: { seat: number; space: string }[] };
  };
  units: {
    own: { id: string; kind: string; space: string }[];
    allies?: unknown[];
    enemies?: { space: string; fighting?: boolean }[];
  };
  vision?: string[];
  intel?: unknown[];
}

export function hexDistance(a: string, b: string): number {
  const [q1 = 0, r1 = 0] = a.split(",").map(Number);
  const [q2 = 0, r2 = 0] = b.split(",").map(Number);
  return (Math.abs(q1 - q2) + Math.abs(r1 - r2) + Math.abs(q1 + r1 - q2 - r2)) / 2;
}

export interface Situation {
  hold: string;
  /** Where the extra Soldiers and Scout go. */
  soldiers: string[];
  scout: string | null;
  fight: string | null;
  /** Spaces to try a raider on, best first. */
  raids: string[];
  /** Where the order being given goes. */
  destination: string | null;
}

/**
 * Picks the spaces of the standard situation from the seat's view; the same view gives the same spaces. `holdSpace` is
 * the seat's hold for a version whose view does not name it. Space names that are not hex coordinates (the fixed map
 * before Milestone 5) are told apart by road steps alone.
 */
export function planSituation(view: ViewJson, holdSpace?: string): Situation {
  const places = view.map.places;
  const hold =
    places?.holds?.find((entry) => entry.seat === view.seat)?.space ?? holdSpace ?? view.units.own[0]?.space;
  if (hold === undefined) {
    throw new Error("The view names no hold and no unit, so there is nowhere to set up.");
  }
  const byRoad = new Map<string, string[]>();
  const beside = new Map<string, string[]>();
  const link = (map: Map<string, string[]>, from: string, to: string): void => {
    const list = map.get(from) ?? [];
    if (!list.includes(to)) {
      list.push(to);
    }
    map.set(from, list.sort());
  };
  for (const { from, to, road } of view.map.edges) {
    link(beside, from, to);
    link(beside, to, from);
    if (road !== null && road !== undefined) {
      link(byRoad, from, to);
      link(byRoad, to, from);
    }
  }
  const steps = new Map<string, number>([[hold, 0]]);
  const queue = [hold];
  for (let i = 0; i < queue.length; i++) {
    const space = queue[i] as string;
    for (const next of byRoad.get(space) ?? []) {
      if (!steps.has(next)) {
        steps.set(next, (steps.get(space) as number) + 1);
        queue.push(next);
      }
    }
  }
  const stepsTo = (space: string): number => steps.get(space) as number;
  const kingsLand = new Set([places?.market ?? "", ...(places?.capital ?? [])]);
  const holds = new Set([hold, ...(places?.holds ?? []).map((entry) => entry.space)]);
  const open = queue.filter((space) => !kingsLand.has(space) && !holds.has(space));
  const soldiers = open.filter((space) => stepsTo(space) === 1).slice(0, 2);
  const scout = open.find((space) => stepsTo(space) === 2) ?? null;
  const fight = open.find((space) => stepsTo(space) >= 3) ?? null;
  // A Soldier protects its own space and those beside it, so a raid wants a raider and a neighbour away from them all.
  const guarded = [hold, ...soldiers, ...(fight === null ? [] : [fight]), ...view.units.own.map((unit) => unit.space)];
  const safe = (space: string): boolean => guarded.every((other) => hexDistance(space, other) > 2);
  const targets = (space: string): number =>
    (beside.get(space) ?? []).filter((next) => byRoad.has(next) && !kingsLand.has(next)).length;
  const raids = open
    .filter((space) => safe(space) && targets(space) > 0)
    // Fewest roads beside it first, so that the raid has little to choose between; then nearest.
    .sort((a, b) => targets(a) - targets(b) || stepsTo(a) - stepsTo(b))
    .slice(0, 10);
  const from = soldiers[0] ?? hold;
  const destination = open.find((space) => stepsTo(space) >= 4 && !(hexDistance(space, from) < 3)) ?? null;
  return { hold, soldiers, scout, fight, raids, destination };
}

/** The player's view with nothing hidden, made from it and the QA reveal. */
export function revealedView(view: ViewJson, reveal: unknown): ViewJson {
  const all = reveal as {
    map: { edges: ViewJson["map"]["edges"] };
    units: ({ seat: number } & ViewJson["units"]["own"][number])[];
    enemies: NonNullable<ViewJson["units"]["enemies"]>;
    seats: { seat: number; intel?: unknown[] }[];
  };
  return {
    ...view,
    map: { ...view.map, edges: all.map.edges },
    units: {
      ...view.units,
      own: all.units.filter((unit) => unit.seat === view.seat),
      allies: all.units.filter((unit) => unit.seat !== view.seat),
      enemies: all.enemies,
    },
    vision: view.map.spaces,
    intel: all.seats.find((seat) => seat.seat === view.seat)?.intel ?? [],
  };
}

export interface Shot {
  name: PictureName;
  size: readonly [number, number];
  /** Why this version cannot show it; the other fields are then unused. */
  skip?: string;
  space?: string;
  unitId?: string;
  destination?: string;
  view?: ViewJson;
}

export interface Reply {
  status: number;
  body: unknown;
}

export type Api = (method: "GET" | "POST", path: string, body?: unknown) => Promise<Reply>;

function ok(reply: Reply, what: string): unknown {
  if (reply.status < 200 || reply.status >= 300) {
    throw new Error(`${what} failed: ${String(reply.status)} ${JSON.stringify(reply.body)}`);
  }
  return reply.body;
}

/**
 * Sets up the game through the QA routes and returns the shots. What a version's server does not have turns into a
 * skipped shot; anything else that fails throws, so that a feature the version has is never listed as missing.
 */
export async function buildShots(api: Api, accountId: string): Promise<Shot[]> {
  let created = await api("POST", "/qa/games", { accountIds: [accountId], seats: 4, seed: SEED, raiders: false });
  if (created.status === 400) {
    // Before Milestone 5 a game has at most 3 seats.
    created = await api("POST", "/qa/games", { accountIds: [accountId], seats: 3, seed: SEED });
  }
  const gameId = (ok(created, "Creating the game") as { id: string }).id;
  const game = `/qa/games/${gameId}`;
  ok(await api("POST", `${game}/pause`, {}), "Pausing the game");
  const view = async (): Promise<ViewJson> => ok(await api("GET", `${game}/view/0`), "Reading the view") as ViewJson;

  const shots = new Map<PictureName, Shot>(PICTURES.map(({ name }) => [name, { name, size: DESKTOP_SIZE }]));
  const set = (name: PictureName, fields: Partial<Shot>): void => {
    Object.assign(shots.get(name) as Shot, fields);
  };
  set("08-phone", { size: PHONE_SIZE });

  const noUnits = "this version has no units on the map";
  const first = await view();
  const shape = first as { units?: { own?: unknown }; map?: { edges?: unknown } };
  if (!Array.isArray(shape.units?.own) || !Array.isArray(shape.map?.edges)) {
    set("03-map-revealed", { skip: "this version cannot show everything" });
    for (const name of ["04-hold", "05-order", "06-fight", "07-damaged-road"] as const) {
      set(name, { skip: noUnits });
    }
    return [...shots.values()];
  }
  let holdSpace: string | undefined;
  if (first.map.places === undefined) {
    const reply = await api("GET", `${game}/reveal`);
    const seats = reply.status === 200 ? (reply.body as { seats: { seat: number; holdSpace?: string }[] }).seats : [];
    holdSpace = seats.find((seat) => seat.seat === first.seat)?.holdSpace;
  }
  const plan = planSituation(first, holdSpace);
  const intel = async (space: string): Promise<void> => {
    // Versions without intel have no such route.
    await api("POST", `${game}/intel`, { seat: 0, space, percent: 100 });
  };
  const spawnUnit = (kind: string, space: string): Promise<Reply> =>
    api("POST", `${game}/units`, kind === "enemy" ? { kind, space } : { seat: 0, kind, space });

  let hasUnits = true;
  for (const [kind, space] of [...plan.soldiers.map((s) => ["soldier", s] as const), ["scout", plan.scout] as const]) {
    if (space === null) {
      continue;
    }
    const reply = await spawnUnit(kind, space);
    if (reply.status === 404) {
      hasUnits = false;
      break;
    }
    ok(reply, `Placing a ${kind}`);
    await intel(space);
  }

  let fought = false;
  if (hasUnits) {
    if (plan.fight === null) {
      throw new Error("No space near the hold for the fight, so there is no fight to picture.");
    }
    await intel(plan.fight);
    ok(await spawnUnit("soldier", plan.fight), "Placing the fighting Soldier");
    const raider = await spawnUnit("enemy", plan.fight);
    fought = raider.status < 300 && ((await view()).units.enemies ?? []).some((enemy) => enemy.fighting === true);
  }
  set("06-fight", fought ? { space: plan.fight as string } : { skip: hasUnits ? "this version has no fights" : noUnits });

  let damaged: string | null = null;
  // Raids came with fights, so a version that fought has them.
  let hasRaids = fought;
  for (const space of hasUnits ? plan.raids : []) {
    const reply = await spawnUnit("enemy", space);
    if (reply.status >= 300) {
      continue;
    }
    const raider = (reply.body as { unitId: string }).unitId;
    const raided = await api("POST", `${game}/units/${raider}/raid`, {});
    if (raided.status === 404) {
      hasRaids = false;
    } else {
      hasRaids = true;
      const result = (ok(raided, "Raiding") as { raid: { damaged: boolean; target: string | null } }).raid;
      damaged = result.damaged ? result.target : null;
    }
    ok(await api("POST", `${game}/units/${raider}/remove`, {}), "Removing the raider");
    if (damaged !== null || raided.status === 404) {
      break;
    }
  }
  if (damaged === null && hasUnits && hasRaids) {
    throw new Error("No road near the hold could be raided, so there is no damaged road to picture.");
  }
  set("07-damaged-road", damaged === null ? { skip: hasUnits ? "this version has no raids" : noUnits } : { space: damaged });

  const now = await view();
  const soldier = now.units.own.find((unit) => unit.kind === "soldier" && unit.space === plan.soldiers[0]);
  if (hasUnits && (soldier === undefined || plan.destination === null)) {
    throw new Error("No Soldier or destination near the hold, so there is no order to picture.");
  }
  set("04-hold", hasUnits ? { space: plan.hold } : { skip: noUnits });
  set(
    "05-order",
    soldier !== undefined && plan.destination !== null
      ? { space: soldier.space, unitId: soldier.id, destination: plan.destination }
      : { skip: "this version has no unit to order" },
  );
  set("02-map-player", { space: plan.hold });
  set("08-phone", { space: plan.hold });
  const reveal = await api("GET", `${game}/reveal`);
  set(
    "03-map-revealed",
    reveal.status === 404
      ? { skip: "this version has no way to show everything" }
      : { view: revealedView(now, ok(reveal, "Revealing")) },
  );
  return [...shots.values()];
}

// ---- running ----------------------------------------------------------------------------------------------------

/** A program the command started and may stop. */
export interface Child {
  /** Ends it; resolves once it has exited. */
  stop: () => Promise<void>;
  exited: () => boolean;
}

/** The game window: `done` resolves with its exit status once it has exited. */
export interface GameWindow {
  done: Promise<number | null>;
  stop: () => Promise<void>;
}

export interface RunOptions {
  cwd?: string;
}

/** Everything that leaves the process, so the self-test can fake it. */
export interface Host {
  platform: NodeJS.Platform;
  log: (line: string) => void;
  /** Runs a program to its end. */
  run: (program: string, args: readonly string[], options?: RunOptions) => { status: number | null; stdout: string };
  /** Starts a program in the background. */
  start: (program: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }) => Child;
  /** Opens the game window. */
  draw: (program: string, args: readonly string[], env: Record<string, string>) => GameWindow;
  freePort: () => Promise<number>;
  fetch: (url: string, init?: RequestInit) => Promise<{ status: number; json: () => Promise<unknown> }>;
  sleep: (ms: number) => Promise<void>;
  /** Calls `stop` on Ctrl+C and ends the command once it is done; returns how to stop listening. */
  onInterrupt: (stop: () => Promise<void>) => () => void;
}

/** What has been started or made, newest last, each with how to undo it. Only these are ever stopped or deleted. */
export class Started {
  private readonly undo: (() => void | Promise<void>)[] = [];
  private stopping: Promise<void> | null = null;

  add(undo: () => void | Promise<void>): void {
    this.undo.push(undo);
  }

  /** Undoes one after the other, newest first. A call while another runs waits for that one. */
  stopAll(log: (line: string) => void): Promise<void> {
    this.stopping ??= this.drain(log).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async drain(log: (line: string) => void): Promise<void> {
    for (let undo = this.undo.pop(); undo !== undefined; undo = this.undo.pop()) {
      try {
        await undo();
      } catch (error) {
        log(`Could not clean up: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

function must(host: Host, program: string, args: readonly string[], options?: RunOptions): string {
  const result = host.run(program, args, options);
  if (result.status !== 0) {
    throw new Error(`\`${program} ${args[0] ?? ""}\` failed (${String(result.status)}).`);
  }
  return result.stdout.trim();
}

/**
 * The Godot for the checkout's `.godot-version`, installed here or in the main checkout; for a version that was never
 * installed, one of its minor series. Nothing is downloaded.
 */
export function findGodot(roots: readonly string[], version: string): { gui: string; console: string } {
  const series = version.replace(/^(\d+\.\d+).*$/, "$1");
  for (const exact of [true, false]) {
    for (const root of roots) {
      const engines = join(root, ".godot-engine");
      const installed = existsSync(engines) ? readdirSync(engines).sort().reverse() : [];
      const found = installed.find((name) => (exact ? name === version : name.startsWith(series)));
      if (found !== undefined) {
        const gui = join(engines, found, `Godot_v${found}_win64.exe`);
        const console_ = join(engines, found, `Godot_v${found}_win64_console.exe`);
        if (existsSync(gui) && existsSync(console_)) {
          return { gui, console: console_ };
        }
      }
    }
  }
  throw new Error(`Godot ${version} is not installed. In Git Bash run: bash tools/godot/ensure.sh`);
}

/** Unpacks `ref` into a folder under `work`, which is outside the repository. */
function unpack(host: Host, root: string, work: string, ref: string): string {
  const commit = must(host, "git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: root });
  const checkout = join(work, "checkout");
  mkdirSync(checkout);
  must(host, "git", ["archive", "--format=tar", "-o", join(work, "checkout.tar"), commit], { cwd: root });
  // A relative name: a tar that reads `C:` as a remote host would fail on a full path.
  must(host, "tar", ["-xf", "../checkout.tar"], { cwd: checkout });
  return checkout;
}

/**
 * Old servers listen on every network interface. Their temporary copy is made to listen on this machine only.
 * Remove when: no set is taken again of a version from before the server had `LISTEN_HOST`.
 */
export function listenLocally(source: string): string {
  return source.replaceAll('host: "0.0.0.0"', 'host: "127.0.0.1"');
}

async function until(host: Host, what: string, check: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (await check()) {
      return;
    }
    await host.sleep(500);
  }
  throw new Error(`${what} did not come up within 60 seconds.`);
}

/** Starts a database and a server of its own and returns the server's URL and QA calls. */
async function startServer(host: Host, started: Started, checkout: string): Promise<{ url: string; api: Api }> {
  const password = randomBytes(12).toString("hex");
  const name = `cv-pictures-${randomBytes(4).toString("hex")}`;
  // Registered first: a container can be created and still fail to start. The name is this run's own.
  let created = false;
  started.add(() => {
    const removed = host.run("docker", ["rm", "-f", "-v", name]);
    if (created && removed.status !== 0) {
      throw new Error(`The container ${name} could not be removed.`);
    }
  });
  const container = must(host, "docker", [
    "run", "-d", "--name", name, "-e", `POSTGRES_PASSWORD=${password}`, "-p", "127.0.0.1::5432", POSTGRES_IMAGE,
  ]);
  created = true;
  const port = must(host, "docker", ["port", container, "5432/tcp"]).split("\n")[0]?.trim().split(":").pop() ?? "";
  // Over TCP: while the database initialises it answers on its own socket only.
  await until(
    host,
    "The database",
    () => host.run("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]).status === 0,
  );

  const serverPort = await host.freePort();
  const token = randomBytes(24).toString("hex");
  const child = host.start(process.execPath, ["src/index.ts"], {
    cwd: join(checkout, "server"),
    env: {
      DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
      PORT: String(serverPort),
      LISTEN_HOST: "127.0.0.1",
      QA_ENABLED: "true",
      QA_TOKEN: token,
      QA_RATE_LIMIT: "100000",
      INVITE_CODE_KEY: randomBytes(32).toString("base64"),
      FCM_SERVICE_ACCOUNT_FILE: "",
    },
  });
  started.add(() => child.stop());
  const url = `http://127.0.0.1:${String(serverPort)}`;
  await until(host, "The server", async () => {
    if (child.exited()) {
      throw new Error("The server exited while starting.");
    }
    try {
      return (await host.fetch(`${url}/health`)).status === 200;
    } catch {
      return false;
    }
  });
  const api: Api = async (method, path, body) => {
    const response = await host.fetch(`${url}${path}`, {
      method,
      headers: { "x-qa-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  return { url, api };
}

/** What `take_pictures.gd` reports, one object per line: the picture's name, and why when it was skipped. */
export function readResults(text: string): Map<string, string> {
  const results = new Map<string, string>();
  for (const line of text.split("\n").filter((entry) => entry.trim() !== "")) {
    const { name, skip } = JSON.parse(line) as { name: string; skip?: string };
    results.set(name, skip ?? "");
  }
  return results;
}

/** The width and height a PNG file says it has; zeros when it is too short to say. */
function pngSize(data: Buffer): [number, number] {
  return data.length < 24 ? [0, 0] : [data.readUInt32BE(16), data.readUInt32BE(20)];
}

async function take(host: Host, started: Started, root: string, args: Args, out: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "cv-pictures-"));
  started.add(() => {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });
  const gitCommon = host.run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root });
  const roots = gitCommon.status === 0 ? [root, dirname(gitCommon.stdout.trim())] : [root];

  let checkout = root;
  if (args.ref !== null) {
    checkout = unpack(host, root, work, args.ref);
    const index = join(checkout, "server", "src", "index.ts");
    writeFileSync(index, listenLocally(readFileSync(index, "utf8")));
    mkdirSync(join(checkout, dirname(DRIVER)), { recursive: true });
    copyFileSync(join(root, DRIVER), join(checkout, DRIVER));
  }
  const godot = findGodot(roots, readFileSync(join(checkout, ".godot-version"), "utf8").trim());
  if (!existsSync(join(checkout, "server", "node_modules"))) {
    host.log("Installing server dependencies (npm ci) ...");
    // npm is a batch file on Windows, which only the command prompt runs.
    must(host, "cmd", ["/d", "/c", "npm ci"], { cwd: join(checkout, "server") });
  }
  host.log("Importing the project ...");
  const importArgs = ["--headless", "--path", checkout, "--import"];
  // The first import can fail while it registers new class names.
  if (host.run(godot.console, importArgs).status !== 0) {
    must(host, godot.console, importArgs);
  }

  host.log("Starting a database and a server of its own ...");
  const { url, api } = await startServer(host, started, checkout);
  const account = ok(await api("POST", "/accounts", { name: "Player1" }), "Registering") as {
    account_id: string;
    token: string;
  };
  const project = readFileSync(join(checkout, "project.godot"), "utf8");
  const projectName = /^config\/name="(.*)"\r?$/m.exec(project)?.[1] ?? "";
  const appData = join(work, "appdata");
  const userDir = join(appData, "Godot", "app_userdata", projectName);
  mkdirSync(userDir, { recursive: true });
  writeFileSync(
    join(userDir, "session.json"),
    JSON.stringify({ account_id: account.account_id, token: account.token, server_url: url }),
  );
  const shots = await buildShots(api, account.account_id);

  const taken = join(work, "taken");
  mkdirSync(taken);
  const planFile = join(work, "plan.json");
  writeFileSync(planFile, JSON.stringify({ out: taken, shots }));
  host.log("Drawing the pictures (a game window opens and closes by itself) ...");
  const window = host.draw(
    godot.gui,
    ["--path", checkout, "--log-file", join(taken, "godot.log"), "-s", DRIVER, "--", planFile],
    { APPDATA: appData, CV_SERVER_URL: url },
  );
  // Stopped before the folder it writes in is deleted.
  started.add(() => window.stop());
  const status = await window.done;

  const resultsFile = join(taken, "results.jsonl");
  const results = readResults(existsSync(resultsFile) ? readFileSync(resultsFile, "utf8") : "");
  const unfinished = PICTURES.filter(
    ({ name }) => !results.has(name) || (results.get(name) === "" && !existsSync(join(taken, `${name}.png`))),
  );
  if (status !== 0 || unfinished.length > 0) {
    const log = join(taken, "godot.log");
    if (existsSync(log)) {
      host.log(readFileSync(log, "utf8").split("\n").slice(0, 60).join("\n"));
    }
    throw new Error(`The game did not finish the pictures (exit ${String(status)}); ${out} was left as it was.`);
  }
  for (const { name, size } of shots.filter(({ name }) => results.get(name) === "")) {
    const [width, height] = pngSize(readFileSync(join(taken, `${name}.png`)));
    if (width !== size[0] || height !== size[1]) {
      throw new Error(
        `The window could not be made ${String(size[0])} by ${String(size[1])} on this screen (${name}); ${out} was left as it was.`,
      );
    }
  }
  mkdirSync(out, { recursive: true });
  for (const { name } of PICTURES) {
    const file = join(out, `${name}.png`);
    // A picture this version lacks must not stay from an earlier run.
    rmSync(file, { force: true });
    const skip = results.get(name) as string;
    if (skip === "") {
      copyFileSync(join(taken, `${name}.png`), file);
      host.log(`Saved ${file}`);
    } else {
      host.log(`Skipped ${name}: ${skip}`);
    }
  }
}

/** The command; `root` is the repository it writes into. Returns the exit status. */
export async function run(argv: readonly string[], root: string, host: Host): Promise<number> {
  if (argv.includes("--help")) {
    host.log(HELP);
    return 0;
  }
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) {
      throw error;
    }
    host.log(`${error.message}\n\n${HELP}`);
    return 2;
  }
  const history = join(root, "docs", "history");
  if (!args.page) {
    if (host.platform !== "win32") {
      host.log("Taking pictures is supported on Windows only.");
      return 1;
    }
    if (host.run("docker", ["info"]).status !== 0) {
      host.log("Docker is not running. Start Docker Desktop and try again.");
      return 1;
    }
    const started = new Started();
    const forget = host.onInterrupt(() => started.stopAll(host.log));
    try {
      await take(host, started, root, args, join(history, `milestone-${args.milestone as string}`));
    } catch (error) {
      host.log(error instanceof Error ? error.message : String(error));
      return 1;
    } finally {
      await started.stopAll(host.log);
      forget();
    }
  }
  mkdirSync(history, { recursive: true });
  writeFileSync(join(history, "README.md"), historyPage(history));
  host.log(`Wrote ${join(history, "README.md")}. Look at every picture before committing any.`);
  return 0;
}

const realHost: Host = {
  platform: process.platform,
  log: (line) => {
    console.log(line);
  },
  run: (program, args, options = {}) => {
    const result = spawnSync(program, args, {
      ...options,
      encoding: "utf8",
      timeout: 600_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: result.status, stdout: result.stdout };
  },
  start: (program, args, options) => {
    const child = spawn(program, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: "ignore" });
    const gone = new Promise<void>((done) => {
      child.on("error", () => {
        done();
      });
      child.on("exit", () => {
        done();
      });
    });
    const stop = (): Promise<void> => {
      child.kill();
      return gone;
    };
    return { stop, exited: () => child.exitCode !== null || child.signalCode !== null };
  },
  draw: (program, args, env) => {
    // Not the console build: that one starts the game as a child, which a kill would leave running.
    const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: "ignore" });
    const timer = setTimeout(() => {
      child.kill();
    }, GODOT_TIMEOUT_MS);
    const done = new Promise<number | null>((resolve) => {
      const finish = (status: number | null): void => {
        clearTimeout(timer);
        resolve(status);
      };
      child.on("error", () => {
        finish(null);
      });
      child.on("exit", finish);
    });
    const stop = async (): Promise<void> => {
      child.kill();
      await done;
    };
    return { done, stop };
  },
  freePort: () =>
    new Promise((done, fail) => {
      const probe = createServer();
      probe.on("error", fail);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        probe.close(() => {
          done(typeof address === "object" && address !== null ? address.port : 0);
        });
      });
    }),
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) =>
    new Promise((done) => {
      setTimeout(done, ms);
    }),
  onInterrupt: (stop) => {
    const handler = (): void => {
      void stop().finally(() => {
        process.exit(130);
      });
    };
    process.once("SIGINT", handler);
    process.once("SIGTERM", handler);
    return () => {
      process.off("SIGINT", handler);
      process.off("SIGTERM", handler);
    };
  },
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2), resolve(import.meta.dirname, "..", ".."), realHost);
}
