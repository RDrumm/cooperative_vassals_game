/**
 * The seeded PRNG of the map generator. Algorithm: mulberry32 (a public-domain 32-bit generator by Tommy Ettinger).
 * The whole state is one unsigned 32-bit integer, which starts equal to the seed. Anyone who knows the seed or
 * enough of its output can predict the rest, so the rules of a running game draw from `RulesRng` instead
 * (`rules-rng.ts`). Never `Math.random()`: same seed, same map.
 *
 * Step: state = (state + 0x6D2B79F5) mod 2^32; then scramble the new state with two multiply-xorshift rounds;
 * the output is the scrambled value divided by 2^32, a float in [0, 1).
 */

export const MODULUS = 4_294_967_296;

export interface RandomSource {
  /** A float in [0, 1). */
  nextFloat(): number;
  /** An integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number;
}

/** An integer in [0, maxExclusive) from one draw. The modulo bias is below 2^-20 for any bound under 4096, which is fine for game rolls. */
export function intBelow(source: Pick<RandomSource, "nextFloat">, maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > MODULUS) {
    throw new RangeError("maxExclusive must be an integer from 1 to 2^32");
  }
  return Math.floor(source.nextFloat() * maxExclusive);
}

export function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < MODULUS;
}

export class Rng implements RandomSource {
  private current: number;

  constructor(state: number) {
    if (!isUint32(state)) {
      throw new RangeError("RNG state must be an unsigned 32-bit integer");
    }
    this.current = state;
  }

  /** A Rng restored from this continues the same sequence. */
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

  /** An integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number {
    return intBelow(this, maxExclusive);
  }
}
