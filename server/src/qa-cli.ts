/**
 * The QA command-line tool: `npm run qa -- <command> ...`. It reads `QA_URL` and `QA_TOKEN` from the environment,
 * calls the QA API and prints the JSON response. The token is sent only in the `X-QA-Token` header and never printed.
 */
import { pathToFileURL } from "node:url";

export const HELP = `Usage: npm run qa -- <command> [arguments]

Environment: QA_URL (server base URL, for example http://localhost:3000) and QA_TOKEN.

Commands:
  list                                  List sandbox games.
  create <account1> [<account2> ...] [--seats <n>] [--seed <n>] [--no-raiders]
                                        Create a sandbox game on a generated map with n seats (4 or 8, default 4);
                                        account i fills seat i, the rest stay unfilled. --seed fixes the map only,
                                        not what the rules draw at random. --no-raiders makes a game where no
                                        raider appears by itself.
  pause <game>                          Pause the game clock.
  resume <game>                         Resume the game clock.
  speed <game> <multiplier>             Set the clock speed (greater than 0, at most 100000).
  refresh <game> <seconds|default>      Set how often clients refresh the view, 0.5 to 60 seconds; default clears it.
  advance <game> <duration>             Advance game time and settle everything that became due.
                                        Duration is milliseconds, or a number with s, m, h or d (90s, 10m, 2h, 1d).
  view <game> <seat>                    Show a seat's view of the game (view-as).
  deliver <game> <seat> <slot>          Deliver the message that bearer is carrying, now.
  spawn <game> <seat> <kind> <space>    Create a soldier or scout for a seat.
  spawn <game> enemy <space>            Create a raider (it belongs to no seat).
  remove <game> <unit>                  Remove a unit or a raider.
  raid <game> <raider>                  Make a raider raid now, by the normal rules; its own raid times stay.
                                        Nothing happens while it fights, with nothing in reach to raid, or when it cannot
                                        reach a protecting Soldier. The answer's "raid" says what it did.
  order <game> <unit> <space>           Order a unit to a space at once, with no bearer; its own space stops it.
  camp <game> <space> [<trolls> <warriors>]
                                        Make a raider camp, empty unless units are given. Players are shown no camp.
                                        Refused near a hold, an owned town, a camp or ruins, and on a raider.
  camps <game>                          List the camps and ruins.
  ruin <game> <camp>                    Turn a camp into ruins.
  intel <game> <seat> <space> <percent>
                                        Set a seat's intel on a space, 0 to 100; it then rises or drains as normal.
  supply <game> <seat> <good> <amount>  Set what the seat's supply holds of a good, 0 to its cap. Goods: grain, fish,
                                        logs, stone, ore, gold, food, wood, cut_stone, metal.
  wagon <game> <seat> <from> <to> <good>=<amount> ...
                                        Send a Wagon from one of the seat's places (its hold or a starting town) to
                                        another; the cargo comes from no store. Goods as for supply, each once.
  town <game> <seat> <space> <good>=<amount> ...
                                        Put goods into one of the seat's towns as a Wagon would deliver them: raw
                                        goods fill their refining line first, the rest goes into the town pool.
  kick <game> <seat>                    Kick the seat's account now; the seat freezes with the reason qa.
  opened <game> <seat> <duration>       Make the seat last opened the game that long ago in game time (as for advance);
                                        past the grace period it is kicked at once.
  frozen <game>                         List the frozen seats and why.
  reveal <game>                         Show everything in the game, with no fog (message bodies excluded).
  --help                                Show this text.

Output is JSON. A failed call prints the error as JSON on stderr and exits with status 1.
`;

export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** Always "error": a redirect must never carry the token to another address. */
  redirect: "error";
}

export type FetchLike = (url: string, init: FetchInit) => Promise<{
  status: number;
  text: () => Promise<string>;
}>;

export interface CliIo {
  env: Readonly<Record<string, string | undefined>>;
  fetch: FetchLike;
  out: (text: string) => void;
  err: (text: string) => void;
}

class UsageError extends Error {}

class RedirectError extends Error {}

const REDIRECT_MESSAGE = "The server answered with a redirect. The tool does not follow redirects, so the token is never sent anywhere else. Check QA_URL.";

const UNITS: Readonly<Record<string, number>> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses "90000", "90s", "10m", "2h" or "1d" into milliseconds. */
export function parseDuration(raw: string): number {
  const match = /^(\d+)([smhd]?)$/.exec(raw);
  if (match === null) {
    throw new UsageError(`Not a duration: ${raw}. Use milliseconds or a number with s, m, h or d.`);
  }
  return Number(match[1]) * (match[2] === "" ? 1 : (UNITS[match[2] ?? ""] ?? 1));
}

function whole(raw: string | undefined, name: string): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new UsageError(`${name} must be a whole number.`);
  }
  return Number(raw);
}

function need(args: readonly string[], count: number, usage: string): void {
  if (args.length !== count) {
    throw new UsageError(`Usage: ${usage}`);
  }
}

interface Call {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
}

/** The path of the unit named by a command's second argument, in the game named by its first. */
function unitPath(args: readonly string[]): string {
  return `/qa/games/${encodeURIComponent(args[0] ?? "")}/units/${encodeURIComponent(args[1] ?? "")}`;
}

/** The path of the seat named by a command's second argument, in the game named by its first. */
function seatPath(args: readonly string[]): string {
  return `/qa/games/${encodeURIComponent(args[0] ?? "")}/seats/${String(whole(args[1], "seat"))}`;
}

/** `good=amount` arguments, as `wagon` and `town` take them. */
function goodsArgs(args: readonly string[], usage: string): { good: string; amount: number }[] {
  return args.map((arg) => {
    const [good, amount, ...more] = arg.split("=");
    if (good === undefined || amount === undefined || more.length > 0) {
      throw new UsageError(`Usage: ${usage}`);
    }
    return { good, amount: whole(amount, "amount") };
  });
}

function callFor(command: string, args: readonly string[]): Call {
  switch (command) {
    case "list":
      need(args, 0, "list");
      return { method: "GET", path: "/qa/games" };
    case "create": {
      const usage = "Usage: create <account1> [<account2> ...] [--seats <n>] [--seed <n>] [--no-raiders]";
      const accounts: string[] = [];
      const body: Record<string, unknown> = { accountIds: accounts };
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? "";
        if (arg === "--seed" || arg === "--seats") {
          const name = arg.slice(2);
          if (name in body) {
            throw new UsageError(usage);
          }
          body[name] = whole(args[i + 1], name);
          i++;
        } else if (arg === "--no-raiders" && !("raiders" in body)) {
          body["raiders"] = false;
        } else if (arg.startsWith("--")) {
          throw new UsageError(usage);
        } else {
          accounts.push(arg);
        }
      }
      if (accounts.length < 1 || accounts.length > 12) {
        throw new UsageError(usage);
      }
      return { method: "POST", path: "/qa/games", body };
    }
    case "pause":
    case "resume": {
      need(args, 1, `${command} <game>`);
      return { method: "POST", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/${command}`, body: {} };
    }
    case "speed": {
      need(args, 2, "speed <game> <multiplier>");
      const speed = Number(args[1]);
      if (!Number.isFinite(speed)) {
        throw new UsageError("multiplier must be a number.");
      }
      return { method: "POST", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/speed`, body: { speed } };
    }
    case "refresh": {
      need(args, 2, "refresh <game> <seconds|default>");
      const raw = args[1] ?? "";
      let seconds: number | null = null;
      if (raw !== "default") {
        seconds = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : Number.NaN;
        if (!Number.isFinite(seconds)) {
          throw new UsageError("seconds must be a number from 0.5 to 60, or default.");
        }
      }
      return { method: "POST", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/refresh`, body: { seconds } };
    }
    case "advance": {
      need(args, 2, "advance <game> <duration>");
      return {
        method: "POST",
        path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/advance`,
        body: { durationMs: parseDuration(args[1] ?? "") },
      };
    }
    case "view": {
      need(args, 2, "view <game> <seat>");
      return { method: "GET", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/view/${String(whole(args[1], "seat"))}` };
    }
    case "deliver": {
      need(args, 3, "deliver <game> <seat> <slot>");
      return {
        method: "POST",
        path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/deliver`,
        body: { seat: whole(args[1], "seat"), slot: whole(args[2], "slot") },
      };
    }
    case "spawn": {
      // The enemy form makes a raider.
      const usage = "spawn <game> <seat> <soldier|scout> <space>, or spawn <game> enemy <space>";
      const enemy = args[1] === "enemy";
      need(args, enemy ? 3 : 4, usage);
      const body = enemy
        ? { kind: "enemy", space: args[2] }
        : { seat: whole(args[1], "seat"), kind: args[2], space: args[3] };
      return { method: "POST", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/units`, body };
    }
    case "remove": {
      need(args, 2, "remove <game> <unit>");
      return { method: "POST", path: `${unitPath(args)}/remove`, body: {} };
    }
    case "raid": {
      need(args, 2, "raid <game> <raider>");
      return { method: "POST", path: `${unitPath(args)}/raid`, body: {} };
    }
    case "order": {
      need(args, 3, "order <game> <unit> <space>");
      return { method: "POST", path: `${unitPath(args)}/order`, body: { destination: args[2] } };
    }
    case "camp": {
      const usage = "camp <game> <space> [<trolls> <warriors>]";
      need(args, args.length === 4 ? 4 : 2, usage);
      const units = args.length === 4 ? { trolls: whole(args[2], "trolls"), warriors: whole(args[3], "warriors") } : {};
      return { method: "POST", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/camps`, body: { space: args[1], ...units } };
    }
    case "camps": {
      need(args, 1, "camps <game>");
      return { method: "GET", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/camps` };
    }
    case "ruin": {
      need(args, 2, "ruin <game> <camp>");
      const path = `/qa/games/${encodeURIComponent(args[0] ?? "")}/camps/${encodeURIComponent(args[1] ?? "")}/ruin`;
      return { method: "POST", path, body: {} };
    }
    case "intel": {
      need(args, 4, "intel <game> <seat> <space> <percent>");
      return {
        method: "POST",
        path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/intel`,
        body: { seat: whole(args[1], "seat"), space: args[2], percent: whole(args[3], "percent") },
      };
    }
    case "supply": {
      need(args, 4, "supply <game> <seat> <good> <amount>");
      const body = { good: args[2], amount: whole(args[3], "amount") };
      return { method: "POST", path: `${seatPath(args)}/supply`, body };
    }
    case "wagon": {
      const usage = "wagon <game> <seat> <from> <to> <good>=<amount> [<good>=<amount> ...]";
      if (args.length < 5) {
        throw new UsageError(`Usage: ${usage}`);
      }
      const cargo = goodsArgs(args.slice(4), usage);
      return { method: "POST", path: `${seatPath(args)}/wagon`, body: { from: args[2], to: args[3], cargo } };
    }
    case "town": {
      const usage = "town <game> <seat> <space> <good>=<amount> [<good>=<amount> ...]";
      if (args.length < 4) {
        throw new UsageError(`Usage: ${usage}`);
      }
      const goods = goodsArgs(args.slice(3), usage);
      return { method: "POST", path: `${seatPath(args)}/town`, body: { space: args[2], goods } };
    }
    case "kick": {
      need(args, 2, "kick <game> <seat>");
      return { method: "POST", path: `${seatPath(args)}/kick`, body: {} };
    }
    case "opened": {
      need(args, 3, "opened <game> <seat> <duration>");
      return { method: "POST", path: `${seatPath(args)}/last-opened`, body: { idleMs: parseDuration(args[2] ?? "") } };
    }
    case "frozen": {
      need(args, 1, "frozen <game>");
      return { method: "GET", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/frozen-seats` };
    }
    case "reveal": {
      need(args, 1, "reveal <game>");
      return { method: "GET", path: `/qa/games/${encodeURIComponent(args[0] ?? "")}/reveal` };
    }
    default:
      throw new UsageError(`Unknown command: ${command}. Run with --help to list the commands.`);
  }
}

/** Runs the tool and returns the process exit status. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    io.out(HELP);
    return command === undefined ? 1 : 0;
  }
  try {
    const call = callFor(command, args);
    const base = io.env["QA_URL"];
    const token = io.env["QA_TOKEN"];
    if (base === undefined || base === "" || token === undefined || token === "") {
      throw new UsageError("QA_URL and QA_TOKEN must be set.");
    }
    const headers: Record<string, string> = { "x-qa-token": token };
    const init: FetchInit = { method: call.method, headers, redirect: "error" };
    if (call.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(call.body);
    }
    const response = await io.fetch(`${base.replace(/\/+$/, "")}${call.path}`, init);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: { code: "bad_response", message: `The server answered ${String(response.status)} without JSON.` } };
    }
    if (response.status >= 300 && response.status < 400) {
      throw new RedirectError();
    }
    if (response.status >= 200 && response.status < 300) {
      io.out(`${JSON.stringify(parsed, null, 2)}\n`);
      return 0;
    }
    io.err(`${JSON.stringify(parsed, null, 2)}\n`);
    return 1;
  } catch (error) {
    if (error instanceof RedirectError || (error instanceof Error && /redirect/i.test(`${error.message} ${String(error.cause)}`))) {
      io.err(`${JSON.stringify({ error: { code: "redirect_refused", message: REDIRECT_MESSAGE } })}
`);
      return 1;
    }
    const message = error instanceof UsageError ? error.message : `Request failed: ${error instanceof Error ? error.message : "unknown error"}`;
    io.err(`${JSON.stringify({ error: { code: error instanceof UsageError ? "usage" : "request_failed", message } })}\n`);
    return error instanceof UsageError ? 2 : 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}
