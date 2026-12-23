/**
 * The map workbench (#344): draws pages of generated maps as PNG images, for tuning the `map_*` settings by eye.
 * It needs no server, database or game: this script runs the real generator and hands the maps to
 * `tools/map/render_sheet.gd`, which draws them with the game's own `MapView`. See `docs/map-tuning.md`.
 *
 *   node server/scripts/map-workbench.ts [--players 4,8] [--seeds 1-3] [--variant <settings>]...
 *        [--save <name>] [--list] [--map-size <pixels>]
 *
 * `<settings>` is `default`, the name of a saved set, or `map_x=1,map_y=2`; a saved name may be followed by changes
 * (`wide,map_x=1`). PowerShell splits a comma list into separate arguments, so every value after a flag is joined
 * back together.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateMap } from "../src/world/map-pick.ts";
import { MAP_GENERATOR_VERSION, hexDistance, isPassable, isRough, parseSpaceId } from "../src/world/mapgen.ts";
import type { GameMap, MapTerrain } from "../src/world/mapgen.ts";
import {
  DEFAULT_RULESET,
  PLAYER_COUNTS,
  PLAYER_COUNTS_TEXT,
  defaultRuleset,
  isPlayerCount,
  resolveRuleset,
} from "../src/world/ruleset.ts";
import type { PlayerCount, Ruleset } from "../src/world/ruleset.ts";

export const USAGE = `Draws pages of generated maps into build/map-workbench/.

  node server/scripts/map-workbench.ts                              seeds 1-3, for 4 and 8 players
  node server/scripts/map-workbench.ts --players 8 --seeds 1-6
  node server/scripts/map-workbench.ts --variant default --variant map_town_distance_hexes=2
  node server/scripts/map-workbench.ts --players 8 --variant map_outer_width_hexes=12 --save wide
  node server/scripts/map-workbench.ts --variant default --variant wide
  node server/scripts/map-workbench.ts --list                       the saved sets

  --players <list>     4, 8 or 4,8 (without it: the sizes the saved sets are for, or both)
  --seeds <list>       which maps, for example 1,2,7 or 1-6
  --variant <set>      default, a saved name, or map_x=1,map_y=2; give it again to compare side by side
  --save <name>        save the one --variant, for one --players size, under a name (docs/map-settings/)
  --map-size <pixels>  size of each map, 200 to 4000 (default 900); 1800 shows terrain pictures`;

const MAP_KEYS = (Object.keys(DEFAULT_RULESET) as (keyof Ruleset)[]).filter((key) => key.startsWith("map_"));
const MAX_MAPS = 200;
/** A page wider or taller than this is beyond what a graphics card draws. */
const MAX_PAGE_PIXELS = 16_000;
/** `map_sheet.gd` puts fewer rows on a page when tall labels would take it past the limit. */
const MAX_ROWS_PER_PAGE = 4;

/** Written by `render_sheet.gd` before it draws: the names of the pages it is going to save. */
const PAGE_LIST = "pages.json";
const MAX_OUTPUT_LINES = 60;

/** A mistake in the command itself: nothing is drawn. */
export class UsageError extends Error {}

export interface Options {
  /** Empty when not given: then the sizes the saved sets are for, or every size. */
  players: PlayerCount[];
  seeds: number[];
  variants: string[];
  save: string | null;
  list: boolean;
  help: boolean;
  mapSize: number;
}

export type Settings = Record<string, number>;

export interface Variant {
  name: string;
  /** The size of game its saved set is for; null when it starts from the defaults. */
  savedFor: PlayerCount | null;
  overrides: Settings;
}

export interface Cell {
  players: PlayerCount;
  seed: number;
  variant: string;
  /** The `map_*` settings that differ from the defaults for this many players, one line each. */
  changes: string[];
  /** How much of the finished map each kind of terrain covers (`terrainAmounts`); empty when there is no map. */
  amounts: string[];
  /** Why the map could not be made, or null. */
  error: string | null;
  map: GameMap | null;
}

export interface Sheet {
  mapSize: number;
  columns: number;
  rowsPerPage: number;
  cells: Cell[];
}

/** "1,3,5-7" as numbers, without repeats. */
function numberList(text: string, flag: string, min: number, max: number): number[] {
  const found = new Set<number>();
  for (const part of text.split(",").filter((item) => item !== "")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part);
    const first = Number(match?.[1]);
    const last = Number(match?.[2] ?? match?.[1]);
    if (match === null || first < min || last > max || last < first || last - first >= MAX_MAPS) {
      throw new UsageError(`${flag}: "${part}" is not a number or range from ${String(min)} to ${String(max)}`);
    }
    for (let value = first; value <= last; value += 1) {
      found.add(value);
    }
  }
  if (found.size === 0) {
    throw new UsageError(`${flag} needs at least one number`);
  }
  return [...found];
}

export function parseArgs(argv: readonly string[]): Options {
  const options: Options = {
    players: [],
    seeds: [1, 2, 3],
    variants: [],
    save: null,
    list: false,
    help: false,
    mapSize: 900,
  };
  for (let at = 0; at < argv.length; ) {
    const flag = argv[at] as string;
    at += 1;
    const values: string[] = [];
    while (at < argv.length && !(argv[at] as string).startsWith("--")) {
      values.push(argv[at] as string);
      at += 1;
    }
    const value = values.join(",");
    if (flag === "--list" || flag === "--help") {
      if (value !== "") {
        throw new UsageError(`${flag} takes no value`);
      }
      options[flag === "--list" ? "list" : "help"] = true;
      continue;
    }
    if (!["--players", "--seeds", "--variant", "--save", "--map-size"].includes(flag)) {
      throw new UsageError(`unknown option "${flag}"`);
    }
    if (value === "") {
      throw new UsageError(`${flag} needs a value`);
    }
    if (flag === "--players") {
      const players = numberList(value, flag, 1, 100);
      if (!players.every(isPlayerCount)) {
        throw new UsageError(`--players must be ${PLAYER_COUNTS_TEXT}`);
      }
      options.players = players;
    } else if (flag === "--seeds") {
      options.seeds = numberList(value, flag, 0, 4_294_967_295);
    } else if (flag === "--variant") {
      options.variants.push(value);
    } else if (flag === "--save") {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(value) || value === "default") {
        throw new UsageError(`--save: "${value}" is not a name (small letters, digits, - and _; not "default")`);
      }
      options.save = value;
    } else {
      options.mapSize = Number(value);
      if (!Number.isInteger(options.mapSize) || options.mapSize < 200 || options.mapSize > 4000) {
        throw new UsageError("--map-size must be a whole number from 200 to 4000");
      }
    }
  }
  return options;
}

export function savedNames(settingsDir: string): string[] {
  if (!existsSync(settingsDir)) {
    return [];
  }
  return readdirSync(settingsDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

/** A saved set: every `map_*` setting, and the size of game it was saved for. */
function loadSaved(settingsDir: string, name: string): { players: PlayerCount; settings: Settings } {
  const names = savedNames(settingsDir);
  if (!names.includes(name)) {
    const known = names.length === 0 ? "none yet" : names.join(", ");
    throw new UsageError(`there is no saved set "${name}" (saved sets: ${known})`);
  }
  let file: { players?: unknown; settings?: unknown };
  try {
    file = JSON.parse(readFileSync(join(settingsDir, `${name}.json`), "utf8")) as typeof file;
  } catch (error) {
    throw new UsageError(`the saved set "${name}" cannot be read: ${(error as Error).message}`);
  }
  const { players, settings } = file;
  if (typeof settings !== "object" || settings === null) {
    throw new UsageError(`the saved set "${name}" has no settings`);
  }
  if (!isPlayerCount(players)) {
    throw new UsageError(`the saved set "${name}" does not say whether it is for ${PLAYER_COUNTS_TEXT} players`);
  }
  return { players, settings: settings as Settings };
}

/** A `--variant` value: an optional `default` or saved name, then `key=value` changes. */
export function parseVariant(spec: string, settingsDir: string): Variant {
  let overrides: Settings = {};
  let savedFor: PlayerCount | null = null;
  for (const [index, part] of spec.split(",").filter((item) => item !== "").entries()) {
    const equals = part.indexOf("=");
    if (equals >= 0) {
      const value = part.slice(equals + 1).trim();
      // An empty or non-number value stays not-a-number, which the ruleset check reports by name.
      overrides[part.slice(0, equals).trim()] = value === "" ? Number.NaN : Number(value);
    } else if (index > 0) {
      throw new UsageError(`--variant "${spec}": "${part}" must be key=value (a saved name goes first)`);
    } else if (part !== "default") {
      const saved = loadSaved(settingsDir, part);
      overrides = { ...saved.settings };
      savedFor = saved.players;
    }
  }
  return { name: spec, savedFor, overrides };
}

/** The ruleset of a game of `players` for a set of `map_*` changes; throws with every problem. */
export function rulesetFor(overrides: Settings, players: PlayerCount): Ruleset {
  const others = Object.keys(overrides).filter((key) => !(MAP_KEYS as string[]).includes(key));
  if (others.length > 0) {
    throw new RangeError(`not a map setting: ${others.join(", ")}`);
  }
  return resolveRuleset(overrides, players);
}

export function changesFrom(overrides: Settings, players: PlayerCount): string[] {
  const defaults = defaultRuleset(players) as unknown as Record<string, number | undefined>;
  return Object.entries(overrides)
    .filter(([key, value]) => defaults[key] !== value)
    .map(([key, value]) => {
      const usual = defaults[key];
      return `${key} = ${String(value)}${usual === undefined ? "" : ` (default ${String(usual)})`}`;
    });
}

/** Saves every `map_*` setting, so the same maps come back even after the defaults change. */
export function saveSettings(settingsDir: string, name: string, overrides: Settings, players: PlayerCount): string {
  const path = join(settingsDir, `${name}.json`);
  if (existsSync(path)) {
    throw new UsageError(`"${name}" is already saved; pick another name (or delete ${path} first)`);
  }
  let config: Ruleset;
  try {
    config = rulesetFor(overrides, players);
  } catch (error) {
    throw new UsageError(`not saved: ${(error as Error).message}`);
  }
  const settings = Object.fromEntries(MAP_KEYS.map((key) => [key, config[key]]));
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(path, `${JSON.stringify({ generatorVersion: MAP_GENERATOR_VERSION, players, settings }, null, 2)}\n`);
  return path;
}

/** The sizes to draw when the command names none: those the saved sets are for, or every size. */
function sizesFor(variants: readonly Variant[]): PlayerCount[] {
  const saved = PLAYER_COUNTS.filter((players) => variants.some((variant) => variant.savedFor === players));
  return saved.length > 0 ? saved : [...PLAYER_COUNTS];
}

/** One line for each saved set drawn at a size of game it was not saved for. */
function sizeWarnings(players: readonly PlayerCount[], variants: readonly Variant[]): string[] {
  return variants.flatMap(({ name, savedFor }) =>
    players
      .filter((size) => savedFor !== null && size !== savedFor)
      .map((size) => `Note: "${name}" was saved for ${String(savedFor)} players and is also drawn for ${String(size)}.`),
  );
}

/**
 * How much open, rough and impassable ground a finished map has outside the capital: in all, in the middle ring (up to
 * and with the holds' own ring) and in the outer ring, then each type of terrain. A road changes nothing here.
 */
export function terrainAmounts(map: GameMap): string[] {
  const fromMarket = (id: string): number => hexDistance(parseSpaceId(map.market), parseSpaceId(id));
  const capital = new Set(map.capital);
  const land = map.spaces.filter((id) => !capital.has(id));
  const holds = Math.max(...map.domains.map((domain) => fromMarket(domain.hold)));
  const percent = (ids: readonly string[], matches: (terrain: MapTerrain) => boolean): string => {
    const found = ids.filter((id) => matches(map.terrain[id] as MapTerrain)).length;
    return `${String(Math.round((100 * found) / Math.max(1, ids.length)))}%`;
  };
  const totals = (ids: readonly string[]): string =>
    `open ${percent(ids, (kind) => kind === "open")}, rough ${percent(ids, isRough)}, ` +
    `impassable ${percent(ids, (kind) => !isPassable(kind))}`;
  const kinds: MapTerrain[] = ["forest", "hills", "mountains", "river", "lake"];
  return [
    `all: ${totals(land)}`,
    `middle ring: ${totals(land.filter((id) => fromMarket(id) <= holds))}`,
    `outer ring: ${totals(land.filter((id) => fromMarket(id) > holds))}`,
    kinds.map((kind) => `${kind} ${percent(land, (each) => each === kind)}`).join(", "),
  ];
}

/** Every map the options ask for. A set the generator refuses gives cells with an `error`, not a failure. */
export function buildSheet(options: Options, variants: readonly Variant[], generate = generateMap): Sheet {
  const count = options.players.length * options.seeds.length * variants.length;
  if (count > MAX_MAPS) {
    throw new UsageError(`that is ${String(count)} maps; ask for at most ${String(MAX_MAPS)} at a time`);
  }
  const columns = variants.length > 1 ? variants.length : Math.min(3, options.seeds.length);
  if (columns * options.mapSize > MAX_PAGE_PIXELS) {
    throw new UsageError("the page would be too wide: use fewer variants or a smaller --map-size");
  }
  const cells: Cell[] = [];
  for (const players of options.players) {
    for (const seed of options.seeds) {
      for (const variant of variants) {
        const cell: Cell = {
          players,
          seed,
          variant: variant.name,
          changes: changesFrom(variant.overrides, players),
          amounts: [],
          error: null,
          map: null,
        };
        try {
          cell.map = generate(seed, players, rulesetFor(variant.overrides, players));
          cell.amounts = terrainAmounts(cell.map);
        } catch (error) {
          cell.error = (error as Error).message;
        }
        cells.push(cell);
      }
    }
  }
  return { mapSize: options.mapSize, columns, rowsPerPage: MAX_ROWS_PER_PAGE, cells };
}

/** One line for each distinct refusal. */
export function refusals(sheet: Sheet): string[] {
  const lines = sheet.cells
    .filter((cell) => cell.error !== null)
    .map((cell) => `Not drawn: ${cell.variant}, ${String(cell.players)} players: ${cell.error ?? ""}`);
  return [...new Set(lines)];
}

export interface Io {
  root: string;
  log: (line: string) => void;
  /** Draws `sheetPath` into `outDir`; false when it failed. */
  render: (root: string, sheetPath: string, outDir: string) => boolean;
  now: Date;
}

/** "2026-01-31_14-05-09" in the computer's own time, so folder names match the clock on the wall. */
export function localStamp(now: Date): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19).replaceAll(":", "-").replace("T", "_");
}

/** The whole command; returns the exit code. */
export function run(argv: readonly string[], io: Io): number {
  try {
    const options = parseArgs(argv);
    const settingsDir = join(io.root, "docs", "map-settings");
    if (options.help) {
      io.log(USAGE);
      return 0;
    }
    if (options.list) {
      const names = savedNames(settingsDir);
      io.log(names.length === 0 ? "No saved sets yet (--save <name> makes one)." : "Saved sets:");
      for (const name of names) {
        const { players, settings } = loadSaved(settingsDir, name);
        const changes = changesFrom(settings, players);
        io.log(`  ${name} (${String(players)} players): ${changes.length === 0 ? "the default settings" : changes.join(", ")}`);
      }
      return 0;
    }
    const specs = options.variants.length === 0 ? ["default"] : options.variants;
    const variants = specs.map((spec) => parseVariant(spec, settingsDir));
    if (options.save !== null && variants.length !== 1) {
      throw new UsageError("--save takes one --variant at a time");
    }
    if (options.players.length === 0) {
      options.players = sizesFor(variants);
    }
    const [size, ...otherSizes] = options.players;
    if (options.save !== null && otherSizes.length > 0) {
      throw new UsageError(`--save needs one size of game: add --players ${PLAYER_COUNTS.join(" or --players ")}`);
    }
    const sheet = buildSheet(options, variants);
    sizeWarnings(options.players, variants).forEach(io.log);
    refusals(sheet).forEach(io.log);
    // Last, so that a command that fails leaves nothing saved.
    if (options.save !== null && size !== undefined) {
      const refused = sheet.cells.find((cell) => cell.error !== null);
      if (refused !== undefined) {
        throw new UsageError(`not saved: ${refused.error ?? ""}`);
      }
      const path = saveSettings(settingsDir, options.save, variants[0]?.overrides ?? {}, size);
      io.log(`Saved as "${options.save}" in ${path}`);
    }

    const stamp = localStamp(io.now);
    const base = join(io.root, "build", "map-workbench");
    const outDir = join(base, stamp);
    mkdirSync(outDir, { recursive: true });
    // Keeps Godot from importing the images as game assets.
    writeFileSync(join(base, ".gdignore"), "");
    const sheetPath = join(outDir, "sheet.json");
    writeFileSync(sheetPath, JSON.stringify(sheet));
    io.log(`Drawing ${String(sheet.cells.length)} maps (a small window opens and closes by itself) ...`);
    if (!io.render(io.root, sheetPath, outDir)) {
      io.log("The maps could not be drawn; see the messages above.");
      return 1;
    }
    io.log(`Pages are in ${outDir}`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.log(`Error: ${error.message}`);
      io.log("Run with --help for the options.");
      return 2;
    }
    throw error;
  }
}

/** The pinned Godot build (`tools/godot/common.sh`), or `GODOT_BIN`. */
export function godotBinary(root: string, platform: NodeJS.Platform = process.platform): string {
  const override = process.env["GODOT_BIN"];
  if (override !== undefined && override !== "") {
    return override;
  }
  const version = readFileSync(join(root, ".godot-version"), "utf8").trim();
  const suffix = platform === "win32" ? "win64_console.exe" : "linux.x86_64";
  return join(root, ".godot-engine", version, `Godot_v${version}_${suffix}`);
}

/** The page files `render_sheet.gd` planned to save that are missing; all of them when it planned none. */
function missingPages(outDir: string): string[] {
  let planned: unknown;
  try {
    planned = JSON.parse(readFileSync(join(outDir, PAGE_LIST), "utf8"));
  } catch {
    return ["every page"];
  }
  if (!Array.isArray(planned) || planned.length === 0) {
    return ["every page"];
  }
  return (planned as string[]).map((name) => `${name}.png`).filter((file) => !existsSync(join(outDir, file)));
}

/**
 * Imports the project (the class cache must be current), then draws in a small window. False, with the reason
 * printed, when Godot fails, reports a script error (it may still exit with 0) or leaves a page unsaved.
 */
export function renderWithGodot(
  root: string,
  sheetPath: string,
  outDir: string,
  spawn: typeof spawnSync = spawnSync,
  log: (line: string) => void = console.log,
): boolean {
  const godot = godotBinary(root);
  if (!existsSync(godot)) {
    log(`Godot is not installed (${godot}). In Git Bash run: bash tools/godot/ensure.sh`);
    return false;
  }
  const importArgs = ["--headless", "--path", root, "--import"];
  // The first import can fail while it registers new class names, so a failure is tried once more.
  if (spawn(godot, importArgs, { stdio: "ignore", timeout: 300_000 }).status !== 0) {
    spawn(godot, importArgs, { stdio: "ignore", timeout: 300_000 });
  }
  rmSync(join(outDir, PAGE_LIST), { force: true });
  const args = ["--path", root, "--resolution", "320x180", "-s", "tools/map/render_sheet.gd", "--", sheetPath, outDir];
  const result = spawn(godot, args, { encoding: "utf8", timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  const output = [result.stdout, result.stderr].join("").trimEnd();
  if (output !== "") {
    // A script error can repeat every frame; the first lines say what went wrong.
    log(output.split("\n").slice(0, MAX_OUTPUT_LINES).join("\n"));
  }
  if (result.status !== 0) {
    log(`Godot stopped with ${result.status === null ? "no exit code (too slow or too much output)" : `exit code ${String(result.status)}`}.`);
    return false;
  }
  if (output.includes("SCRIPT ERROR")) {
    log("Godot reported a script error.");
    return false;
  }
  const missing = missingPages(outDir);
  if (missing.length > 0) {
    log(`Not saved: ${missing.join(", ")}`);
    return false;
  }
  return true;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  process.exitCode = run(process.argv.slice(2), {
    root,
    log: (line) => {
      console.log(line);
    },
    render: renderWithGodot,
    now: new Date(),
  });
}
