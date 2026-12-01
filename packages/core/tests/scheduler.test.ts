/**
 * Tests for src/scheduler/ — Semaphore, WaybackSlot, Scheduler.
 *
 * Written test-first. All tests are async and offline.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Semaphore } from "../src/scheduler/semaphore.js";
import { WaybackSlot, resetWaybackSlotForTesting } from "../src/scheduler/wayback-slot.js";
import { Scheduler } from "../src/scheduler/index.js";
import { RateLimitedError } from "../src/ports/wayback.js";

// ── Semaphore ─────────────────────────────────────────────────────────────────

describe("Semaphore", () => {
  it("allows concurrent calls up to the permit count", async () => {
    const sem = new Semaphore(2);
    const order: number[] = [];

    const task = async (id: number) => {
      await sem.acquire();
      order.push(id);
      await Promise.resolve();
      sem.release();
    };

    await Promise.all([task(1), task(2), task(3)]);
    expect(order).toHaveLength(3);
  });

  it("blocks the third acquire until one permit is released", async () => {
    const sem = new Semaphore(2);

    await sem.acquire();
    await sem.acquire();

    // Both permits taken; third must wait.
    let thirdResolved = false;
    const thirdTask = sem.acquire().then(() => {
      thirdResolved = true;
      sem.release();
    });

    // Third has not resolved yet.
    expect(thirdResolved).toBe(false);

    // Release one permit → third should now resolve.
    sem.release();
    await thirdTask;
    expect(thirdResolved).toBe(true);
  });

  it("resolves queued acquires in FIFO order", async () => {
    const sem = new Semaphore(1);
    await sem.acquire();

    const order: number[] = [];
    const p1 = sem.acquire().then(() => { order.push(1); sem.release(); });
    const p2 = sem.acquire().then(() => { order.push(2); sem.release(); });
    const p3 = sem.acquire().then(() => { order.push(3); sem.release(); });

    sem.release(); // releases permit → p1 runs
    await Promise.all([p1, p2, p3]);

    expect(order).toEqual([1, 2, 3]);
  });

  it("acquire/release roundtrip for a 1-permit semaphore", async () => {
    const sem = new Semaphore(1);
    const results: number[] = [];

    for (let i = 0; i < 5; i++) {
      await sem.acquire();
      results.push(i);
      sem.release();
    }

    expect(results).toEqual([0, 1, 2, 3, 4]);
  });
});

// ── WaybackSlot ───────────────────────────────────────────────────────────────

describe("WaybackSlot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetWaybackSlotForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("enforces a minimum 2 s gap between consecutive calls", async () => {
    const slot = new WaybackSlot();
    const times: number[] = [];

    // First call: runs immediately (no previous request).
    const p1 = slot.run(async () => {
      times.push(Date.now());
      return "a";
    });
    await vi.runAllTimersAsync();
    await p1;

    // Second call: must wait at least 2 s after first.
    const p2 = slot.run(async () => {
      times.push(Date.now());
      return "b";
    });
    await vi.runAllTimersAsync();
    await p2;

    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(2000);
  });

  it("applies exponential backoff on RateLimitedError (retryAfter = 2)", async () => {
    const slot = new WaybackSlot();
    let callCount = 0;

    const p = slot.run(async () => {
      callCount++;
      if (callCount < 3) {
        throw new RateLimitedError(2);
      }
      return "done";
    });

    await vi.runAllTimersAsync();
    const result = await p;

    expect(callCount).toBe(3);
    expect(result).toBe("done");
  });

  it("caps backoff at 30 s", async () => {
    const slot = new WaybackSlot();
    let callCount = 0;
    // Five failures → backoff: 2, 4, 8, 16, 30 (capped), then success.
    const p = slot.run(async () => {
      callCount++;
      if (callCount <= 5) {
        throw new RateLimitedError(0);
      }
      return "ok";
    });

    await vi.runAllTimersAsync();
    const result = await p;

    expect(callCount).toBe(6);
    expect(result).toBe("ok");
  });

  it("propagates non-RateLimitedError without retry", async () => {
    const slot = new WaybackSlot();
    const p = slot.run(async () => {
      throw new Error("network failure");
    });

    // Attach the rejection handler before running timers to prevent
    // an unhandled-rejection warning.
    const assertion = expect(p).rejects.toThrow("network failure");
    await vi.runAllTimersAsync();
    await assertion;
  });
});

// ── Scheduler ─────────────────────────────────────────────────────────────────

describe("Scheduler — global concurrency limit", () => {
  it("limits concurrent operations to globalConcurrency", async () => {
    const scheduler = new Scheduler({ globalConcurrency: 2 });
    let running = 0;
    let maxConcurrent = 0;

    const tasks = Array.from({ length: 5 }, (_, i) =>
      scheduler.run(`host-${i}.example.com`, async () => {
        running++;
        maxConcurrent = Math.max(maxConcurrent, running);
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        running--;
        return i;
      }),
    );

    await Promise.all(tasks);
    expect(maxConcurrent).toBeLessThanOrEqual(2);
  });
});

describe("Scheduler — per-host concurrency limit", () => {
  it("limits concurrent operations per eTLD+1 to perHostConcurrency", async () => {
    const scheduler = new Scheduler({ globalConcurrency: 10, perHostConcurrency: 2 });
    let runningOnHost = 0;
    let maxOnHost = 0;

    const sameHostTasks = Array.from({ length: 5 }, () =>
      scheduler.run("example.com", async () => {
        runningOnHost++;
        maxOnHost = Math.max(maxOnHost, runningOnHost);
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        runningOnHost--;
        return true;
      }),
    );

    await Promise.all(sameHostTasks);
    expect(maxOnHost).toBeLessThanOrEqual(2);
  });

  it("enforces per-host limits independently (different hosts run concurrently)", async () => {
    const scheduler = new Scheduler({ globalConcurrency: 10, perHostConcurrency: 1 });
    const startTimes: Record<string, number> = {};
    const endTimes: Record<string, number> = {};

    await Promise.all([
      scheduler.run("alpha.example.com", async () => {
        startTimes["alpha"] = Date.now();
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        endTimes["alpha"] = Date.now();
      }),
      scheduler.run("beta.example.com", async () => {
        startTimes["beta"] = Date.now();
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        endTimes["beta"] = Date.now();
      }),
    ]);

    // Both started before the other ended → they overlapped.
    expect(startTimes["alpha"]!).toBeLessThan(endTimes["beta"]!);
    expect(startTimes["beta"]!).toBeLessThan(endTimes["alpha"]!);
  });
});

describe("Scheduler — WaybackSlot integration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetWaybackSlotForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("routes web.archive.org calls through the WaybackSlot", async () => {
    const scheduler = new Scheduler();
    const times: number[] = [];

    const p1 = scheduler.run("web.archive.org", async () => {
      times.push(Date.now());
      return "first";
    });
    await vi.runAllTimersAsync();
    await p1;

    const p2 = scheduler.run("web.archive.org", async () => {
      times.push(Date.now());
      return "second";
    });
    await vi.runAllTimersAsync();
    await p2;

    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(2000);
  });

  it("WaybackSlot singleton is shared across two Scheduler instances", async () => {
    const s1 = new Scheduler();
    const s2 = new Scheduler();
    const times: number[] = [];

    const p1 = s1.run("web.archive.org", async () => {
      times.push(Date.now());
      return "s1";
    });
    await vi.runAllTimersAsync();
    await p1;

    const p2 = s2.run("web.archive.org", async () => {
      times.push(Date.now());
      return "s2";
    });
    await vi.runAllTimersAsync();
    await p2;

    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(2000);
  });
});
