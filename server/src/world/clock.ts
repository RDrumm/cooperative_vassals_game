/**
 * The GameClock (architecture A3): converts wall time to game time with a pause flag and a speed multiplier.
 * Rules never read the wall clock; they receive game time. Game time is integer milliseconds since the game began.
 */

/** A source of wall time in milliseconds since the Unix epoch. */
export interface WallClock {
  nowMs: () => number;
}

export const systemWallClock: WallClock = { nowMs: () => Date.now() };

/** A wall clock that only moves when told to, for tests. */
export class FakeWallClock implements WallClock {
  private current: number;

  constructor(startMs = Date.UTC(2026, 0, 1)) {
    this.current = startMs;
  }

  nowMs(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

/** What is stored on the game row. */
export interface ClockState {
  baseGameMs: number;
  baseWallMs: number;
  speed: number;
  paused: boolean;
}

/** The fastest clock (QA only). Faster than this, an 8-seat game's raider batches fall due quicker than they settle. */
export const MAX_SPEED = 100_000;

export class GameClock {
  private state: ClockState;
  private readonly wall: WallClock;

  constructor(state: ClockState, wall: WallClock) {
    this.state = { ...state };
    this.wall = wall;
  }

  /** The state to persist. */
  snapshot(): ClockState {
    return { ...this.state };
  }

  /** Current game time in whole milliseconds. */
  now(): number {
    if (this.state.paused) {
      return this.state.baseGameMs;
    }
    const elapsedWall = Math.max(0, this.wall.nowMs() - this.state.baseWallMs);
    return this.state.baseGameMs + Math.floor(elapsedWall * this.state.speed);
  }

  /** Stores the current game time explicitly, so a speed change or resume never rewrites the past. */
  private rebase(): void {
    this.state = { ...this.state, baseGameMs: this.now(), baseWallMs: this.wall.nowMs() };
  }

  pause(): void {
    this.rebase();
    this.state.paused = true;
  }

  resume(): void {
    this.rebase();
    this.state.paused = false;
  }

  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0 || speed > MAX_SPEED) {
      throw new RangeError(`speed must be greater than 0 and at most ${String(MAX_SPEED)}`);
    }
    this.rebase();
    this.state.speed = speed;
  }

  /**
   * Jumps game time forward by `durationMs` (works while paused). This only moves the clock; the caller settles the
   * events that became due (see `runQaAction` in settle.ts, which does both under the game lock).
   */
  advanceBy(durationMs: number): void {
    if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
      throw new RangeError("duration must be a non-negative whole number of milliseconds");
    }
    this.rebase();
    this.state.baseGameMs += durationMs;
  }

  /** The wall time at which game time reaches `gameMs`, or null while paused. Used by the timer to know when to wake. */
  wallTimeAt(gameMs: number): number | null {
    if (this.state.paused) {
      return null;
    }
    const remaining = gameMs - this.state.baseGameMs;
    return this.state.baseWallMs + Math.ceil(Math.max(0, remaining) / this.state.speed);
  }
}
