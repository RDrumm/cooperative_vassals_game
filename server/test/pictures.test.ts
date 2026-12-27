/** Covers the standard pictures command (`scripts/pictures.ts`, #477): the file names and the page, a picture a version does not have, stopping only what the command started, and how the situation is set up. Docker, the server and the game window are fakes, so no display, database or Docker is needed; `tools/pictures/take_pictures.gd` itself only runs in a window and is not covered. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PICTURES, buildShots, findGodot, historyPage, listenLocally, parseArgs, planSituation, run } from "../scripts/pictures.ts";
import type { Api, Child, GameWindow, Host, Shot, ViewJson } from "../scripts/pictures.ts";

const NAMES = [
  "01-game-list",
  "02-map-player",
  "03-map-revealed",
  "04-hold",
  "05-order",
  "06-fight",
  "07-damaged-road",
  "08-phone",
];
const CONTAINER = "container-of-this-run";

/** What the faked version of the game can do; a route it lacks answers 404. */
interface Version {
  reveal: boolean;
  raid: boolean;
  combat: boolean;
  maxSeats: number;
  /** False for raids that find nothing to damage. */
  damages?: boolean;
  /** False for a version that cannot place a unit. */
  units?: boolean;
  /** How many spaces the road south from the hold has, the hold included; all nine when absent. */
  length?: number;
}

const NEWEST: Version = { reveal: true, raid: true, combat: true, maxSeats: 8 };

/** A straight road south from the hold, and a side road far from it to raid. */
function view(fighting: boolean, length = 9): ViewJson {
  const road = ["0,0", "0,1", "0,2", "0,3", "0,4", "0,5", "0,6", "0,7", "0,8"].slice(0, length);
  return {
    seat: 0,
    map: {
      spaces: road,
      edges: road.slice(1).map((to, i) => ({ from: road[i] as string, to, road: {} })),
      places: { market: "9,9", capital: [], holds: [{ seat: 0, space: "0,0" }] },
    },
    units: {
      own: [{ id: "soldier-1", kind: "soldier", space: "0,1" }],
      enemies: fighting ? [{ space: "0,3", fighting: true }] : [],
    },
  };
}

function fakeApi(version: Version, calls: string[] = []): Api {
  return async (method, path, body) => {
    calls.push(`${method} ${path}`);
    const answer = (status: number, reply: unknown = {}): Promise<{ status: number; body: unknown }> =>
      Promise.resolve({ status, body: reply });
    if (path === "/accounts") {
      return answer(201, { account_id: "account", token: "token" });
    }
    if (path === "/qa/games") {
      const seats = (body as { seats: number }).seats;
      return seats > version.maxSeats ? answer(400) : answer(201, { id: "game" });
    }
    if (path.endsWith("/view/0")) {
      return answer(200, view(version.combat && calls.some((call) => call.endsWith("/units")), version.length));
    }
    if (path.endsWith("/units")) {
      return version.units === false ? answer(404) : answer(201, { unitId: "raider" });
    }
    if (path.endsWith("/raid")) {
      const damaged = version.damages !== false;
      return version.raid ? answer(200, { raid: { damaged, target: damaged ? "0,7" : null } }) : answer(404);
    }
    if (path.endsWith("/reveal")) {
      const units = [
        { id: "a", kind: "soldier", space: "0,1", seat: 0 },
        { id: "b", kind: "scout", space: "0,8", seat: 1 },
      ];
      return version.reveal
        ? answer(200, { map: { edges: [] }, units, enemies: [], seats: [{ seat: 0, intel: [] }] })
        : answer(404);
    }
    return answer(200);
  };
}

let root: string;
let lines: string[];
let commands: string[];
let killed: number;
let workFolder: string;

interface Fake {
  version?: Version;
  /** What the game window does instead of saving every planned picture. */
  window?: (folder: string, interrupt: () => Promise<void>) => GameWindow;
  /** The width of the saved pictures, when not the one asked for. */
  width?: number;
  dockerRunFails?: boolean;
}

/** The start of a PNG file of that size, as far as the command reads it, then `text`. */
function png(width: number, height: number, text: string): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(text)]);
}

const ended = (status: number): GameWindow => ({ done: Promise.resolve(status), stop: () => Promise.resolve() });

function host(fake: Fake = {}): Host {
  const api = fakeApi(fake.version ?? NEWEST);
  let interrupt = (): Promise<void> => Promise.resolve();
  return {
    platform: "win32",
    log: (line): void => {
      lines.push(line);
    },
    run: (program, args): { status: number; stdout: string } => {
      commands.push(`${program} ${args.join(" ")}`);
      if (program === "docker" && args[0] === "run") {
        return fake.dockerRunFails === true ? { status: 1, stdout: "" } : { status: 0, stdout: `${CONTAINER}\n` };
      }
      if (program === "docker" && args[0] === "port") {
        return { status: 0, stdout: "127.0.0.1:50000\n" };
      }
      return { status: program === "git" ? 1 : 0, stdout: "" };
    },
    start: (): Child => {
      commands.push("start server");
      return {
        stop: (): Promise<void> => {
          killed++;
          return Promise.resolve();
        },
        exited: (): boolean => false,
      };
    },
    draw: (_program, args): GameWindow => {
      const plan = JSON.parse(readFileSync(args.at(-1) as string, "utf8")) as { out: string; shots: Shot[] };
      workFolder = dirname(plan.out);
      if (fake.window !== undefined) {
        return fake.window(plan.out, interrupt);
      }
      const results = plan.shots.map((shot) => {
        if (shot.skip === undefined) {
          const [width, height] = shot.size;
          writeFileSync(join(plan.out, `${shot.name}.png`), png(fake.width ?? width, height, shot.name));
        }
        return JSON.stringify({ name: shot.name, skip: shot.skip });
      });
      writeFileSync(join(plan.out, "results.jsonl"), results.join("\n"));
      return ended(0);
    },
    freePort: (): Promise<number> => Promise.resolve(50001),
    fetch: async (url, init): Promise<{ status: number; json: () => Promise<unknown> }> => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        return { status: 200, json: () => Promise.resolve({}) };
      }
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      const reply = await api(init?.method === "POST" || path === "/accounts" ? "POST" : "GET", path, body);
      return { status: reply.status, json: () => Promise.resolve(reply.body) };
    },
    sleep: (): Promise<void> => Promise.resolve(),
    onInterrupt: (stop): (() => void) => {
      interrupt = stop;
      return (): void => {};
    },
  };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pictures-test-"));
  lines = [];
  commands = [];
  killed = 0;
  workFolder = "";
  write(".godot-version", "4.7.2-stable\n");
  write("project.godot", '[application]\n\nconfig/name="A Game"\n');
  write(".godot-engine/4.7.2-stable/Godot_v4.7.2-stable_win64.exe", "");
  write(".godot-engine/4.7.2-stable/Godot_v4.7.2-stable_win64_console.exe", "");
  mkdirSync(join(root, "server", "node_modules"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const set = (): string => join(root, "docs", "history", "milestone-6");
const page = (): string => readFileSync(join(root, "docs", "history", "README.md"), "utf8");
const removals = (): string[] => commands.filter((command) => /^docker (rm|stop|kill|compose)/.test(command));
/** The removal of the container this run named, which is all that may be removed. */
const ownRemoval = (): string => {
  const name = commands.join("\n").match(/--name (cv-pictures-[0-9a-f]{8}) /)?.[1];
  assert.ok(name !== undefined, "no container was named");
  return `docker rm -f -v ${name}`;
};
const take = (fake?: Fake): Promise<number> => run(["--milestone", "6"], root, host(fake));

describe("the standard pictures: files and page", () => {
  /** The file names are the same in every set, so two sets can be laid side by side; renaming one breaks that. */
  it("saves each picture under its fixed name and shows it on the page with its caption", async () => {
    assert.equal(await take(), 0, lines.join("\n"));
    assert.deepEqual(readdirSync(set()).sort(), NAMES.map((name) => `${name}.png`));
    assert.deepEqual(PICTURES.map(({ name }) => name), NAMES);
    for (const { name, caption } of PICTURES) {
      assert.ok(page().includes(`![${caption}](milestone-6/${name}.png)`), name);
    }
    assert.ok(!page().includes("Not in this version"));
  });

  /** The page runs from the oldest milestone to the newest, with 8B after 8 and 10 after 9, and keeps a written note. */
  it("orders the milestones by number and carries each folder's note", () => {
    for (const folder of ["milestone-10", "milestone-8B", "milestone-8", "milestone-9", "not-a-set"]) {
      write(`history/${folder}/01-game-list.png`, "");
    }
    write("history/milestone-1/NOTE.md", "This version did not run.\n");
    const text = historyPage(join(root, "history"));
    assert.deepEqual(text.match(/^## .*$/gm), [
      "## Milestone 1",
      "## Milestone 8",
      "## Milestone 8B",
      "## Milestone 9",
      "## Milestone 10",
    ]);
    assert.ok(text.includes("## Milestone 1\n\nThis version did not run.\n\n## Milestone 8"));
    assert.ok(!text.includes("not-a-set"));
  });

  /** A milestone name goes into a folder path, so anything but a number with an optional letter is refused. */
  it("refuses a missing or odd milestone and unknown arguments, starting nothing", async () => {
    for (const argv of [[], ["--milestone"], ["--milestone", "../6"], ["--milestone", "6", "--seed", "1"]]) {
      assert.equal(await run(argv, root, host()), 2, argv.join(" "));
    }
    assert.deepEqual(commands, []);
    assert.deepEqual(parseArgs(["--milestone", "8B", "--ref", "abc"]), { milestone: "8B", ref: "abc", page: false });
  });

  /** `--page` rewrites the page after a set was removed or a note added, without opening anything. */
  it("rewrites only the page with --page", async () => {
    assert.equal(await run(["--page"], root, host()), 0);
    assert.deepEqual(commands, []);
    assert.ok(existsSync(join(root, "docs", "history", "README.md")));
  });
});

describe("the standard pictures: a version that lacks something", () => {
  /** A missing feature skips its picture with the reason; an earlier run's file must not pass for this version's. */
  it("skips the picture, says why, drops the stale file and lists it on the page", async () => {
    write("docs/history/milestone-6/07-damaged-road.png", "stale");
    assert.equal(await take({ version: { ...NEWEST, raid: false, reveal: false } }), 0, lines.join("\n"));
    assert.ok(lines.includes("Skipped 07-damaged-road: this version has no raids"), lines.join("\n"));
    assert.ok(lines.includes("Skipped 03-map-revealed: this version has no way to show everything"));
    assert.ok(!existsSync(join(set(), "07-damaged-road.png")));
    assert.ok(existsSync(join(set(), "06-fight.png")));
    assert.ok(page().includes("Not in this version: The whole map with nothing hidden. A damaged road."));
  });

  /** Before Milestone 5 a game has at most 3 seats and no fights; the set is still taken. */
  it("falls back to 3 seats and skips the fight where raiders do not fight", async () => {
    const calls: string[] = [];
    const shots = await buildShots(fakeApi({ reveal: false, raid: false, combat: false, maxSeats: 3 }, calls), "a");
    assert.equal(calls.filter((call) => call === "POST /qa/games").length, 2);
    assert.equal(shots.find((shot) => shot.name === "06-fight")?.skip, "this version has no fights");
    assert.equal(shots.find((shot) => shot.name === "04-hold")?.skip, undefined);
    assert.deepEqual(shots.map((shot) => shot.name), NAMES);
  });

  /** The picture with nothing hidden has every space in vision and every seat's units, the others' as allies. */
  it("builds the revealed view from every seat's units", async () => {
    const shots = await buildShots(fakeApi(NEWEST), "a");
    const revealed = shots.find((shot) => shot.name === "03-map-revealed")?.view;
    assert.deepEqual(revealed?.vision, view(false).map.spaces);
    assert.equal(revealed.units.own.length, 1);
    assert.equal(revealed.units.allies?.length, 1);
  });
});

describe("the standard pictures: what gets stopped", () => {
  /** Only the container and server this run started are removed; nothing is stopped by name or through compose. */
  it("removes its own container, server and temporary folder after a run", async () => {
    assert.equal(await take(), 0, lines.join("\n"));
    assert.deepEqual(removals(), [ownRemoval()]);
    assert.equal(killed, 1);
    assert.ok(workFolder !== "" && !existsSync(workFolder));
  });

  /** A failed window run still cleans up, and leaves the pictures of the run before as they were. */
  it("cleans up and keeps the earlier set when the game fails", async () => {
    write("docs/history/milestone-6/01-game-list.png", "earlier");
    assert.equal(await take({ window: () => ended(1) }), 1);
    assert.deepEqual(removals(), [ownRemoval()]);
    assert.equal(killed, 1);
    assert.equal(readFileSync(join(set(), "01-game-list.png"), "utf8"), "earlier");
    assert.ok(!existsSync(join(root, "docs", "history", "README.md")));
  });

  /**
   * Ctrl+C while the window is open stops it and waits until it has exited before deleting the folder it writes in,
   * and stops everything once. The fake window goes on writing there until it exits, which is after a moment: a folder
   * deleted too early would be back.
   */
  it("waits for the window to exit before deleting its folder on an interrupt", async () => {
    let stops = 0;
    const window = (folder: string, interrupt: () => Promise<void>): GameWindow => {
      let exit = (): void => {};
      const done = new Promise<number>((resolve) => {
        exit = (): void => {
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, "godot.log"), "still writing");
          resolve(1);
        };
      });
      setImmediate(() => void interrupt());
      return {
        done,
        stop: async (): Promise<void> => {
          stops++;
          setTimeout(exit, 20);
          await done;
        },
      };
    };
    assert.equal(await take({ window }), 1);
    assert.equal(stops, 1);
    assert.deepEqual(removals(), [ownRemoval()]);
    assert.equal(killed, 1);
    assert.ok(workFolder !== "" && !existsSync(workFolder));
  });

  /** A container can be created and then fail to start, so this run's own name is removed; no server is started. */
  it("removes its own container and starts no server when its database fails to start", async () => {
    assert.equal(await take({ dockerRunFails: true }), 1);
    assert.deepEqual(removals(), [ownRemoval()]);
    assert.ok(!commands.includes("start server"));
  });
});

describe("the standard pictures: a failure is not a missing feature", () => {
  /** A version with raids whose raids damage nothing must not be listed as lacking them, nor lose its picture. */
  it("fails and keeps the earlier set when no road can be raided", async () => {
    write("docs/history/milestone-6/07-damaged-road.png", "earlier");
    assert.equal(await take({ version: { ...NEWEST, damages: false } }), 1);
    assert.ok(lines.some((line) => line.startsWith("No road near the hold could be raided")), lines.join("\n"));
    assert.equal(readFileSync(join(set(), "07-damaged-road.png"), "utf8"), "earlier");
    assert.deepEqual(removals(), [ownRemoval()]);
  });

  /** A map with no room for the fight says nothing about whether the version has fights. */
  it("fails when a version with units has no space for the fight", async () => {
    await assert.rejects(buildShots(fakeApi({ ...NEWEST, length: 3 }), "a"), /No space near the hold for the fight/);
  });

  /** A map with nowhere to send the Soldier must not list orders as missing from the version. */
  it("fails when a version with units has no order to give", async () => {
    const version = { ...NEWEST, raid: false, combat: false, length: 4 };
    await assert.rejects(buildShots(fakeApi(version), "a"), /No Soldier or destination/);
  });

  /** Without units there is nothing to fight or order, however small the map: skipped, not failed. */
  it("still skips the fight and the order in a version without units", async () => {
    const shots = await buildShots(fakeApi({ ...NEWEST, units: false, length: 3 }), "a");
    assert.equal(shots.find((shot) => shot.name === "06-fight")?.skip, "this version has no units on the map");
    assert.equal(shots.find((shot) => shot.name === "05-order")?.skip, "this version has no unit to order");
  });

  /** A screen too small for the window is no fault of the version: nothing is replaced. */
  it("fails and keeps the earlier set when a picture has the wrong size", async () => {
    write("docs/history/milestone-6/01-game-list.png", "earlier");
    assert.equal(await take({ width: 800 }), 1);
    assert.ok(lines.some((line) => line.startsWith("The window could not be made 900 by 960")), lines.join("\n"));
    assert.equal(readFileSync(join(set(), "01-game-list.png"), "utf8"), "earlier");
  });
});

describe("the standard pictures: setup", () => {
  /** The same map gives the same places; the raider is tried out of every Soldier's reach, or it would fight. */
  it("picks the same spaces from the same view, with the raid away from the Soldiers", () => {
    const plan = planSituation(view(false));
    assert.deepEqual(planSituation(view(false)), plan);
    assert.equal(plan.hold, "0,0");
    assert.deepEqual(plan.soldiers, ["0,1"]);
    assert.equal(plan.fight, "0,3");
    assert.equal(plan.raids[0], "0,8");
    assert.ok(!plan.raids.includes("0,5"), "a space 2 from the fighting Soldier is protected");
  });

  /**
   * The fixed map before Milestone 5 has named spaces and a view without places or starting units: the hold comes from
   * the reveal, and the units and the order are still set up.
   */
  it("sets up on the old fixed map, taking the hold from the reveal", () => {
    const spaces = ["A_hold", "a1", "a2", "hub", "b2"];
    const old: ViewJson = {
      seat: 0,
      map: { spaces, edges: spaces.slice(1).map((to, i) => ({ from: spaces[i] as string, to, road: {} })) },
      units: { own: [] },
    };
    const plan = planSituation(old, "A_hold");
    assert.deepEqual(plan.soldiers, ["a1"]);
    assert.equal(plan.scout, "a2");
    assert.equal(plan.destination, "b2");
    assert.throws(() => planSituation(old), /no hold and no unit/);
  });

  /** Old servers listened on every interface; their temporary copy must not reach the home network. */
  it("makes an old server listen on this machine only", () => {
    assert.equal(listenLocally('app.listen({ port, host: "0.0.0.0" })'), 'app.listen({ port, host: "127.0.0.1" })');
    assert.equal(listenLocally("app.listen({ port, host: config.host })"), "app.listen({ port, host: config.host })");
  });

  /** An installed engine is used, the exact version first, then one of its minor series; nothing is downloaded. */
  it("finds the installed Godot and says how to install a missing one", () => {
    assert.ok(findGodot([root], "4.7.2-stable").gui.endsWith("Godot_v4.7.2-stable_win64.exe"));
    assert.ok(findGodot([join(root, "none"), root], "4.7-stable").gui.endsWith("Godot_v4.7.2-stable_win64.exe"));
    assert.throws(() => findGodot([root], "5.0-stable"), /ensure\.sh/);
  });
});
