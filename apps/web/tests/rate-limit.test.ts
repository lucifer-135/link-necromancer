import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../lib/rate-limit";

describe("createRateLimiter", () => {
  it("accepts N requests in a window, then rejects with a positive Retry-After", () => {
    let now = 0;
    const limiter = createRateLimiter(3, 600_000, { now: () => now });
    expect(limiter.check("ip").ok).toBe(true);
    now = 1_000;
    expect(limiter.check("ip").ok).toBe(true);
    now = 2_000;
    expect(limiter.check("ip").ok).toBe(true);
    now = 3_000;
    const rejected = limiter.check("ip");
    expect(rejected).toEqual({ ok: false, retryAfterS: 597 });
    now = 600_000;
    expect(limiter.check("ip").ok).toBe(true);
  });

  it("keeps keys separate", () => {
    const limiter = createRateLimiter(1, 1_000, { now: () => 5 });
    expect(limiter.check("a").ok).toBe(true);
    expect(limiter.check("b").ok).toBe(true);
    expect(limiter.check("a").ok).toBe(false);
  });

  it("caps tracked keys at 10,000 and evicts the oldest", () => {
    let now = 0;
    const limiter = createRateLimiter(1, 600_000, { now: () => now });
    for (let i = 0; i < 10_000; i++) {
      now = i;
      expect(limiter.check(`k${i}`).ok).toBe(true);
    }
    expect(limiter.size()).toBe(10_000);
    now = 10_000;
    expect(limiter.check("k-new").ok).toBe(true);
    expect(limiter.size()).toBe(10_000);
    // k0 was evicted, so its log is gone and it is accepted again.
    expect(limiter.check("k0").ok).toBe(true);
    // k2 is still tracked and still limited.
    expect(limiter.check("k2").ok).toBe(false);
  });

  it("honours a smaller key cap", () => {
    const limiter = createRateLimiter(1, 1_000, { now: () => 0, maxKeys: 2 });
    limiter.check("a");
    limiter.check("b");
    limiter.check("c");
    expect(limiter.size()).toBe(2);
    expect(limiter.check("a").ok).toBe(true);
  });

  it("property 16: never more than N accepted in any window; rejections carry positive retryAfterS", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 5_000 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 3_000 }), fc.constantFrom("a", "b", "c")), {
          maxLength: 200,
        }),
        (limit, windowMs, steps) => {
          let now = 0;
          const limiter = createRateLimiter(limit, windowMs, { now: () => now });
          const accepted = new Map<string, number[]>();
          for (const [gap, key] of steps) {
            now += gap;
            const r = limiter.check(key);
            if (r.ok) {
              const log = accepted.get(key) ?? [];
              log.push(now);
              accepted.set(key, log);
            } else {
              expect(r.retryAfterS).toBeGreaterThan(0);
            }
          }
          for (const log of accepted.values()) {
            for (let i = 0; i < log.length; i++) {
              const inWindow = log.filter((t) => t >= log[i] && t < log[i] + windowMs).length;
              expect(inWindow).toBeLessThanOrEqual(limit);
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
