/**
 * The seeded PRNG. Algorithm: mulberry32 (a public-domain 32-bit generator by Tommy Ettinger).
 * The whole state is one unsigned 32-bit integer, which starts equal to the seed and is persisted on the game
 * (`games.rng_state`) after every settle that drew numbers. Rules must draw only from this, never `Math.random()`.
 *
 * Step: state = (state + 0x6D2B79F5) mod 2^32; then scramble the new state with two multiply-xorshift rounds;
 * the output is the scrambled value divided by 2^32, a float in [0, 1).
 */

const MODULUS = 4_294_967_296;

export function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < MODULUS;
}

export class Rng {
  private current: number;

  constructor(state: number) {
    if (!isUint32(state)) {
      throw new RangeError("RNG state must be an unsigned 32-bit integer");
    }
    this.current = state;
  }

  /** The state to persist. Restoring a Rng from it continues the same sequence. */
  get state(): number {
    return this.current;
  }

  /** A float in [0, 1). */
  nextFloat(): number {
    this.current = (this.current + 0x6d2b79f5) >>> 0;
    let t = this.current;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / MODULUS;
  }

  /** An integer in [0, maxExclusive). The modulo bias is below 2^-20 for any bound under 4096, which is fine for game rolls. */
  nextInt(maxExclusive: number): number {
    if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > MODULUS) {
      throw new RangeError("maxExclusive must be an integer from 1 to 2^32");
    }
    return Math.floor(this.nextFloat() * maxExclusive);
  }
}
