/**
 * Tests for src/check/dns-rdap.ts: DNS resolution step and the NXDOMAIN → RDAP branch.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  checkDns,
  icannRegistrableDomain,
  rdapBranch,
  registrableDomain,
} from "../src/check/dns-rdap.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import type { RdapClient, RdapResult } from "../src/ports/rdap.js";

function dnsStub(result: DnsResult | Error) {
  const calls: string[] = [];
  const dns: DnsResolver = {
    async resolve(hostname) {
      calls.push(hostname);
      if (result instanceof Error) throw result;
      return result;
    },
    async resolveNs() {
      return [];
    },
  };
  return { dns, calls };
}

function rdapStub(result: RdapResult | Error) {
  const calls: string[] = [];
  const rdap: RdapClient = {
    async lookup(domain) {
      calls.push(domain);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { rdap, calls };
}

const registered = (date: Date | null): RdapResult => ({
  status: "registered",
  registrationDate: date,
  expirationDate: null,
  nameservers: [],
});

const SKIPPED = { verdict: "unknown", reasonCode: "skipped", confidence: 0 };

describe("registrableDomain", () => {
  it.each([
    ["docs.acme.dev", "acme.dev"],
    ["WWW.Acme.CO.UK", "acme.co.uk"],
    ["alice.github.io", "alice.github.io"],
    ["acme.dev.", "acme.dev"],
    ["93.184.216.34", "93.184.216.34"],
    ["[2606:2800:220:1::]", "2606:2800:220:1::"],
  ])("%s -> %s", (host, expected) => {
    expect(registrableDomain(host)).toBe(expected);
  });
});

describe("icannRegistrableDomain", () => {
  it.each([
    ["docs.acme.dev", "acme.dev"],
    ["WWW.Acme.CO.UK", "acme.co.uk"],
    ["foo.herokuapp.com", "herokuapp.com"],
    ["alice.github.io", "github.io"],
    ["docs.alice.github.io", "github.io"],
    ["acme.dev.", "acme.dev"],
    ["93.184.216.34", "93.184.216.34"],
    ["[2606:2800:220:1::]", "2606:2800:220:1::"],
  ])("%s -> %s", (host, expected) => {
    expect(icannRegistrableDomain(host)).toBe(expected);
  });
});

describe("checkDns: resolved", () => {
  it("public addresses -> resolved with approved addresses, no RDAP call", async () => {
    const d = dnsStub({ status: "ok", addresses: ["93.184.216.34", "2606:2800:220:1::"] });
    const r = rdapStub(registered(null));
    const out = await checkDns("docs.acme.dev", { dns: d.dns, rdap: r.rdap });
    expect(out).toEqual({
      kind: "resolved",
      addresses: ["93.184.216.34", "2606:2800:220:1::"],
      evidence: { dnsResult: "resolved" },
    });
    expect(r.calls).toEqual([]);
  });

  it("any blocked address -> unknown/skipped with ssrfRejected", async () => {
    const d = dnsStub({ status: "ok", addresses: ["93.184.216.34", "10.0.0.5"] });
    const out = await checkDns("docs.acme.dev", { dns: d.dns, rdap: rdapStub(registered(null)).rdap });
    expect(out).toEqual({
      kind: "final",
      candidate: SKIPPED,
      evidence: { dnsResult: "resolved", ssrfRejected: true },
    });
  });

  it("empty address list -> unknown/skipped", async () => {
    const d = dnsStub({ status: "ok", addresses: [] });
    const out = await checkDns("docs.acme.dev", { dns: d.dns, rdap: rdapStub(registered(null)).rdap });
    expect(out.kind).toBe("final");
    if (out.kind === "final") expect(out.candidate).toEqual(SKIPPED);
  });

  it("public IP literal skips DNS", async () => {
    const d = dnsStub({ status: "error", message: "should not be called" });
    const out = await checkDns("93.184.216.34", { dns: d.dns, rdap: rdapStub(registered(null)).rdap });
    expect(out).toMatchObject({ kind: "resolved", addresses: ["93.184.216.34"] });
    expect(d.calls).toEqual([]);
  });

  it.each(["127.0.0.1", "169.254.169.254", "[::1]", "[::ffff:7f00:1]"])(
    "blocked IP literal %s -> unknown/skipped with ssrfRejected, no DNS",
    async (host) => {
      const d = dnsStub({ status: "ok", addresses: ["93.184.216.34"] });
      const out = await checkDns(host, { dns: d.dns, rdap: rdapStub(registered(null)).rdap });
      expect(out).toEqual({ kind: "final", candidate: SKIPPED, evidence: { ssrfRejected: true } });
      expect(d.calls).toEqual([]);
    },
  );
});

describe("checkDns: error and nodata stop before RDAP", () => {
  it.each<DnsResult | Error>([
    { status: "error", message: "SERVFAIL" },
    { status: "nodata" },
    new Error("resolver crashed"),
  ])("%o -> unknown/skipped, RDAP not called", async (result) => {
    const d = dnsStub(result);
    const r = rdapStub({ status: "notFound" });
    const out = await checkDns("docs.acme.dev", { dns: d.dns, rdap: r.rdap });
    expect(out).toEqual({ kind: "final", candidate: SKIPPED, evidence: {} });
    expect(r.calls).toEqual([]);
  });
});

describe("checkDns: NXDOMAIN → RDAP branch", () => {
  const nx = () => dnsStub({ status: "nxdomain" });

  it("RDAP notFound -> vampire/domain-available 0.95, queried by eTLD+1", async () => {
    const r = rdapStub({ status: "notFound" });
    const out = await checkDns("docs.acme.dev", { dns: nx().dns, rdap: r.rdap });
    expect(out).toEqual({
      kind: "final",
      candidate: { verdict: "vampire", reasonCode: "domain-available", confidence: 0.95 },
      evidence: { dnsResult: "nxdomain" },
    });
    expect(r.calls).toEqual(["acme.dev"]);
  });

  it("RDAP registered -> ghost/dns-nxdomain 0.95 with registration date in evidence", async () => {
    const date = new Date("2015-03-01T00:00:00Z");
    const out = await checkDns("docs.acme.dev", { dns: nx().dns, rdap: rdapStub(registered(date)).rdap });
    expect(out).toEqual({
      kind: "final",
      candidate: { verdict: "ghost", reasonCode: "dns-nxdomain", confidence: 0.95 },
      evidence: { dnsResult: "nxdomain", rdapRegistrationDate: date },
    });
  });

  it("RDAP registered with null date -> ghost/dns-nxdomain, no date in evidence", async () => {
    const out = await checkDns("docs.acme.dev", { dns: nx().dns, rdap: rdapStub(registered(null)).rdap });
    expect(out).toEqual({
      kind: "final",
      candidate: { verdict: "ghost", reasonCode: "dns-nxdomain", confidence: 0.95 },
      evidence: { dnsResult: "nxdomain" },
    });
  });

  it.each<RdapResult | Error>([
    { status: "unsupportedTld" },
    { status: "error", message: "429" },
    new Error("network down"),
  ])("RDAP %o -> unknown/skipped", async (result) => {
    const out = await checkDns("docs.acme.dev", { dns: nx().dns, rdap: rdapStub(result).rdap });
    expect(out).toEqual({ kind: "final", candidate: SKIPPED, evidence: { dnsResult: "nxdomain" } });
  });

  it.each([
    ["foo.herokuapp.com", "herokuapp.com"],
    ["alice.github.io", "github.io"],
  ])(
    "NXDOMAIN on private-suffix host %s queries RDAP for the ICANN domain %s",
    async (host, etld1) => {
      const r = rdapStub(registered(new Date("2008-01-01T00:00:00Z")));
      const out = await checkDns(host, { dns: nx().dns, rdap: r.rdap });
      expect(r.calls).toEqual([etld1]);
      expect(out.kind === "final" && out.candidate).toEqual({
        verdict: "ghost",
        reasonCode: "dns-nxdomain",
        confidence: 0.95,
      });
    },
  );

  it("rdapBranch can be called directly", async () => {
    const out = await rdapBranch("shop.acme.co.uk", rdapStub({ status: "notFound" }).rdap);
    expect(out.candidate.reasonCode).toBe("domain-available");
  });
});

describe("property: DNS or RDAP uncertainty never yields ghost or vampire", () => {
  const uncertainDns = fc.constantFrom<DnsResult>(
    { status: "error", message: "x" },
    { status: "nodata" },
  );
  const anyRdap = fc.constantFrom<RdapResult>(
    { status: "notFound" },
    registered(new Date("2020-01-01T00:00:00Z")),
    { status: "unsupportedTld" },
    { status: "error", message: "x" },
  );

  it("DNS error/nodata is always unknown/skipped whatever RDAP says", async () => {
    await fc.assert(
      fc.asyncProperty(uncertainDns, anyRdap, async (dnsResult, rdapResult) => {
        const out = await checkDns("docs.acme.dev", {
          dns: dnsStub(dnsResult).dns,
          rdap: rdapStub(rdapResult).rdap,
        });
        expect(out.kind === "final" && out.candidate).toEqual(SKIPPED);
      }),
    );
  });

  it("NXDOMAIN with RDAP unsupportedTld/error is always unknown/skipped", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<RdapResult>({ status: "unsupportedTld" }, { status: "error", message: "x" }),
        async (rdapResult) => {
          const out = await checkDns("docs.acme.dev", {
            dns: dnsStub({ status: "nxdomain" }).dns,
            rdap: rdapStub(rdapResult).rdap,
          });
          expect(out.kind === "final" && out.candidate).toEqual(SKIPPED);
        },
      ),
    );
  });
});
