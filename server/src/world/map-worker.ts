/** The thread that makes one game's map (`map-thread.ts` starts it), so that the server goes on answering meanwhile. */
import { parentPort, workerData } from "node:worker_threads";
import { generateMap } from "./map-pick.ts";
import type { MapRequest, MapReply } from "./map-thread.ts";

const { seed, players, config } = workerData as MapRequest;
let reply: MapReply;
try {
  reply = { map: generateMap(seed, players, config) };
} catch (error) {
  // Anything else is a bug and ends the thread with it.
  if (!(error instanceof RangeError)) {
    throw error;
  }
  reply = { refused: error.message };
}
parentPort?.postMessage(reply);
