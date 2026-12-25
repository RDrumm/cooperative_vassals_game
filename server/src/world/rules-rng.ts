/**
 * The generator the rules draw from (#340). Draw number n is the first 32 bits of HMAC-SHA256(key, n), with n as 8
 * big-endian bytes, divided by 2^32. The key is 256 random bits of the game's own, unrelated to the map seed, so
 * nothing a player sees lets them work out other draws. The map generator does not use this: it keeps `Rng`.
 *
 * The key is in `game_rng_keys` and the number of draws made in `games.rng_counter`. Neither ever leaves the server:
 * the key is not on `GameRow`, and it is held here so that printing or serializing the generator does not show it.
 */
import { createHmac, createSecretKey, randomBytes } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { MODULUS, intBelow } from "./rng.ts";
import type { RandomSource } from "./rng.ts";

export const RULES_KEY_BYTES = 32;

/** A new game's key, from the system's random source. */
export function createRulesKey(): Buffer {
  return randomBytes(RULES_KEY_BYTES);
}

export class RulesRng implements RandomSource {
  readonly #key: KeyObject;
  #counter: number;

  /** `counter` is the number of draws already made with this key. */
  constructor(key: Buffer, counter: number) {
    if (key.length !== RULES_KEY_BYTES) {
      throw new RangeError(`The rules RNG key must be ${String(RULES_KEY_BYTES)} bytes`);
    }
    if (!Number.isSafeInteger(counter) || counter < 0) {
      throw new RangeError("The rules RNG counter must be a non-negative safe integer");
    }
    this.#key = createSecretKey(key);
    this.#counter = counter;
  }

  /** The number to persist. A generator restored from it and the same key continues the same sequence. */
  get counter(): number {
    return this.#counter;
  }

  /** A float in [0, 1). */
  nextFloat(): number {
    if (this.#counter >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError("The rules RNG has no draws left");
    }
    const block = Buffer.alloc(8);
    block.writeBigUInt64BE(BigInt(this.#counter));
    this.#counter += 1;
    return createHmac("sha256", this.#key).update(block).digest().readUInt32BE(0) / MODULUS;
  }

  /** An integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number {
    return intBelow(this, maxExclusive);
  }
}
