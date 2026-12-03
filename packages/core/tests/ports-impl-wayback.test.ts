/**
 * Tests for src/ports/wayback-impl.ts — WaybackClient via guardedFetch and
 * the WaybackSlot. HTTP and DNS are in-memory fakes; nothing touches the network.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { SsrfError } from "../src/check/ssrf.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../src/ports/http.js";
import { RateLimitedError } from "../src/ports/wayback.js";
import {
  CDX_ENDPOINT,
  createWaybackClient,
  type SlotLike,
} from "../src/ports/wayback-impl.js";
import {
  WaybackSlot,
  getWaybackSlot,
  resetWaybackSlotForTesting,
} from "../src/scheduler/index.js";

interface Canned {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

function recordingHttp(responder: (url: string) => Canned): HttpClient & {
  calls: Array<{ url: string; options: HttpRequestOptions; at: number }>;
} {
  const calls: Array<{ url: string; options: HttpRequestOptions; at: number }> = [];
  return {
    calls,
    async fetch(url, options): Promise<HttpResponse> {
      calls.push({ url, options, at: Date.now() });
      const c = responder(url);
      const body = c.body ?? "";
      return {
        status: c.status,
        headers: c.headers ?? {},
        bodyText: async () => body,
        bodyBuffer: async () => Buffer.from(body),
      };
    },
  };
}

function dns(result: DnsResult = { status: "ok", addresses: ["207.241.224.2"] }): DnsResolver {
  return { resolve: async () => result, resolveNs: async () => [] };
}

/** Runs fn directly and counts calls. */
function countingSlot(): SlotLike & { runs: number } {
  const s = {
    runs: 0,
    run<T>(fn: () => Promise<T>): Promise<T> {
      s.runs++;
      return fn();
    },
  };
  return s;
}

const CDX_ROWS = JSON.stringify([
  ["timestamp", "statuscode", "original"],
  ["20190101000000", "200", "https://a.org/x"],
  ["20190601120000", "200", "https://a.org/x"],
  ["20190701000000", "-", "https://a.org/x"],
]);

function params(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

afterEach(() => {
  vi.useRealTimers();
  resetWaybackSlotForTesting();
});

describe("cdxQuery", () => {
  it("queries the CDX endpoint with url, JSON output and fields", async () => {
    const http = recordingHttp(() => ({ status: 200, body: CDX_ROWS }));
    await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("https://a.org/x", {});
    const u = new URL(http.calls[0]?.url ?? "");
    expect(`${u.origin}${u.pathname}`).toBe(CDX_ENDPOINT);
    expect(u.searchParams.get("url")).toBe("https://a.org/x");
    expect(u.searchParams.get("output")).toBe("json");
    expect(u.searchParams.get("fl")).toBe("timestamp,statuscode,original");
  });

  it("sends a User-Agent on CDX and capture requests (web.archive.org answers 400 without one)", async () => {
    const http = recordingHttp((url) => (url.startsWith(CDX_ENDPOINT) ? { status: 200, body: "[]" } : { status: 200, body: "x" }));
    const client = createWaybackClient({ http, dns: dns(), slot: countingSlot() });
    await client.cdxQuery("https://a.org/x", { limit: 1 });
    await client.fetchCapture("20190101000000", "https://a.org/x");
    for (const call of http.calls) expect(call.options.headers?.["User-Agent"]).toMatch(/^LinkNecromancer\//);
  });

  it("parses rows into CdxCapture[], skipping the header and rows without a numeric status", async () => {
    const http = recordingHttp(() => ({ status: 200, body: CDX_ROWS }));
    const out = await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("https://a.org/x", {});
    expect(out).toEqual([
      { timestamp: "20190101000000", status: 200, url: "https://a.org/x" },
      { timestamp: "20190601120000", status: 200, url: "https://a.org/x" },
    ]);
  });

  it("returns [] for an empty response body", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "" }));
    expect(await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {})).toEqual([]);
  });

  it("returns [] for a JSON array with only the header", async () => {
    const http = recordingHttp(() => ({ status: 200, body: '[["timestamp","statuscode","original"]]' }));
    expect(await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {})).toEqual([]);
  });

  it("maps statusFilter to a statuscode filter", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    const client = createWaybackClient({ http, dns: dns(), slot: countingSlot() });
    await client.cdxQuery("u", { statusFilter: [200] });
    await client.cdxQuery("u", { statusFilter: [301, 302] });
    expect(params(http.calls[0]?.url ?? "").getAll("filter")).toEqual(["statuscode:200"]);
    expect(params(http.calls[1]?.url ?? "").getAll("filter")).toEqual(["statuscode:(301|302)"]);
  });

  it("maps nearDate + windowDays + sort closest to from/to/closest", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {
      statusFilter: [200],
      nearDate: new Date("2020-03-15T10:00:00Z"),
      windowDays: 365,
      sort: "closest",
      limit: 1,
    });
    const p = params(http.calls[0]?.url ?? "");
    expect(p.get("from")).toBe("20190316100000");
    expect(p.get("to")).toBe("20210315100000");
    expect(p.get("sort")).toBe("closest");
    expect(p.get("closest")).toBe("20200315100000");
    expect(p.get("limit")).toBe("1");
  });

  it("maps before and after to exclusive to/from bounds", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {
      before: new Date("2021-06-01T00:00:00Z"),
      after: new Date("2015-01-01T00:00:00Z"),
    });
    const p = params(http.calls[0]?.url ?? "");
    expect(p.get("to")).toBe("20210531235959");
    expect(p.get("from")).toBe("20150101000001");
  });

  it("uses the tighter bound when both a window and before are given", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {
      nearDate: new Date("2020-01-01T00:00:00Z"),
      windowDays: 365,
      before: new Date("2020-06-01T00:00:00Z"),
    });
    expect(params(http.calls[0]?.url ?? "").get("to")).toBe("20200531235959");
  });

  it("sort newest asks for the last N captures and returns them newest first", async () => {
    const http = recordingHttp(() => ({ status: 200, body: CDX_ROWS }));
    const out = await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {
      sort: "newest",
      limit: 2,
    });
    expect(params(http.calls[0]?.url ?? "").get("limit")).toBe("-2");
    expect(out.map((c) => c.timestamp)).toEqual(["20190601120000", "20190101000000"]);
  });

  it("sort oldest keeps ascending order with a positive limit", async () => {
    const http = recordingHttp(() => ({ status: 200, body: CDX_ROWS }));
    const out = await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {
      sort: "oldest",
      limit: 5,
    });
    const p = params(http.calls[0]?.url ?? "");
    expect(p.get("limit")).toBe("5");
    expect(p.get("sort")).toBeNull();
    expect(out.map((c) => c.timestamp)).toEqual(["20190101000000", "20190601120000"]);
  });

  it("throws on a non-200, non-429 response", async () => {
    const http = recordingHttp(() => ({ status: 503 }));
    await expect(
      createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {}),
    ).rejects.toThrow(/503/);
  });

  it("throws on malformed JSON", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "<html>" }));
    await expect(
      createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {}),
    ).rejects.toThrow();
  });

  it("goes through the SSRF guard: a blocked resolution never reaches HTTP", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    await expect(
      createWaybackClient({
        http,
        dns: dns({ status: "ok", addresses: ["169.254.169.254"] }),
        slot: countingSlot(),
      }).cdxQuery("u", {}),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(http.calls).toHaveLength(0);
  });

  it("passes the guard's approved IPs to the HTTP port", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).cdxQuery("u", {});
    expect(http.calls[0]?.options.approvedIps).toEqual(["207.241.224.2"]);
  });
});

describe("fetchCapture", () => {
  it("fetches https://web.archive.org/web/<timestamp>id_/<url>", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "<p>old</p>", headers: { "content-type": "text/html" } }));
    const out = await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).fetchCapture(
      "20190101000000",
      "https://a.org/x?y=1",
    );
    expect(http.calls[0]?.url).toBe("https://web.archive.org/web/20190101000000id_/https://a.org/x?y=1");
    expect(http.calls[0]?.options.redirect).toBe("manual");
    expect(out).toEqual({ status: 200, headers: { "content-type": "text/html" }, body: "<p>old</p>" });
  });

  it("returns an archived 3xx with its Location instead of following it", async () => {
    const loc = "https://web.archive.org/web/20190101000000id_/https://a.org/new";
    const http = recordingHttp(() => ({ status: 301, headers: { location: loc } }));
    const out = await createWaybackClient({ http, dns: dns(), slot: countingSlot() }).fetchCapture(
      "20190101000000",
      "https://a.org/old",
    );
    expect(http.calls).toHaveLength(1);
    expect(out.status).toBe(301);
    expect(out.headers["location"]).toBe(loc);
  });

  it("goes through the SSRF guard", async () => {
    const http = recordingHttp(() => ({ status: 200 }));
    await expect(
      createWaybackClient({
        http,
        dns: dns({ status: "ok", addresses: ["10.1.2.3"] }),
        slot: countingSlot(),
      }).fetchCapture("20190101000000", "https://a.org/"),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(http.calls).toHaveLength(0);
  });
});

describe("Wayback politeness", () => {
  it("runs each request inside the slot", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    const slot = countingSlot();
    const client = createWaybackClient({ http, dns: dns(), slot });
    await client.cdxQuery("u", {});
    await client.fetchCapture("20190101000000", "https://a.org/");
    expect(slot.runs).toBe(2);
  });

  it("uses the process-wide WaybackSlot by default", async () => {
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    const spy = vi.spyOn(getWaybackSlot(), "run");
    await createWaybackClient({ http, dns: dns() }).cdxQuery("u", {});
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keeps a 2 s gap between consecutive requests", async () => {
    vi.useFakeTimers();
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    const client = createWaybackClient({ http, dns: dns(), slot: new WaybackSlot() });
    const all = Promise.all([client.cdxQuery("a", {}), client.cdxQuery("b", {}), client.cdxQuery("c", {})]);
    await vi.runAllTimersAsync();
    await all;
    const at = http.calls.map((c) => c.at);
    expect(at).toHaveLength(3);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(2000);
    expect((at[2] ?? 0) - (at[1] ?? 0)).toBeGreaterThanOrEqual(2000);
  });

  it("backs off on 429 and recovers when a retry succeeds", async () => {
    vi.useFakeTimers();
    let n = 0;
    const http = recordingHttp(() => (++n === 1 ? { status: 429 } : { status: 200, body: CDX_ROWS }));
    const client = createWaybackClient({ http, dns: dns(), slot: new WaybackSlot() });
    const p = client.cdxQuery("u", {});
    await vi.runAllTimersAsync();
    expect(await p).toHaveLength(2);
    expect(http.calls).toHaveLength(2);
    expect((http.calls[1]?.at ?? 0) - (http.calls[0]?.at ?? 0)).toBeGreaterThanOrEqual(2000);
  });

  it("throws RateLimitedError after repeated 429s, with exponential backoff between tries", async () => {
    vi.useFakeTimers();
    const http = recordingHttp(() => ({ status: 429, headers: { "retry-after": "1" } }));
    const client = createWaybackClient({ http, dns: dns(), slot: new WaybackSlot() });
    const p = client.cdxQuery("u", {});
    p.catch(() => undefined);
    await vi.runAllTimersAsync();
    await expect(p).rejects.toBeInstanceOf(RateLimitedError);
    await expect(p).rejects.toMatchObject({ retryAfter: 1 });
    const at = http.calls.map((c) => c.at);
    expect(at).toHaveLength(3);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(2000);
    expect((at[2] ?? 0) - (at[1] ?? 0)).toBeGreaterThanOrEqual(4000);
  });

  it("throws RateLimitedError when the capture endpoint keeps returning 429", async () => {
    vi.useFakeTimers();
    const http = recordingHttp(() => ({ status: 429 }));
    const client = createWaybackClient({ http, dns: dns(), slot: new WaybackSlot() });
    const p = client.fetchCapture("20190101000000", "https://a.org/");
    p.catch(() => undefined);
    await vi.runAllTimersAsync();
    await expect(p).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("does not deadlock or double-gate: guardedFetch inside the slot uses no Wayback permit", async () => {
    vi.useFakeTimers();
    const http = recordingHttp(() => ({ status: 200, body: "[]" }));
    const client = createWaybackClient({ http, dns: dns(), slot: new WaybackSlot() });
    const p = client.cdxQuery("u", {});
    await vi.advanceTimersByTimeAsync(10);
    await expect(p).resolves.toEqual([]);
  });
});
