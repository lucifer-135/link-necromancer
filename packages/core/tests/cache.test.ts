/**
 * Tests for src/cache/ — Cache interface helpers and InMemoryCache.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_TTL_MS,
  InMemoryCache,
  cacheKeys,
  isCacheable,
} from "../src/cache/index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("CACHE_TTL_MS", () => {
  it("HTTP check results live 24 hours", () => {
    expect(CACHE_TTL_MS.http).toBe(86_400_000);
  });
  it("CDX, RDAP and DNS-NS results live 7 days", () => {
    expect(CACHE_TTL_MS.cdx).toBe(604_800_000);
    expect(CACHE_TTL_MS.rdap).toBe(604_800_000);
    expect(CACHE_TTL_MS.dnsNs).toBe(604_800_000);
  });
});

describe("cacheKeys", () => {
  it("builds http, rdap and dns-ns keys from the design table", () => {
    expect(cacheKeys.http("https://a.org/x")).toBe("http:https://a.org/x");
    expect(cacheKeys.rdap("a.org")).toBe("rdap:a.org");
    expect(cacheKeys.dnsNs("a.org")).toBe("dns-ns:a.org");
  });

  it("CDX key starts with cdx:<url>? and includes the options", () => {
    const key = cacheKeys.cdx("https://a.org/x", { statusFilter: [200], limit: 5 });
    expect(key.startsWith("cdx:https://a.org/x?")).toBe(true);
    expect(key).toContain("limit=5");
    expect(key).toContain("statusFilter=200");
  });

  it("CDX key differs when options differ", () => {
    const url = "https://a.org/x";
    const near = new Date("2020-01-01T00:00:00Z");
    const keys = new Set([
      cacheKeys.cdx(url, {}),
      cacheKeys.cdx(url, { statusFilter: [200] }),
      cacheKeys.cdx(url, { statusFilter: [200], nearDate: near }),
      cacheKeys.cdx(url, { statusFilter: [200], nearDate: near, windowDays: 365 }),
      cacheKeys.cdx(url, { before: near }),
      cacheKeys.cdx(url, { after: near }),
      cacheKeys.cdx(url, { sort: "newest" }),
      cacheKeys.cdx(url, { sort: "oldest" }),
      cacheKeys.cdx(url, { limit: 1 }),
      cacheKeys.cdx(url, { limit: 2 }),
    ]);
    expect(keys.size).toBe(10);
  });

  it("CDX key is the same for equal options regardless of property order", () => {
    const near = new Date("2020-01-01T00:00:00Z");
    const a = cacheKeys.cdx("u", { nearDate: near, statusFilter: [301, 200], limit: 3 });
    const b = cacheKeys.cdx("u", { limit: 3, statusFilter: [200, 301], nearDate: new Date(near) });
    expect(a).toBe(b);
  });

  it("CDX key ignores options set to undefined", () => {
    expect(cacheKeys.cdx("u", { limit: undefined })).toBe(cacheKeys.cdx("u", {}));
  });
});

describe("isCacheable", () => {
  it("rejects RDAP and DNS error results", () => {
    expect(isCacheable({ status: "error", message: "timeout" })).toBe(false);
  });
  it("accepts other RDAP and DNS results", () => {
    expect(isCacheable({ status: "notFound" })).toBe(true);
    expect(isCacheable({ status: "unsupportedTld" })).toBe(true);
    expect(
      isCacheable({
        status: "registered",
        registrationDate: null,
        expirationDate: null,
        nameservers: [],
      }),
    ).toBe(true);
    expect(isCacheable({ status: "ok", addresses: ["93.184.216.34"] })).toBe(true);
    expect(isCacheable(["ns1.a.org"])).toBe(true);
    expect(isCacheable([])).toBe(true);
  });
});

describe("InMemoryCache", () => {
  it("returns a stored value before it expires", async () => {
    const c = new InMemoryCache();
    await c.set("k", { a: 1 }, 1000);
    expect(await c.get<{ a: number }>("k")).toEqual({ a: 1 });
    expect(await c.has("k")).toBe(true);
  });

  it("returns undefined for a missing key", async () => {
    const c = new InMemoryCache();
    expect(await c.get("missing")).toBeUndefined();
    expect(await c.has("missing")).toBe(false);
  });

  it("expires entries after the TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const c = new InMemoryCache();
    await c.set("k", "v", CACHE_TTL_MS.http);

    vi.setSystemTime(new Date("2024-01-01T23:59:59Z"));
    expect(await c.get("k")).toBe("v");

    vi.setSystemTime(new Date("2024-01-02T00:00:00.001Z"));
    expect(await c.get("k")).toBeUndefined();
    expect(await c.has("k")).toBe(false);
  });

  it("does not cache error results", async () => {
    const c = new InMemoryCache();
    await c.set("rdap:a.org", { status: "error", message: "HTTP 503" }, 1000);
    expect(await c.has("rdap:a.org")).toBe(false);
  });

  it("keeps Date objects as Date objects", async () => {
    const c = new InMemoryCache();
    const d = new Date("2019-05-05T00:00:00Z");
    await c.set("k", { registrationDate: d }, 1000);
    const got = await c.get<{ registrationDate: Date }>("k");
    expect(got?.registrationDate).toBeInstanceOf(Date);
    expect(got?.registrationDate.getTime()).toBe(d.getTime());
  });

  it("stores a falsy value such as null or 0", async () => {
    const c = new InMemoryCache();
    await c.set("n", null, 1000);
    await c.set("z", 0, 1000);
    expect(await c.has("n")).toBe(true);
    expect(await c.get("z")).toBe(0);
  });

  it("separate instances do not share entries (one per run)", async () => {
    const a = new InMemoryCache();
    const b = new InMemoryCache();
    await a.set("k", 1, 1000);
    expect(await b.has("k")).toBe(false);
  });
});
