/**
 * A fixed-window counter and a per-key lock, in memory. ADR-021.
 *
 * In-memory means per serverless instance: two instances each allow their own window. That is the point
 * of documenting it rather than a flaw to hide — this only spares the RPC from a button pressed in a loop.
 * The limits that hold across instances are on-chain (a pact releases once) and the facilitator's own rate
 * limits and daily fee ceiling.
 */
export interface Window {
  limit: number;
  ms: number;
}

export type Admission = { ok: true } | { ok: false; retryAfterSeconds: number };

export class Throttle {
  private hits = new Map<string, number[]>();
  private locks = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Counts one attempt for `key` and says whether it fits in the window. */
  admit(key: string, window: Window): Admission {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => t - at < window.ms);
    if (recent.length >= window.limit) {
      this.hits.set(key, recent);
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + window.ms - t) / 1000)) };
    }
    recent.push(t);
    this.hits.set(key, recent);
    this.sweep(t, window.ms);
    return { ok: true };
  }

  /** Whether `key` is locked, and for how long. */
  locked(key: string): Admission {
    const until = this.locks.get(key);
    const t = this.now();
    if (until === undefined || until <= t) {
      this.locks.delete(key);
      return { ok: true };
    }
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((until - t) / 1000)) };
  }

  lock(key: string, ms: number): void {
    this.locks.set(key, this.now() + ms);
  }

  unlock(key: string): void {
    this.locks.delete(key);
  }

  /** Drops keys whose every hit is older than the window, so the map does not grow without bound. */
  private sweep(t: number, ms: number): void {
    if (this.hits.size < 1000) return;
    for (const [key, stamps] of this.hits) {
      if (stamps.every((at) => t - at >= ms)) this.hits.delete(key);
    }
  }
}
