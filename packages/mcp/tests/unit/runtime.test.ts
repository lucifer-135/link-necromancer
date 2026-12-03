import { afterEach, describe, expect, it, vi } from "vitest";
import { Scheduler } from "@link-necromancer/core";
import { ToolError } from "../../src/errors.js";
import {
  BoundedCache,
  Busy,
  CancelledError,
  DEADLINES_MS,
  MAX_CACHE_ENTRIES,
  createSharedRuntime,
  runWithDeadline,
} from "../../src/runtime.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("BoundedCache", () => {
  it("holds 5,000 entries and evicts the oldest at 5,001", async () => {
    const cache = new BoundedCache();
    expect(MAX_CACHE_ENTRIES).toBe(5000);
    for (let i = 0; i < 5000; i++) await cache.set(`k${i}`, i, 60_000);
    expect(cache.size).toBe(5000);
    expect(await cache.get("k0")).toBe(0);
    await cache.set("k5000", 5000, 60_000);
    expect(cache.size).toBe(5000);
    expect(await cache.has("k0")).toBe(false);
    expect(await cache.get("k1")).toBe(1);
    expect(await cache.get("k5000")).toBe(5000);
  });

  it("re-setting a key moves it to the newest position", async () => {
    const cache = new BoundedCache(2);
    await cache.set("a", 1, 60_000);
    await cache.set("b", 2, 60_000);
    await cache.set("a", 3, 60_000);
    await cache.set("c", 4, 60_000);
    expect(await cache.get("b")).toBeUndefined();
    expect(await cache.get("a")).toBe(3);
    expect(await cache.get("c")).toBe(4);
  });

  it("honours the TTL passed by core", async () => {
    let now = 1_000;
    const cache = new BoundedCache(10, () => now);
    await cache.set("x", "value", 500);
    now = 1_499;
    expect(await cache.get("x")).toBe("value");
    now = 1_501;
    expect(await cache.get("x")).toBeUndefined();
    expect(await cache.has("x")).toBe(false);
    expect(cache.size).toBe(0);
  });

  it("does not store values core marks as not cacheable", async () => {
    const cache = new BoundedCache();
    await cache.set("u", undefined, 60_000);
    expect(cache.size).toBe(0);
  });
});

describe("createSharedRuntime", () => {
  it("builds one Scheduler and one cache that every call shares", () => {
    const runtime = createSharedRuntime();
    expect(runtime.scheduler).toBeInstanceOf(Scheduler);
    expect(runtime.cache).toBeInstanceOf(BoundedCache);
    const signal = new AbortController().signal;
    const a = runtime.forCall(signal);
    const b = runtime.forCall(signal);
    expect(a.scheduler).toBe(runtime.scheduler);
    expect(b.scheduler).toBe(runtime.scheduler);
    expect(a.cache).toBe(b.cache);
    expect(a.signal).toBe(signal);
  });
});

describe("runWithDeadline", () => {
  it("uses the design deadlines", () => {
    expect(DEADLINES_MS).toEqual({
      check_link: 60_000,
      seance: 60_000,
      resurrect_link: 90_000,
      scan_path: 300_000,
    });
  });

  it("returns the work's value", async () => {
    await expect(runWithDeadline(1000, undefined, async () => 42)).resolves.toBe(42);
  });

  it("maps the deadline to TIMEOUT and returns on time when the work ignores the signal", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const p = runWithDeadline(60_000, undefined, (signal) => {
      seen = signal;
      return new Promise<never>(() => undefined);
    });
    const assertion = expect(p).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
    await expect(p).rejects.toBeInstanceOf(ToolError);
    expect(seen?.aborted).toBe(true);
  });

  it("does not time out before the deadline", async () => {
    vi.useFakeTimers();
    let done = false;
    const p = runWithDeadline(1000, undefined, async (signal) => {
      await new Promise((r) => setTimeout(r, 999));
      done = !signal.aborted;
      return "ok";
    });
    await vi.advanceTimersByTimeAsync(999);
    await expect(p).resolves.toBe("ok");
    expect(done).toBe(true);
  });

  it("propagates client cancellation to the work and rejects with CancelledError", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const p = runWithDeadline(60_000, controller.signal, (signal) => {
      seen = signal;
      return new Promise<never>(() => undefined);
    });
    controller.abort();
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    expect(seen?.aborted).toBe(true);
  });

  it("rejects at once when the request is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const work = vi.fn(async () => 1);
    await expect(runWithDeadline(1000, controller.signal, work)).rejects.toBeInstanceOf(
      CancelledError,
    );
    expect(work).not.toHaveBeenCalled();
  });

  it("passes the work's own errors through", async () => {
    const err = new ToolError("LIMIT_EXCEEDED", "too many");
    await expect(
      runWithDeadline(1000, undefined, async () => {
        throw err;
      }),
    ).rejects.toBe(err);
  });
});

describe("Busy", () => {
  it("rejects a second holder with BUSY and releases after a throw", async () => {
    const busy = new Busy();
    let release!: () => void;
    const first = busy.run(() => new Promise<string>((r) => (release = () => r("first"))));
    await expect(busy.run(async () => "second")).rejects.toMatchObject({ code: "BUSY" });
    release();
    await expect(first).resolves.toBe("first");

    await expect(
      busy.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(busy.run(async () => "again")).resolves.toBe("again");
  });

  it("releases after a synchronous throw", async () => {
    const busy = new Busy();
    await expect(
      busy.run(() => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    expect(busy.held).toBe(false);
  });
});
