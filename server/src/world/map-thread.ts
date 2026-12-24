/**
 * Makes a game's map on a thread of its own (#394): the many candidates take from a fraction of a second to several
 * seconds, during which the server would otherwise answer no one.
 */
import { Worker } from "node:worker_threads";
import type { GameMap } from "./mapgen.ts";
import type { Ruleset } from "./ruleset.ts";

export interface MapRequest {
  seed: number;
  players: number;
  config: Ruleset;
}

export type MapReply = { map: GameMap } | { refused: string };

/** `generateMap` (`map-pick.ts`) off the calling thread: the same map, and the same RangeError when it refuses. */
export function generateMapOffThread(seed: number, players: number, config: Ruleset): Promise<GameMap> {
  const request: MapRequest = { seed, players, config };
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./map-worker.ts", import.meta.url), { workerData: request });
    worker.once("message", (reply: MapReply) => {
      if ("map" in reply) {
        resolve(reply.map);
      } else {
        reject(new RangeError(reply.refused));
      }
    });
    worker.once("error", reject);
    // Settles nothing after a reply or an error; only a thread that ended without either is reported.
    worker.once("exit", (code) => {
      reject(new Error(`the map thread ended without a map (exit code ${String(code)})`));
    });
  });
}
