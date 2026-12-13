/**
 * An in-memory fixed-window counter of failures. `@fastify/rate-limit` counts every request, and only failed claims may
 * count (designer, 2026-12-13), so a request takes a slot first and gives it back unless it failed. Like that plugin's
 * default store it is per process and starts empty after a restart.
 */
interface Window {
  count: number;
  resetAt: number;
}

export class FailureLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** How many windows are held; past 10 000 the expired ones are dropped. */
  get size(): number {
    return this.windows.size;
  }

  /**
   * Takes one slot of every key, or none and returns null when any key is used up. Calling the returned function gives
   * the slots back.
   */
  take(keys: readonly string[], now: number): (() => void) | null {
    if (this.windows.size > 10_000) {
      for (const [name, window] of this.windows) {
        if (window.resetAt <= now) {
          this.windows.delete(name);
        }
      }
    }
    const current = keys.map((key) => {
      const window = this.windows.get(key);
      return window === undefined || window.resetAt <= now ? { count: 0, resetAt: now + this.windowMs } : window;
    });
    if (current.some((window) => window.count >= this.max)) {
      return null;
    }
    keys.forEach((key, index) => {
      const window = current[index] as Window;
      window.count += 1;
      this.windows.set(key, window);
    });
    return (): void => {
      keys.forEach((key, index) => {
        const window = current[index] as Window;
        window.count -= 1;
        // A window with no failure left must not start the hour for a later one.
        if (window.count === 0 && this.windows.get(key) === window) {
          this.windows.delete(key);
        }
      });
    };
  }
}
