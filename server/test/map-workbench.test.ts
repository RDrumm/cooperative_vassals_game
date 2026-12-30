/** Covers the map workbench command (`scripts/map-workbench.ts`, #344): reading the command line (also as PowerShell splits comma lists), comparing variants with the real generator, refused settings not stopping the other maps, saving and re-using named sets, and the files a run writes. Nothing here depends on how a generated map looks. Drawing is replaced by a fake; `tests/unit/test_map_sheet.gd` covers the pages. */
import assert from "node:assert/strict";
import type { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  UsageError,
  godotBinary,
  localStamp,
  parseArgs,
  parseVariant,
  renderWithGodot,
  rulesetFor,
  run,
  terrainAmounts,
} from "../scripts/map-workbench.ts";
import type { Sheet } from "../scripts/map-workbench.ts";
import { generateMap } from "../src/world/map-pick.ts";
import { hexDistance, parseSpaceId } from "../src/world/mapgen.ts";
import type { MapTerrain } from "../src/world/mapgen.ts";
import { DEFAULT_RULESET, defaultRuleset, resolveRuleset } from "../src/world/ruleset.ts";

let root: string;
let lines: string[];
let drawn: { sheet: Sheet; outDir: string }[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "map-workbench-"));
  lines = [];
  drawn = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function command(argv: string[], succeeds = true): number {
  return run(argv, {
    root,
    log: (line) => lines.push(line),
    render: (_root, sheetPath, outDir) => {
      drawn.push({ sheet: JSON.parse(readFileSync(sheetPath, "utf8")) as Sheet, outDir });
      return succeeds;
    },
    now: new Date(2026, 0, 31, 14, 5, 9),
  });
}

function sheetOf(argv: string[]): Sheet {
  assert.equal(command(argv), 0, lines.join("\n"));
  const last = drawn.at(-1);
  assert.ok(last);
  return last.sheet;
}

describe("map workbench", () => {
  /**
   * Each map's label says how much open, rough and impassable ground it has, in all and for each ring, counted outside
   * the capital on the finished map (designer, 2026-12-19). A refused map has none.
   */
  it("shows the terrain totals of each map", () => {
    const map = generateMap(1, 4, DEFAULT_RULESET);
    // One hold two steps out: 12 hexes in the middle ring and 18 in the outer one.
    const spaces = map.spaces.filter((id) => hexDistance({ q: 0, r: 0 }, parseSpaceId(id)) <= 3);
    const at = (steps: number): string[] =>
      spaces.filter((id) => hexDistance({ q: 0, r: 0 }, parseSpaceId(id)) === steps);
    const terrain: Record<string, MapTerrain> = Object.fromEntries(spaces.map((id) => [id, "open"]));
    for (const [id, kind] of [
      [at(2)[0], "forest"],
      [at(2)[1], "hills"],
      [at(2)[2], "hills"],
      [at(3)[0], "mountains"],
      [at(3)[1], "river"],
      [at(3)[2], "lake"],
      [at(3)[3], "forest"],
    ] as const) {
      terrain[id as string] = kind;
    }
    const domain = { seat: 0, hold: at(2)[5] as string, towns: [], outerTowns: [], units: [] };
    const capital = [...at(0), ...at(1)];
    assert.deepEqual(terrainAmounts({ ...map, radius: 3, spaces, capital, terrain, domains: [domain] }), [
      "all: open 77%, rough 13%, impassable 10%",
      "middle ring: open 75%, rough 25%, impassable 0%",
      "outer ring: open 78%, rough 6%, impassable 17%",
      "forest 7%, hills 7%, mountains 3%, river 3%, lake 3%",
    ]);
    const sheet = sheetOf(["--players", "4", "--seeds", "1", "--variant", "default", "--variant", "map_hold_spacing_hexes=3"]);
    assert.deepEqual(sheet.cells.map((cell) => cell.amounts), [terrainAmounts(map), []]);
  });

  /** With no options it draws seeds 1 to 3 for 4 and 8 players, each with its own default settings, using the generator. */
  it("draws the default page set with the real generator", () => {
    const sheet = sheetOf([]);
    assert.equal(sheet.cells.length, 6);
    assert.equal(sheet.columns, 3);
    const last = sheet.cells.at(-1);
    assert.deepEqual([last?.players, last?.seed, last?.changes, last?.error], [8, 3, [], null]);
    assert.deepEqual(last?.map, JSON.parse(JSON.stringify(generateMap(3, 8, defaultRuleset(8)))));
  });

  /** Variants sit side by side over the same seeds, each labelled with only the settings that differ. */
  it("compares variants on the same seeds", () => {
    const sheet = sheetOf(["--players", "4", "--seeds", "7-8", "--variant", "default", "--variant", "map_town_distance_hexes=2,map_towns_per_domain=2"]);
    assert.equal(sheet.columns, 2);
    assert.deepEqual(sheet.cells.map((cell) => cell.seed), [7, 7, 8, 8]);
    assert.deepEqual(sheet.cells[1]?.changes, ["map_town_distance_hexes = 2 (default 3)"]);
    const expected = generateMap(7, 4, resolveRuleset({ map_town_distance_hexes: 2 }));
    assert.deepEqual(sheet.cells[1].map, JSON.parse(JSON.stringify(expected)));
  });

  /** PowerShell hands `4,8` or `a=1,b=2` over as separate arguments, which mean the same as the joined text. */
  it("reads comma lists split into separate arguments", () => {
    const options = parseArgs(["--players", "4", "8", "--seeds", "1", "3-4", "--variant", "map_towns_per_domain=1", "map_town_distance_hexes=2"]);
    assert.deepEqual(options.players, [4, 8]);
    assert.deepEqual(options.seeds, [1, 3, 4]);
    assert.deepEqual(options.variants, ["map_towns_per_domain=1,map_town_distance_hexes=2"]);
  });

  /** A set the generator or the ruleset refuses is reported in the terminal and on the page; the rest are drawn. */
  it("reports refused settings and draws the others", () => {
    const sheet = sheetOf([
      "--players", "4", "--seeds", "1",
      "--variant", "default",
      "--variant", "map_hold_spacing_hexes=3",
      "--variant", "map_river_width=9",
      "--variant", "bearers_per_seat=3",
      "--variant", "map_towns_per_domain=",
    ]);
    assert.notEqual(sheet.cells[0]?.map, null);
    assert.match(sheet.cells[1]?.error ?? "", /holds are too close/);
    assert.match(sheet.cells[2]?.error ?? "", /map_river_width must be/);
    assert.match(sheet.cells[3]?.error ?? "", /not a map setting: bearers_per_seat/);
    assert.match(sheet.cells[4]?.error ?? "", /map_towns_per_domain must be a whole number/);
    assert.equal(lines.filter((line) => line.startsWith("Not drawn:")).length, 4);
  });

  /** A saved set keeps every map setting, can be listed, drawn again and changed further, and is never overwritten. */
  it("saves a named set and draws it again", () => {
    command(["--players", "4", "--seeds", "1", "--variant", "map_town_distance_hexes=2", "--save", "far-towns"]);
    const file = JSON.parse(readFileSync(join(root, "docs", "map-settings", "far-towns.json"), "utf8")) as {
      settings: Record<string, number>;
    };
    assert.equal(file.settings["map_town_distance_hexes"], 2);
    const mapKeys = Object.keys(DEFAULT_RULESET).filter((key) => key.startsWith("map_"));
    assert.deepEqual(Object.keys(file.settings).sort(), mapKeys.sort());

    const sheet = sheetOf(["--players", "4", "--seeds", "1", "--variant", "far-towns", "--variant", "far-towns,map_towns_per_domain=1"]);
    assert.deepEqual(sheet.cells[0]?.changes, ["map_town_distance_hexes = 2 (default 3)"]);
    assert.equal(sheet.cells[1]?.changes.length, 2);
    assert.deepEqual(sheet.cells[0].map, drawn[0]?.sheet.cells[0]?.map);

    lines = [];
    assert.equal(command(["--list"]), 0);
    assert.match(lines.join("\n"), /far-towns \(4 players\): map_town_distance_hexes = 2/);
    assert.equal(command(["--players", "4", "--variant", "default", "--save", "far-towns"]), 2);
    assert.match(lines.join("\n"), /already saved/);
  });

  /** Guards the sets kept in the repository: each still loads and resolves, so a removed setting cannot stay behind in one. */
  it("resolves every committed set", () => {
    const dir = fileURLToPath(new URL("../../docs/map-settings", import.meta.url));
    const names = readdirSync(dir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length));
    assert.notEqual(names.length, 0);
    for (const name of names) {
      const variant = parseVariant(name, dir);
      assert.ok(variant.savedFor !== null, name);
      assert.doesNotThrow(() => rulesetFor(variant.overrides, variant.savedFor as 4 | 8), name);
    }
  });

  /** The defaults depend on the size of the game, so a set is saved for one size and compared with that size's defaults. */
  it("saves a set for one size of game", () => {
    assert.equal(command(["--variant", "map_town_distance_hexes=2", "--save", "both"]), 2);
    assert.match(lines.join("\n"), /--save needs one size of game/);
    assert.equal(existsSync(join(root, "docs", "map-settings")), false);

    assert.equal(command(["--players", "8", "--seeds", "1", "--variant", "default", "--save", "eight"]), 0);
    const sheet = sheetOf(["--players", "4", "8", "--seeds", "1", "--variant", "eight"]);
    assert.notDeepEqual(sheet.cells[0]?.changes, []);
    assert.deepEqual(sheet.cells[1]?.changes, []);
    lines = [];
    command(["--list"]);
    assert.match(lines.join("\n"), /eight \(8 players\): the default settings/);
  });

  /** A saved set is drawn at the size it was saved for, and drawing it at another size says so. */
  it("draws a saved set at its own size of game", () => {
    command(["--players", "8", "--seeds", "1", "--variant", "default", "--save", "eight"]);
    command(["--players", "4", "--seeds", "1", "--variant", "default", "--save", "four"]);
    lines = [];
    const sizes = (argv: string[]): number[] => sheetOf(["--seeds", "1", ...argv]).cells.map((cell) => cell.players);
    assert.deepEqual(sizes(["--variant", "eight"]), [8]);
    assert.deepEqual(sizes(["--variant", "default", "--variant", "four,map_towns_per_domain=1"]), [4, 4]);
    assert.equal(lines.filter((line) => line.startsWith("Note:")).length, 0);
    assert.deepEqual(sizes(["--players", "8", "--variant", "four"]), [8]);
    assert.match(lines.join("\n"), /Note: "four" was saved for 4 players and is also drawn for 8/);
    lines = [];
    assert.deepEqual(sizes(["--variant", "four", "--variant", "eight"]), [4, 4, 8, 8]);
    assert.equal(lines.filter((line) => line.startsWith("Note:")).length, 2);
  });

  /** A set that cannot be built, or two sets at once, is not saved. */
  it("does not save refused settings", () => {
    assert.equal(command(["--players", "4", "--variant", "map_towns_per_domain=99", "--save", "bad"]), 2);
    assert.equal(command(["--players", "4", "--variant", "default", "--variant", "default", "--save", "two"]), 2);
    assert.equal(existsSync(join(root, "docs", "map-settings")), false);
  });

  /** A command that fails elsewhere saves nothing, so the corrected command can still use the name. */
  it("does not save when the rest of the command is wrong", () => {
    assert.equal(command(["--players", "4", "--seeds", "1-150", "151-201", "--variant", "map_town_distance_hexes=2", "--save", "kept"]), 2);
    assert.match(lines.join("\n"), /at most 200/);
    assert.equal(existsSync(join(root, "docs", "map-settings")), false);
    assert.equal(command(["--players", "4", "--seeds", "1", "--variant", "map_town_distance_hexes=2", "--save", "kept"]), 0);
  });

  /** A set the ruleset accepts but the generator refuses, is not saved. */
  it("does not save a set the generator refuses", () => {
    assert.equal(command(["--players", "4", "--variant", "map_hold_spacing_hexes=3", "--save", "close"]), 2);
    assert.match(lines.join("\n"), /not saved: the holds are too close/);
    assert.equal(existsSync(join(root, "docs", "map-settings")), false);
    assert.equal(drawn.length, 0);
  });

  /** Mistakes in the command itself stop it with a message before anything is drawn. */
  it("refuses a wrong command", () => {
    const wrong = [
      ["--players", "3"],
      ["--players", "6"],
      ["--players", "4-8"],
      ["--players", "12"],
      ["--seeds", "5-1"],
      ["--seeds", "x"],
      ["--seeds", ","],
      ["--seeds"],
      ["--sedes", "1"],
      ["--list", "x"],
      ["--save", "Default!"],
      ["--map-size", "10"],
      ["--variant", "nothing-saved"],
      ["--variant", "map_towns_per_domain=1,default"],
      ["--seeds", "1-101"],
      ["--variant", "default", "--variant", "default", "--variant", "default", "--variant", "default", "--variant", "default", "--map-size", "4000"],
    ];
    for (const argv of wrong) {
      lines = [];
      assert.equal(command(argv), 2, argv.join(" "));
      assert.match(lines[0] ?? "", /^Error: /, argv.join(" "));
    }
    assert.equal(drawn.length, 0);
  });

  /** A saved file that is damaged is reported by name. */
  it("reports a damaged saved set", () => {
    command(["--players", "4", "--seeds", "1", "--save", "kept"]);
    const path = join(root, "docs", "map-settings", "kept.json");
    writeFileSync(path, "{");
    assert.throws(() => parseVariant("kept", join(root, "docs", "map-settings")), UsageError);
    writeFileSync(path, "{}");
    assert.throws(() => parseVariant("kept", join(root, "docs", "map-settings")), /has no settings/);
    writeFileSync(path, JSON.stringify({ settings: {} }));
    assert.throws(() => parseVariant("kept", join(root, "docs", "map-settings")), /does not say whether it is for 4 or 8 players/);
  });

  /** Each run writes into its own folder named after the local time, hidden from Godot's importer. */
  it("writes each run into its own folder", () => {
    assert.equal(command(["--players", "4", "--seeds", "1"]), 0);
    const base = join(root, "build", "map-workbench");
    assert.deepEqual(readdirSync(base).sort(), [".gdignore", "2026-01-31_14-05-09"]);
    assert.equal(drawn[0]?.outDir, join(base, "2026-01-31_14-05-09"));
    assert.equal(localStamp(new Date(2026, 11, 2, 3, 4, 5)), "2026-12-02_03-04-05");
  });

  /** A failed drawing gives a failing exit code, and help draws nothing. */
  it("returns the drawing's failure and prints help", () => {
    assert.equal(command(["--players", "4", "--seeds", "1"], false), 1);
    assert.equal(command(["--help"]), 0);
    assert.match(lines.at(-1) ?? "", /--variant/);
    assert.equal(drawn.length, 1);
  });

  /** Drawing fails when Godot exits badly, reports a script error (even with exit code 0) or leaves a page unsaved. */
  it("treats any drawing failure as a failure", () => {
    const saved = process.env["GODOT_BIN"];
    process.env["GODOT_BIN"] = process.execPath;
    const draw = (status: number | null, stderr: string, planned: string[] | null, files: string[]): boolean => {
      rmSync(join(root, "4-players.png"), { force: true });
      const spawn = ((_godot: string, args: string[]) => {
        if (args.includes("--import")) {
          return { status: 0 };
        }
        if (planned !== null) {
          writeFileSync(join(root, "pages.json"), JSON.stringify(planned));
        }
        files.forEach((file) => {
          writeFileSync(join(root, file), "png");
        });
        return { status, stdout: "", stderr };
      }) as unknown as typeof spawnSync;
      return renderWithGodot(root, join(root, "sheet.json"), root, spawn, (line) => lines.push(line));
    };
    try {
      assert.equal(draw(0, "", ["4-players"], ["4-players.png"]), true);
      assert.equal(draw(1, "", ["4-players"], ["4-players.png"]), false);
      assert.equal(draw(null, "", ["4-players"], ["4-players.png"]), false);
      assert.equal(draw(0, "SCRIPT ERROR: oh no", ["4-players"], ["4-players.png"]), false);
      assert.equal(draw(0, "", ["4-players"], []), false);
      assert.match(lines.at(-1) ?? "", /Not saved: 4-players\.png/);
      assert.equal(draw(0, "", [], []), false);
      // A list left by an earlier run does not count.
      assert.equal(draw(0, "", null, ["4-players.png"]), false);
    } finally {
      if (saved === undefined) {
        delete process.env["GODOT_BIN"];
      } else {
        process.env["GODOT_BIN"] = saved;
      }
    }
  });

  /** The pinned Godot build is found for Windows and Linux, unless `GODOT_BIN` names another. */
  it("finds the pinned Godot", () => {
    const saved = process.env["GODOT_BIN"];
    delete process.env["GODOT_BIN"];
    try {
      writeFileSync(join(root, ".godot-version"), "1.2.3\n");
      assert.match(godotBinary(root, "win32"), /Godot_v1\.2\.3_win64_console\.exe$/);
      assert.match(godotBinary(root, "linux"), /Godot_v1\.2\.3_linux\.x86_64$/);
      process.env["GODOT_BIN"] = "elsewhere";
      assert.equal(godotBinary(root), "elsewhere");
    } finally {
      if (saved === undefined) {
        delete process.env["GODOT_BIN"];
      } else {
        process.env["GODOT_BIN"] = saved;
      }
    }
  });
});
