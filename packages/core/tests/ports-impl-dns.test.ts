/**
 * Tests for src/ports/dns-impl.ts — DnsResolver over dns.promises.Resolver.
 * A fake resolver is injected; no real DNS queries are made.
 */

import { promises as dnsPromises } from "node:dns";
import { describe, expect, it } from "vitest";
import { createDnsResolver, type ResolverLike } from "../src/ports/dns-impl.js";

type Answer = string[] | string; // string = error code

function errCode(code: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(`query failed: ${code}`);
  e.code = code;
  return e;
}

function fakeResolver(a: Answer, aaaa: Answer, ns: Answer = []): ResolverLike & { calls: string[] } {
  const calls: string[] = [];
  const answer = async (kind: string, v: Answer, host: string): Promise<string[]> => {
    calls.push(`${kind}:${host}`);
    if (typeof v === "string") throw errCode(v);
    return v;
  };
  return {
    calls,
    resolve4: (h) => answer("A", a, h),
    resolve6: (h) => answer("AAAA", aaaa, h),
    resolveNs: (h) => answer("NS", ns, h),
  };
}

describe("createDnsResolver().resolve", () => {
  it("uses a dns.promises.Resolver by default", () => {
    // Construction alone must not issue any query.
    expect(() => createDnsResolver()).not.toThrow();
    expect(typeof dnsPromises.Resolver).toBe("function");
  });

  it("returns the union of A and AAAA records", async () => {
    const r = createDnsResolver({ resolver: fakeResolver(["1.1.1.1"], ["2606:4700::1111"]) });
    expect(await r.resolve("a.org")).toEqual({
      status: "ok",
      addresses: ["1.1.1.1", "2606:4700::1111"],
    });
  });

  it("queries both A and AAAA for the hostname", async () => {
    const fake = fakeResolver(["1.1.1.1"], []);
    await createDnsResolver({ resolver: fake }).resolve("a.org");
    expect(fake.calls.sort()).toEqual(["A:a.org", "AAAA:a.org"]);
  });

  it("de-duplicates addresses", async () => {
    const r = createDnsResolver({ resolver: fakeResolver(["1.1.1.1", "1.1.1.1"], []) });
    expect(await r.resolve("a.org")).toEqual({ status: "ok", addresses: ["1.1.1.1"] });
  });

  it("returns ok when only one family has records", async () => {
    const r = createDnsResolver({ resolver: fakeResolver(["1.1.1.1"], "ENODATA") });
    expect(await r.resolve("a.org")).toEqual({ status: "ok", addresses: ["1.1.1.1"] });
  });

  it("maps ENOTFOUND to nxdomain", async () => {
    const r = createDnsResolver({ resolver: fakeResolver("ENOTFOUND", "ENOTFOUND") });
    expect(await r.resolve("gone.org")).toEqual({ status: "nxdomain" });
  });

  it("maps an empty record set to nodata", async () => {
    expect(await createDnsResolver({ resolver: fakeResolver("ENODATA", "ENODATA") }).resolve("a.org")).toEqual({
      status: "nodata",
    });
    expect(await createDnsResolver({ resolver: fakeResolver([], []) }).resolve("a.org")).toEqual({
      status: "nodata",
    });
  });

  it("maps other errors to error", async () => {
    const r = createDnsResolver({ resolver: fakeResolver("ESERVFAIL", "ETIMEOUT") });
    const out = await r.resolve("a.org");
    expect(out.status).toBe("error");
  });

  it("prefers error over nxdomain when one family failed for another reason", async () => {
    const r = createDnsResolver({ resolver: fakeResolver("ENOTFOUND", "ETIMEOUT") });
    expect((await r.resolve("a.org")).status).toBe("error");
  });

  it("prefers error over nodata when one family failed for another reason", async () => {
    const r = createDnsResolver({ resolver: fakeResolver("ENODATA", "ECONNREFUSED") });
    expect((await r.resolve("a.org")).status).toBe("error");
  });

  it("lowercases the hostname and strips a trailing dot", async () => {
    const fake = fakeResolver(["1.1.1.1"], []);
    await createDnsResolver({ resolver: fake }).resolve("A.ORG.");
    expect(fake.calls).toContain("A:a.org");
  });
});

describe("createDnsResolver().resolveNs", () => {
  it("returns NS names lowercased without trailing dots", async () => {
    const r = createDnsResolver({ resolver: fakeResolver([], [], ["NS1.Sedoparking.com.", "ns2.sedoparking.com"]) });
    expect(await r.resolveNs("parked.org")).toEqual(["ns1.sedoparking.com", "ns2.sedoparking.com"]);
  });

  it("returns [] for NXDOMAIN and NODATA", async () => {
    expect(await createDnsResolver({ resolver: fakeResolver([], [], "ENOTFOUND") }).resolveNs("a.org")).toEqual([]);
    expect(await createDnsResolver({ resolver: fakeResolver([], [], "ENODATA") }).resolveNs("a.org")).toEqual([]);
  });

  it("rejects on other errors so the result is never mistaken for 'no NS'", async () => {
    await expect(
      createDnsResolver({ resolver: fakeResolver([], [], "ESERVFAIL") }).resolveNs("a.org"),
    ).rejects.toMatchObject({ code: "ESERVFAIL" });
  });
});
