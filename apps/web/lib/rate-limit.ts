/**
 * Sliding-window-log rate limiter, one log per key in a Map capped at
 * 10,000 keys (least recently used evicted first). Per server instance.
 */

export type RateDecision = { ok: true } | { ok: false; retryAfterS: number };

export interface RateLimiter {
  /** Records the request when accepted. */
  check(key: string): RateDecision;
  /** Number of keys currently tracked. */
  size(): number;
}

export interface RateLimiterOptions {
  maxKeys?: number;
  now?: () => number;
}

export const DEFAULT_MAX_KEYS = 10_000;

export function createRateLimiter(
  limit: number,
  windowMs: number,
  options: RateLimiterOptions = {},
): RateLimiter {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const now = options.now ?? Date.now;
  const logs = new Map<string, number[]>();

  return {
    check(key: string): RateDecision {
      const t = now();
      const log = logs.get(key) ?? [];
      // A request at time s counts while t < s + windowMs.
      let drop = 0;
      while (drop < log.length && log[drop] <= t - windowMs) drop++;
      if (drop > 0) log.splice(0, drop);

      // Re-insert so Map order tracks recent use.
      logs.delete(key);
      if (log.length >= limit) {
        logs.set(key, log);
        const retryMs = (log.length > 0 ? log[0] + windowMs : t + windowMs) - t;
        return { ok: false, retryAfterS: Math.max(1, Math.ceil(retryMs / 1000)) };
      }
      while (logs.size >= maxKeys) {
        const oldest = logs.keys().next();
        if (oldest.done) break;
        logs.delete(oldest.value);
      }
      log.push(t);
      logs.set(key, log);
      return { ok: true };
    },
    size: () => logs.size,
  };
}
