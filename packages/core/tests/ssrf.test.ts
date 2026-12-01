/**
 * Tests for src/check/ssrf.ts — checkIp, guardedFetch.
 *
 * Run order:
 *   1. Write tests (this file) — expect red.
 *   2. Implement src/check/ssrf.ts — go green.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { checkIp, guardedFetch } from "../src/check/ssrf.js";
import { makeMockDnsResolver } from "../src/ports/mocks/dns.js";
import { makeMockHttpClient } from "../src/ports/mocks/http.js";

// ── Minimal scheduler stub (Task 7 not implemented yet) ──────────────────────

/** A pass-through scheduler that just calls fn() — sufficient for SSRF tests. */
function makePassthroughScheduler() {
  return {
    async run<T>(_host: string, fn: () => Promise<T>): Promise<T> {
      return fn();
    },
  };
}

// ── checkIp unit tests — blocked ranges ──────────────────────────────────────

describe("checkIp — private ranges", () => {
  it("blocks 10.0.0.1 (10/8)", () => expect(checkIp("10.0.0.1")).toBe(false));
  it("blocks 10.255.255.255 (10/8)", () =>
    expect(checkIp("10.255.255.255")).toBe(false));
  it("blocks 172.16.0.1 (172.16/12)", () =>
    expect(checkIp("172.16.0.1")).toBe(false));
  it("blocks 172.31.255.255 (172.16/12)", () =>
    expect(checkIp("172.31.255.255")).toBe(false));
  it("blocks 192.168.0.1 (192.168/16)", () =>
    expect(checkIp("192.168.0.1")).toBe(false));
  it("blocks 192.168.255.255 (192.168/16)", () =>
    expect(checkIp("192.168.255.255")).toBe(false));
});

describe("checkIp — loopback", () => {
  it("blocks 127.0.0.1", () => expect(checkIp("127.0.0.1")).toBe(false));
  it("blocks 127.255.255.255", () =>
    expect(checkIp("127.255.255.255")).toBe(false));
  it("blocks ::1", () => expect(checkIp("::1")).toBe(false));
});

describe("checkIp — link-local", () => {
  it("blocks 169.254.0.1 (169.254/16)", () =>
    expect(checkIp("169.254.0.1")).toBe(false));
  it("blocks 169.254.169.254 (cloud metadata)", () =>
    expect(checkIp("169.254.169.254")).toBe(false));
  it("blocks fe80::1 (fe80::/10)", () =>
    expect(checkIp("fe80::1")).toBe(false));
  it("blocks fe80::dead:beef", () =>
    expect(checkIp("fe80::dead:beef")).toBe(false));
});

describe("checkIp — CGNAT", () => {
  it("blocks 100.64.0.1 (100.64/10)", () =>
    expect(checkIp("100.64.0.1")).toBe(false));
  it("blocks 100.127.255.255", () =>
    expect(checkIp("100.127.255.255")).toBe(false));
});

describe("checkIp — multicast", () => {
  it("blocks 224.0.0.1 (224/4)", () =>
    expect(checkIp("224.0.0.1")).toBe(false));
  it("blocks 239.255.255.255 (224/4 upper)", () =>
    expect(checkIp("239.255.255.255")).toBe(false));
  it("blocks ff02::1 (ff00::/8)", () =>
    expect(checkIp("ff02::1")).toBe(false));
});

describe("checkIp — this-network (0/8)", () => {
  it("blocks 0.0.0.0", () => expect(checkIp("0.0.0.0")).toBe(false));
  it("blocks 0.255.255.255", () =>
    expect(checkIp("0.255.255.255")).toBe(false));
});

describe("checkIp — reserved/experimental (240/4) and broadcast", () => {
  it("blocks 240.0.0.0 (240/4 base)", () =>
    expect(checkIp("240.0.0.0")).toBe(false));
  it("blocks 240.1.2.3 (240/4)", () =>
    expect(checkIp("240.1.2.3")).toBe(false));
  it("blocks 255.255.255.0 (240/4 upper)", () =>
    expect(checkIp("255.255.255.0")).toBe(false));
  it("blocks 255.255.255.255 (limited broadcast)", () =>
    expect(checkIp("255.255.255.255")).toBe(false));
});

describe("checkIp — NAT64 (64:ff9b::/96)", () => {
  it("blocks 64:ff9b::10.0.0.1 (NAT64 private)", () =>
    expect(checkIp("64:ff9b::a00:1")).toBe(false));
  it("blocks 64:ff9b::127.0.0.1 (NAT64 loopback)", () =>
    expect(checkIp("64:ff9b::7f00:1")).toBe(false));
  it("blocks 64:ff9b::c0a8:0101 (NAT64 192.168.1.1)", () =>
    expect(checkIp("64:ff9b::c0a8:101")).toBe(false));
  it("blocks 64:ff9b::1.1.1.1 (NAT64 public IP — entire prefix blocked)", () =>
    expect(checkIp("64:ff9b::101:101")).toBe(false));
});

describe("checkIp — 6to4 (2002::/16)", () => {
  it("blocks 2002:7f00:1:: (6to4 loopback)", () =>
    expect(checkIp("2002:7f00:1::")).toBe(false));
  it("blocks 2002:a00:1:: (6to4 10.0.0.1)", () =>
    expect(checkIp("2002:a00:1::")).toBe(false));
  it("blocks 2002:c0a8:101:: (6to4 192.168.1.1)", () =>
    expect(checkIp("2002:c0a8:101::")).toBe(false));
  it("blocks 2002:0101:0101:: (6to4 public — entire prefix blocked)", () =>
    expect(checkIp("2002:101:101::")).toBe(false));
});

describe("checkIp — unspecified / unique-local IPv6", () => {
  it("blocks :: (unspecified)", () => expect(checkIp("::")).toBe(false));
  it("blocks fc00::1 (fc00::/7)", () =>
    expect(checkIp("fc00::1")).toBe(false));
  it("blocks fd00::1 (fc00::/7 upper half)", () =>
    expect(checkIp("fd00::1")).toBe(false));
});

describe("checkIp — IPv4-mapped IPv6 equivalents", () => {
  it("blocks ::ffff:10.0.0.1 (private mapped)", () =>
    expect(checkIp("::ffff:10.0.0.1")).toBe(false));
  it("blocks ::ffff:127.0.0.1 (loopback mapped)", () =>
    expect(checkIp("::ffff:127.0.0.1")).toBe(false));
  it("blocks ::ffff:169.254.0.1 (link-local mapped)", () =>
    expect(checkIp("::ffff:169.254.0.1")).toBe(false));
  it("blocks ::ffff:192.168.1.1 (private mapped)", () =>
    expect(checkIp("::ffff:192.168.1.1")).toBe(false));
  it("blocks ::ffff:172.16.0.1 (private mapped)", () =>
    expect(checkIp("::ffff:172.16.0.1")).toBe(false));
  it("blocks hex form ::ffff:7f00:1 (loopback mapped hex)", () =>
    expect(checkIp("::ffff:7f00:1")).toBe(false));
  it("blocks hex form ::ffff:a9fe:a9fe (169.254.169.254 mapped hex)", () =>
    expect(checkIp("::ffff:a9fe:a9fe")).toBe(false));
});

describe("checkIp — public routable IPs (should pass)", () => {
  it("allows 1.1.1.1 (Cloudflare)", () =>
    expect(checkIp("1.1.1.1")).toBe(true));
  it("allows 8.8.8.8 (Google)", () =>
    expect(checkIp("8.8.8.8")).toBe(true));
  it("allows 93.184.216.34 (example.com)", () =>
    expect(checkIp("93.184.216.34")).toBe(true));
  it("allows 2606:4700:4700::1111 (Cloudflare IPv6)", () =>
    expect(checkIp("2606:4700:4700::1111")).toBe(true));
  it("allows 172.15.255.255 (just below 172.16/12)", () =>
    expect(checkIp("172.15.255.255")).toBe(true));
  it("allows 172.32.0.0 (just above 172.16/12)", () =>
    expect(checkIp("172.32.0.0")).toBe(true));
  it("allows 100.63.255.255 (just below CGNAT)", () =>
    expect(checkIp("100.63.255.255")).toBe(true));
  it("allows 100.128.0.0 (just above CGNAT)", () =>
    expect(checkIp("100.128.0.0")).toBe(true));
});

// ── Property-based tests (fast-check) ────────────────────────────────────────

describe("checkIp — property: all blocked-range addresses are rejected (R14.10)", () => {
  /**
   * Arbitraries for each blocked IPv4 range.
   */

  // Helper: generate an IP in a /N prefix from a base address
  function ipv4InRange(
    a: number,
    b: number,
    c: number,
    d: number,
    prefixBits: number,
  ): fc.Arbitrary<string> {
    const hostBits = 32 - prefixBits;
    const networkInt =
      ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
    const hostMask = hostBits === 32 ? 0xffffffff : (1 << hostBits) - 1;
    return fc
      .integer({ min: 0, max: hostMask })
      .map((offset) => {
        const ip = (networkInt | offset) >>> 0;
        return [
          (ip >>> 24) & 0xff,
          (ip >>> 16) & 0xff,
          (ip >>> 8) & 0xff,
          ip & 0xff,
        ].join(".");
      });
  }

  it("rejects all 10/8 addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(10, 0, 0, 0, 8), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 172.16/12 addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(172, 16, 0, 0, 12), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 192.168/16 addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(192, 168, 0, 0, 16), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 127/8 loopback addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(127, 0, 0, 0, 8), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 169.254/16 link-local addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(169, 254, 0, 0, 16), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 100.64/10 CGNAT addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(100, 64, 0, 0, 10), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 224/4 multicast addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(224, 0, 0, 0, 4), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 0/8 this-network addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(0, 0, 0, 0, 8), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects IPv4-mapped loopback in ::ffff:hex form", () => {
    // Generate ::ffff:<hex16>:<hex16> where the IPv4 is in 127/8
    fc.assert(
      fc.property(
        ipv4InRange(127, 0, 0, 0, 8).map((dotted) => {
          const parts = dotted.split(".").map(Number);
          const hi = ((parts[0]! << 8) | parts[1]!).toString(16).padStart(4, "0");
          const lo = ((parts[2]! << 8) | parts[3]!).toString(16).padStart(4, "0");
          return `::ffff:${hi}:${lo}`;
        }),
        (ip) => !checkIp(ip),
      ),
      { numRuns: 200 },
    );
  });

  it("rejects IPv4-mapped private (10/8) in ::ffff:decimal form", () => {
    fc.assert(
      fc.property(
        ipv4InRange(10, 0, 0, 0, 8).map((dotted) => `::ffff:${dotted}`),
        (ip) => !checkIp(ip),
      ),
      { numRuns: 200 },
    );
  });

  it("accepts a sample of public routable IPv4 addresses", () => {
    // 1.0.0.0/8 through 9.x, 11.x-100.63, 101-172.15, 172.32-192.167, 192.169-223.x
    // For simplicity generate in 1.0.0.0/8 range (all public)
    fc.assert(
      fc.property(ipv4InRange(1, 0, 0, 0, 8), (ip) => checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("accepts 8.8.0.0/16 (Google DNS range)", () => {
    fc.assert(
      fc.property(ipv4InRange(8, 8, 0, 0, 16), (ip) => checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects all 240/4 reserved addresses", () => {
    fc.assert(
      fc.property(ipv4InRange(240, 0, 0, 0, 4), (ip) => !checkIp(ip)),
      { numRuns: 200 },
    );
  });

  it("rejects IPv4-mapped 240/4 addresses (::ffff:240.x.x.x)", () => {
    fc.assert(
      fc.property(
        ipv4InRange(240, 0, 0, 0, 4).map((dotted) => `::ffff:${dotted}`),
        (ip) => !checkIp(ip),
      ),
      { numRuns: 200 },
    );
  });

  it("rejects all 64:ff9b::/96 NAT64 addresses", () => {
    // Generate lower 32 bits (the embedded IPv4) as random values
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0xffffffff }).map((n) => {
          const a = (n >>> 24) & 0xff;
          const b = (n >>> 16) & 0xff;
          const c = (n >>> 8) & 0xff;
          const d = n & 0xff;
          const hi = ((a << 8) | b).toString(16).padStart(4, "0");
          const lo = ((c << 8) | d).toString(16).padStart(4, "0");
          return `64:ff9b::${hi}:${lo}`;
        }),
        (ip) => !checkIp(ip),
      ),
      { numRuns: 200 },
    );
  });

  it("rejects all 2002::/16 (6to4) addresses", () => {
    // Generate 112 host bits as two 32-bit halves
    fc.assert(
      fc.property(
        fc.tuple(
          fc.integer({ min: 0, max: 0xffffffff }),
          fc.integer({ min: 0, max: 0xffffffff }),
        ).map(([hi, lo]) => {
          const toHex = (n: number) =>
            [n >>> 16, n & 0xffff]
              .map((x) => x.toString(16).padStart(4, "0"))
              .join(":");
          return `2002:${toHex(hi)}:${toHex(lo)}`;
        }),
        (ip) => !checkIp(ip),
      ),
      { numRuns: 200 },
    );
  });
});

// ── guardedFetch — scheme check ───────────────────────────────────────────────

describe("guardedFetch — scheme rejection", () => {
  it("throws on ftp:// scheme", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["1.1.1.1"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("ftp://example.com/file", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });

  it("throws on file:// scheme", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["1.1.1.1"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("file:///etc/passwd", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });
});

// ── guardedFetch — reserved-name check ───────────────────────────────────────

describe("guardedFetch — reserved-name rejection", () => {
  it("throws on localhost", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["127.0.0.1"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://localhost/api", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });

  it("throws on example.com", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://example.com/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });

  it("throws on foo.test", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://foo.test/page", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });

  it("throws on foo.invalid", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://foo.invalid/page", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });

  it("throws on foo.localhost", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://foo.localhost/page", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow();
  });
});

// ── guardedFetch — SSRF rejection on resolved IP ─────────────────────────────

describe("guardedFetch — SSRF rejection on resolved IP", () => {
  it("throws when hostname resolves to 127.0.0.1", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["127.0.0.1"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://evil.example.org/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow(/ssrf/i);
  });

  it("throws when hostname resolves to 169.254.169.254", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({
      status: "ok",
      addresses: ["169.254.169.254"],
    });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://metadata.internal/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow(/ssrf/i);
  });

  it("throws when hostname resolves to 10.0.0.1", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["10.0.0.1"] });
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://internal.example.org/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow(/ssrf/i);
  });
});

// ── guardedFetch — IP literal shortcut ───────────────────────────────────────

describe("guardedFetch — IP literal shortcut (no DNS)", () => {
  it("throws for http://127.0.0.1/ without calling DNS", async () => {
    const scheduler = makePassthroughScheduler();
    // DNS resolver that throws if called — we expect it NOT to be called
    const dns = {
      async resolve(hostname: string) {
        throw new Error(`DNS should not be called for IP literal ${hostname}`);
      },
      async resolveNs() {
        return [];
      },
    };
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://127.0.0.1/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow(/ssrf/i);
  });

  it("throws for http://[::1]/ without calling DNS", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = {
      async resolve(hostname: string) {
        throw new Error(`DNS should not be called for IP literal ${hostname}`);
      },
      async resolveNs() {
        return [];
      },
    };
    const http = makeMockHttpClient([]);
    await expect(
      guardedFetch("http://[::1]/", { method: "GET", redirect: "manual" }, { http, dns }, scheduler),
    ).rejects.toThrow(/ssrf/i);
  });

  it("allows http://1.1.1.1/ (public IP literal) without calling DNS", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = {
      async resolve(hostname: string) {
        throw new Error(`DNS should not be called for IP literal ${hostname}`);
      },
      async resolveNs() {
        return [];
      },
    };
    const http = makeMockHttpClient([{ status: 200, body: "ok" }]);
    const result = await guardedFetch(
      "http://1.1.1.1/",
      { method: "GET", redirect: "manual" },
      { http, dns },
      scheduler,
    );
    expect(result.response.status).toBe(200);
  });
});

// ── guardedFetch — happy path ─────────────────────────────────────────────────

describe("guardedFetch — happy path", () => {
  it("fetches a public URL and returns response + empty redirect chain", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] });
    const http = makeMockHttpClient([{ status: 200, body: "hello" }]);
    const result = await guardedFetch(
      "https://docs.example.org/guide",
      { method: "GET", redirect: "manual" },
      { http, dns },
      scheduler,
    );
    expect(result.response.status).toBe(200);
    expect(result.redirectChain).toEqual([]);
  });

  it("follows a redirect and records the chain with status", async () => {
    const scheduler = makePassthroughScheduler();
    // DNS resolves for both hops
    const dns = {
      async resolve(_host: string) {
        return { status: "ok" as const, addresses: ["93.184.216.34"] };
      },
      async resolveNs() {
        return [];
      },
    };
    const http = makeMockHttpClient([
      {
        status: 301,
        headers: { location: "https://docs.example.org/new-guide" },
        body: "",
      },
      { status: 200, body: "new page" },
    ]);
    const result = await guardedFetch(
      "https://docs.example.org/old-guide",
      { method: "GET", redirect: "manual" },
      { http, dns },
      scheduler,
    );
    expect(result.response.status).toBe(200);
    expect(result.redirectChain).toEqual([
      { url: "https://docs.example.org/old-guide", status: 301 },
    ]);
  });
});

// ── Review-focus: redirect to 169.254.169.254 on hop 3 is refused ────────────

describe("guardedFetch — review-focus: redirect to metadata IP rejected mid-hop", () => {
  it("refuses a redirect that leads to 169.254.169.254 on hop 3", async () => {
    const scheduler = makePassthroughScheduler();
    // Hop 1: public → public (301)
    // Hop 2: public → public (301)
    // Hop 3: target resolves to 169.254.169.254 → guard must fire
    let resolveCall = 0;
    const dns = {
      async resolve(_host: string) {
        resolveCall++;
        if (resolveCall <= 2) {
          // First two hops: safe IPs
          return { status: "ok" as const, addresses: ["93.184.216.34"] };
        }
        // Third hop: metadata endpoint
        return { status: "ok" as const, addresses: ["169.254.169.254"] };
      },
      async resolveNs() {
        return [];
      },
    };
    const http = makeMockHttpClient([
      {
        status: 301,
        headers: { location: "https://hop2.example.org/" },
        body: "",
      },
      {
        status: 301,
        headers: { location: "https://hop3.internal/" },
        body: "",
      },
      // hop 3 HTTP call should never happen — guard rejects before connect
    ]);
    await expect(
      guardedFetch(
        "https://start.example.org/",
        { method: "GET", redirect: "manual" },
        { http, dns },
        scheduler,
      ),
    ).rejects.toThrow(/ssrf/i);
  });
});

// ── guardedFetch — max hops enforcement ──────────────────────────────────────

describe("guardedFetch — max hops enforcement", () => {
  it("throws after 10 redirect hops", async () => {
    const scheduler = makePassthroughScheduler();
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] });
    // Build 11 redirect responses (hops 0-10 — the 11th hop exceeds the limit)
    const redirectResponses = Array.from({ length: 11 }, (_, i) => ({
      status: 301,
      headers: { location: `https://docs.example.org/hop${i + 1}` },
      body: "",
    }));
    const http = makeMockHttpClient(redirectResponses);
    await expect(
      guardedFetch(
        "https://docs.example.org/hop0",
        { method: "GET", redirect: "manual" },
        { http, dns },
        scheduler,
      ),
    ).rejects.toThrow(/hop/i);
  });
});
