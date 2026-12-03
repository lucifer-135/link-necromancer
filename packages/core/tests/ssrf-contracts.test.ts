/**
 * Tests for the guardedFetch contract additions in src/check/ssrf.ts:
 * finalUrl, SsrfError codes, registrable-domain scheduler keys, DNS outside
 * the scheduler, the followRedirects option, redirect-body release, and the
 * extended IP blocklist.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  SsrfError,
  TooManyRedirectsError,
  checkIp,
  guardedFetch,
  schedulerKey,
  type SsrfErrorCode,
} from "../src/check/ssrf.js";
import type { DiscardableResponse } from "../src/check/ssrf.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import type { HttpClient, HttpRequestOptions } from "../src/ports/http.js";

const GET = { method: "GET", redirect: "manual" } as const;

interface StubReply {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

interface StubHttp extends HttpClient {
  calls: string[];
  discarded: string[];
}

/** HttpClient stub answering by URL; records calls and discard() calls. */
function stubHttp(routes: Record<string, StubReply>): StubHttp {
  const calls: string[] = [];
  const discarded: string[] = [];
  return {
    calls,
    discarded,
    async fetch(url: string, options: HttpRequestOptions): Promise<DiscardableResponse> {
      if (options.approvedIps.length === 0) throw new Error("no approved IPs");
      calls.push(url);
      const reply = routes[url];
      if (!reply) throw new Error(`no route for ${url}`);
      const body = reply.body ?? "";
      return {
        status: reply.status,
        headers: reply.headers ?? {},
        async bodyText() {
          return body;
        },
        async bodyBuffer() {
          return Buffer.from(body);
        },
        discard() {
          discarded.push(url);
        },
      };
    },
  };
}

function dnsOk(addresses: string[] = ["93.184.216.34"]): DnsResolver & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async resolve(hostname: string): Promise<DnsResult> {
      seen.push(hostname);
      return { status: "ok", addresses };
    },
    async resolveNs() {
      return [];
    },
  };
}

function dnsWith(result: DnsResult): DnsResolver {
  return {
    async resolve() {
      return result;
    },
    async resolveNs() {
      return [];
    },
  };
}

function recordingScheduler() {
  const hosts: string[] = [];
  return {
    hosts,
    async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
      hosts.push(host);
      return fn();
    },
  };
}

async function codeOf(p: Promise<unknown>): Promise<SsrfErrorCode> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SsrfError);
    return (err as SsrfError).code;
  }
  throw new Error("expected an SsrfError");
}

// ── finalUrl ─────────────────────────────────────────────────────────────────

describe("guardedFetch finalUrl", () => {
  it("is the input URL when there is no redirect", async () => {
    const http = stubHttp({ "https://a.org/x": { status: 200 } });
    const r = await guardedFetch("https://a.org/x", GET, { http, dns: dnsOk() }, recordingScheduler());
    expect(r.finalUrl).toBe("https://a.org/x");
    expect(r.redirectChain).toEqual([]);
  });

  it("is the last fetched URL after redirects, resolved against the hop", async () => {
    const http = stubHttp({
      "https://a.org/old": { status: 301, headers: { location: "/mid" } },
      "https://a.org/mid": { status: 308, headers: { location: "https://b.org/new?q=1" } },
      "https://b.org/new?q=1": { status: 200 },
    });
    const r = await guardedFetch("https://a.org/old", GET, { http, dns: dnsOk() }, recordingScheduler());
    expect(r.finalUrl).toBe("https://b.org/new?q=1");
    expect(r.response.status).toBe(200);
    expect(r.redirectChain).toEqual([
      { url: "https://a.org/old", status: 301 },
      { url: "https://a.org/mid", status: 308 },
    ]);
  });

  it("is the 3xx URL when the redirect has no Location", async () => {
    const http = stubHttp({ "https://a.org/x": { status: 302 } });
    const r = await guardedFetch("https://a.org/x", GET, { http, dns: dnsOk() }, recordingScheduler());
    expect(r.finalUrl).toBe("https://a.org/x");
    expect(r.response.status).toBe(302);
  });
});

// ── followRedirects: false ───────────────────────────────────────────────────

describe("guardedFetch followRedirects option", () => {
  it("returns a 3xx response without following it", async () => {
    const http = stubHttp({
      "https://a.org/old": { status: 301, headers: { location: "https://a.org/new" } },
    });
    const r = await guardedFetch(
      "https://a.org/old",
      GET,
      { http, dns: dnsOk() },
      recordingScheduler(),
      { followRedirects: false },
    );
    expect(r.response.status).toBe(301);
    expect(r.response.headers["location"]).toBe("https://a.org/new");
    expect(r.redirectChain).toEqual([]);
    expect(r.finalUrl).toBe("https://a.org/old");
    expect(http.calls).toEqual(["https://a.org/old"]);
    expect(http.discarded).toEqual([]);
  });

  it("still guards the first hop", async () => {
    const http = stubHttp({});
    const code = await codeOf(
      guardedFetch("http://10.0.0.1/", GET, { http, dns: dnsOk() }, recordingScheduler(), {
        followRedirects: false,
      }),
    );
    expect(code).toBe("blocked-ip");
    expect(http.calls).toEqual([]);
  });

  it("accepts maxHops inside the options object", async () => {
    const http = stubHttp({
      "https://a.org/1": { status: 301, headers: { location: "/2" } },
      "https://a.org/2": { status: 301, headers: { location: "/3" } },
      "https://a.org/3": { status: 200 },
    });
    await expect(
      guardedFetch("https://a.org/1", GET, { http, dns: dnsOk() }, recordingScheduler(), { maxHops: 1 }),
    ).rejects.toBeInstanceOf(TooManyRedirectsError);
  });

  it("still accepts maxHops as a number", async () => {
    const http = stubHttp({
      "https://a.org/1": { status: 301, headers: { location: "/2" } },
      "https://a.org/2": { status: 200 },
    });
    const r = await guardedFetch("https://a.org/1", GET, { http, dns: dnsOk() }, recordingScheduler(), 1);
    expect(r.response.status).toBe(200);
  });
});

// ── Redirect body release ────────────────────────────────────────────────────

describe("guardedFetch releases redirect-hop bodies", () => {
  it("discards every followed 3xx response and keeps the final one readable", async () => {
    const http = stubHttp({
      "https://a.org/1": { status: 301, headers: { location: "/2" } },
      "https://a.org/2": { status: 302, headers: { location: "/3" } },
      "https://a.org/3": { status: 200, body: "final" },
    });
    const r = await guardedFetch("https://a.org/1", GET, { http, dns: dnsOk() }, recordingScheduler());
    expect(http.discarded).toEqual(["https://a.org/1", "https://a.org/2"]);
    expect(await r.response.bodyText()).toBe("final");
  });

  it("discards the last 3xx response before throwing on too many hops", async () => {
    const http = stubHttp({
      "https://a.org/1": { status: 301, headers: { location: "/2" } },
      "https://a.org/2": { status: 301, headers: { location: "/3" } },
    });
    await expect(
      guardedFetch("https://a.org/1", GET, { http, dns: dnsOk() }, recordingScheduler(), 1),
    ).rejects.toBeInstanceOf(TooManyRedirectsError);
    expect(http.discarded).toEqual(["https://a.org/1", "https://a.org/2"]);
  });

  it("discards a 3xx response whose Location is invalid before throwing", async () => {
    const http = stubHttp({
      "https://a.org/1": { status: 301, headers: { location: "http://[::1" } },
    });
    const code = await codeOf(
      guardedFetch("https://a.org/1", GET, { http, dns: dnsOk() }, recordingScheduler()),
    );
    expect(code).toBe("invalid-url");
    expect(http.discarded).toEqual(["https://a.org/1"]);
  });

  it("works with responses that have no discard()", async () => {
    let n = 0;
    const http: HttpClient = {
      async fetch() {
        n++;
        const headers: Record<string, string> = n === 1 ? { location: "/next" } : {};
        return {
          status: n === 1 ? 301 : 200,
          headers,
          bodyText: async () => "",
          bodyBuffer: async () => Buffer.alloc(0),
        };
      },
    };
    const r = await guardedFetch("https://a.org/", GET, { http, dns: dnsOk() }, recordingScheduler());
    expect(r.response.status).toBe(200);
  });
});

// ── Scheduler keys and DNS ───────────────────────────────────────────────────

describe("schedulerKey", () => {
  it("uses the registrable domain", () => {
    expect(schedulerKey("www.acme.co.uk")).toBe("acme.co.uk");
    expect(schedulerKey("a.b.docs.acme.org")).toBe("acme.org");
    expect(schedulerKey("ACME.org")).toBe("acme.org");
  });

  it("groups subdomains of a private suffix under the operator's domain", () => {
    expect(schedulerKey("alice.github.io")).toBe(schedulerKey("bob.github.io"));
  });

  it("keeps web.archive.org so the Wayback slot applies", () => {
    expect(schedulerKey("web.archive.org")).toBe("web.archive.org");
    expect(schedulerKey("WEB.ARCHIVE.ORG")).toBe("web.archive.org");
  });

  it("uses the address for IP literals and the name when no domain exists", () => {
    expect(schedulerKey("93.184.216.34")).toBe("93.184.216.34");
    expect(schedulerKey("[2606:4700::1111]")).toBe("2606:4700::1111");
    expect(schedulerKey("intranet")).toBe("intranet");
  });
});

describe("guardedFetch scheduling", () => {
  it("keys every hop by registrable domain so subdomains share the per-host limit", async () => {
    const http = stubHttp({
      "https://a.docs.acme.co.uk/x": { status: 301, headers: { location: "https://b.acme.co.uk/y" } },
      "https://b.acme.co.uk/y": { status: 200 },
    });
    const scheduler = recordingScheduler();
    await guardedFetch("https://a.docs.acme.co.uk/x", GET, { http, dns: dnsOk() }, scheduler);
    expect(scheduler.hosts).toEqual(["acme.co.uk", "acme.co.uk"]);
  });

  it("does not run DNS lookups through the scheduler", async () => {
    const http = stubHttp({ "https://www.acme.org/": { status: 200 } });
    const dns = dnsOk();
    const scheduler = recordingScheduler();
    await guardedFetch("https://www.acme.org/", GET, { http, dns }, scheduler);
    expect(dns.seen).toEqual(["www.acme.org"]);
    expect(scheduler.hosts).toEqual(["acme.org"]);
  });

  it("takes the Wayback slot only for the request, not for its DNS lookup", async () => {
    const url = "https://web.archive.org/web/2020id_/https://a.org/";
    const http = stubHttp({ [url]: { status: 200 } });
    const scheduler = recordingScheduler();
    await guardedFetch(url, GET, { http, dns: dnsOk() }, scheduler);
    expect(scheduler.hosts).toEqual(["web.archive.org"]);
  });
});

// ── SsrfError codes ──────────────────────────────────────────────────────────

describe("SsrfError codes", () => {
  const http = stubHttp({});
  const sched = recordingScheduler();

  it("bad-scheme", async () => {
    expect(await codeOf(guardedFetch("ftp://a.org/", GET, { http, dns: dnsOk() }, sched))).toBe("bad-scheme");
  });

  it("invalid-url", async () => {
    expect(await codeOf(guardedFetch("not a url", GET, { http, dns: dnsOk() }, sched))).toBe("invalid-url");
  });

  it("reserved-name", async () => {
    expect(await codeOf(guardedFetch("https://foo.test/", GET, { http, dns: dnsOk() }, sched))).toBe(
      "reserved-name",
    );
  });

  it("blocked-ip for an IP literal and for a resolved address, keeping the SSRF: prefix", async () => {
    for (const [url, dns] of [
      ["http://127.0.0.1/", dnsOk()],
      ["https://a.org/", dnsOk(["93.184.216.34", "10.0.0.1"])],
    ] as const) {
      try {
        await guardedFetch(url, GET, { http, dns }, sched);
        throw new Error("did not throw");
      } catch (err) {
        expect(err).toBeInstanceOf(SsrfError);
        expect((err as SsrfError).code).toBe("blocked-ip");
        expect((err as SsrfError).message.startsWith("SSRF:")).toBe(true);
      }
    }
  });

  it("dns-nxdomain, dns-nodata and dns-error", async () => {
    expect(await codeOf(guardedFetch("https://a.org/", GET, { http, dns: dnsWith({ status: "nxdomain" }) }, sched))).toBe(
      "dns-nxdomain",
    );
    expect(await codeOf(guardedFetch("https://a.org/", GET, { http, dns: dnsWith({ status: "nodata" }) }, sched))).toBe(
      "dns-nodata",
    );
    expect(
      await codeOf(guardedFetch("https://a.org/", GET, { http, dns: dnsWith({ status: "ok", addresses: [] }) }, sched)),
    ).toBe("dns-nodata");
    expect(
      await codeOf(
        guardedFetch("https://a.org/", GET, { http, dns: dnsWith({ status: "error", message: "SERVFAIL" }) }, sched),
      ),
    ).toBe("dns-error");
  });

  it("is guarded on a redirect hop too", async () => {
    const h = stubHttp({ "https://a.org/": { status: 302, headers: { location: "http://169.254.169.254/" } } });
    expect(await codeOf(guardedFetch("https://a.org/", GET, { http: h, dns: dnsOk() }, sched))).toBe("blocked-ip");
    expect(h.calls).toEqual(["https://a.org/"]);
  });

  it("defaults to a code when constructed with a message only", () => {
    const e = new SsrfError("legacy");
    expect(e.code).toBe("blocked-ip");
    expect(e.name).toBe("SsrfError");
  });
});

// ── Extended IP blocklist ────────────────────────────────────────────────────

describe("checkIp extended IPv4 ranges", () => {
  const cases: Array<[string, string, string]> = [
    ["192.0.0.0/24 IETF protocol assignments", "192.0.0.1", "192.0.0.255"],
    ["192.0.2.0/24 TEST-NET-1", "192.0.2.1", "192.0.2.255"],
    ["198.18.0.0/15 benchmarking", "198.18.0.1", "198.19.255.255"],
    ["198.51.100.0/24 TEST-NET-2", "198.51.100.1", "198.51.100.255"],
    ["203.0.113.0/24 TEST-NET-3", "203.0.113.1", "203.0.113.255"],
    ["192.88.99.0/24 6to4 relay anycast", "192.88.99.1", "192.88.99.255"],
  ];
  for (const [name, low, high] of cases) {
    it(`blocks ${name}`, () => {
      expect(checkIp(low)).toBe(false);
      expect(checkIp(high)).toBe(false);
    });
    it(`blocks ${name} in IPv4-mapped forms`, () => {
      expect(checkIp(`::ffff:${low}`)).toBe(false);
      const [a, b, c, d] = high.split(".").map(Number) as [number, number, number, number];
      const hex = `::ffff:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
      expect(checkIp(hex)).toBe(false);
    });
  }

  it("still allows neighbours of the new ranges", () => {
    for (const ip of ["192.0.1.1", "192.0.3.1", "198.17.255.255", "198.20.0.0", "198.51.101.1", "203.0.114.1", "192.88.100.1"]) {
      expect(checkIp(ip)).toBe(true);
    }
  });
});

describe("checkIp extended IPv6 ranges", () => {
  it("blocks fec0::/10 site-local", () => {
    expect(checkIp("fec0::1")).toBe(false);
    expect(checkIp("feff:ffff::1")).toBe(false);
  });

  it("blocks 2001::/32 Teredo", () => {
    expect(checkIp("2001::1")).toBe(false);
    expect(checkIp("2001:0:ffff:ffff::1")).toBe(false);
  });

  it("blocks 2001:db8::/32 documentation", () => {
    expect(checkIp("2001:db8::1")).toBe(false);
    expect(checkIp("2001:db8:ffff::1")).toBe(false);
  });

  it("blocks 100::/64 discard-only", () => {
    expect(checkIp("100::1")).toBe(false);
    expect(checkIp("100::ffff:ffff:ffff:ffff")).toBe(false);
    expect(checkIp("100:0:0:1::1")).toBe(true);
  });

  it("blocks 64:ff9b:1::/48 local-use NAT64", () => {
    expect(checkIp("64:ff9b:1::a00:1")).toBe(false);
    expect(checkIp("64:ff9b:1:ffff::1")).toBe(false);
  });

  it("blocks the IPv4-compatible ::/96 range", () => {
    expect(checkIp("::8.8.8.8")).toBe(false);
    expect(checkIp("::7f00:1")).toBe(false);
    expect(checkIp("::a00:1")).toBe(false);
  });

  it("blocks the IPv4-translated ::ffff:0:0/96 range", () => {
    expect(checkIp("::ffff:0:7f00:1")).toBe(false);
    expect(checkIp("::ffff:0:808:808")).toBe(false);
  });

  it("still allows ordinary global unicast", () => {
    for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888", "2001:200::1", "2a00:1450::1"]) {
      expect(checkIp(ip)).toBe(true);
    }
  });

  it("property: every address in the new IPv6 ranges is blocked", () => {
    const group = fc.integer({ min: 0, max: 0xffff }).map((n) => n.toString(16));
    const tail = (n: number) => fc.array(group, { minLength: n, maxLength: n }).map((g) => g.join(":"));
    const arb = fc.oneof(
      fc.tuple(fc.integer({ min: 0xfec0, max: 0xfeff }), tail(7)).map(([h, t]) => `${h.toString(16)}:${t}`),
      tail(6).map((t) => `2001:0:${t}`),
      tail(6).map((t) => `2001:db8:${t}`),
      tail(4).map((t) => `100:0:0:0:${t}`),
      tail(5).map((t) => `64:ff9b:1:${t}`),
      tail(2).map((t) => `0:0:0:0:0:0:${t}`),
    );
    fc.assert(fc.property(arb, (ip) => checkIp(ip) === false), { numRuns: 500 });
  });

  it("property: every address in the new IPv4 ranges is blocked, plain and mapped", () => {
    const octet = fc.integer({ min: 0, max: 255 });
    const arb = fc.oneof(
      octet.map((d) => `192.0.0.${d}`),
      octet.map((d) => `192.0.2.${d}`),
      fc.tuple(fc.integer({ min: 18, max: 19 }), octet, octet).map(([b, c, d]) => `198.${b}.${c}.${d}`),
      octet.map((d) => `198.51.100.${d}`),
      octet.map((d) => `203.0.113.${d}`),
      octet.map((d) => `192.88.99.${d}`),
    );
    fc.assert(
      fc.property(arb, (ip) => checkIp(ip) === false && checkIp(`::ffff:${ip}`) === false),
      { numRuns: 500 },
    );
  });
});
