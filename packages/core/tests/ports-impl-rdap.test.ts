/**
 * Tests for src/ports/rdap-impl.ts — RdapClient via guardedFetch.
 * HTTP and DNS are in-memory fakes; nothing touches the network.
 */

import { describe, expect, it } from "vitest";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../src/ports/http.js";
import { IANA_RDAP_BOOTSTRAP_URL, createRdapClient } from "../src/ports/rdap-impl.js";

interface Canned {
  status: number;
  body?: string;
  headers?: Record<string, string>;
  error?: Error;
}

function recordingHttp(routes: Record<string, Canned | Canned[]>): HttpClient & {
  calls: Array<{ url: string; options: HttpRequestOptions }>;
} {
  const calls: Array<{ url: string; options: HttpRequestOptions }> = [];
  const queues = new Map<string, Canned[]>(
    Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]),
  );
  return {
    calls,
    async fetch(url, options): Promise<HttpResponse> {
      calls.push({ url, options });
      const q = queues.get(url);
      const c = q && q.length > 1 ? q.shift() : q?.[0];
      if (!c) throw new Error(`unexpected fetch ${url}`);
      if (c.error) throw c.error;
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

function dnsMap(map: Record<string, DnsResult>): DnsResolver {
  return {
    async resolve(h) {
      return map[h] ?? { status: "ok", addresses: ["93.184.216.34"] };
    },
    async resolveNs() {
      return [];
    },
  };
}

const BOOTSTRAP = JSON.stringify({
  version: "1.0",
  services: [
    [["com", "net"], ["https://rdap.verisign.com/com/v1/"]],
    [["org"], ["https://rdap.publicinterestregistry.org/rdap"]],
  ],
});

const REGISTERED = JSON.stringify({
  objectClassName: "domain",
  ldhName: "A.COM",
  events: [
    { eventAction: "registration", eventDate: "1997-09-15T04:00:00Z" },
    { eventAction: "expiration", eventDate: "2028-09-14T04:00:00Z" },
    { eventAction: "last changed", eventDate: "2019-09-09T15:39:04Z" },
  ],
  nameservers: [{ ldhName: "NS1.A.COM" }, { ldhName: "ns2.a.com." }],
});

describe("createRdapClient", () => {
  it("fetches the IANA bootstrap, then GET <server>/domain/<etld1>", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 200, body: REGISTERED },
    });
    const client = createRdapClient({ http, dns: dnsMap({}) });
    const out = await client.lookup("a.com");
    expect(out).toEqual({
      status: "registered",
      registrationDate: new Date("1997-09-15T04:00:00Z"),
      expirationDate: new Date("2028-09-14T04:00:00Z"),
      nameservers: ["ns1.a.com", "ns2.a.com"],
    });
    expect(http.calls.map((c) => c.url)).toEqual([
      IANA_RDAP_BOOTSTRAP_URL,
      "https://rdap.verisign.com/com/v1/domain/a.com",
    ]);
  });

  it("joins a server URL without a trailing slash correctly", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.publicinterestregistry.org/rdap/domain/a.org": { status: 404 },
    });
    expect(await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.org")).toEqual({ status: "notFound" });
  });

  it("routes every request through guardedFetch (SSRF guard, approved IPs)", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 200, body: REGISTERED },
    });
    await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com");
    for (const c of http.calls) {
      expect(c.options.approvedIps).toEqual(["93.184.216.34"]);
      expect(c.options.redirect).toBe("manual");
      expect(c.options.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("returns error (never notFound) when the RDAP server resolves to a blocked IP", async () => {
    const http = recordingHttp({ [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP } });
    const dns = dnsMap({ "rdap.verisign.com": { status: "ok", addresses: ["10.0.0.5"] } });
    const out = await createRdapClient({ http, dns }).lookup("a.com");
    expect(out.status).toBe("error");
    expect(http.calls.map((c) => c.url)).toEqual([IANA_RDAP_BOOTSTRAP_URL]);
  });

  it("follows a redirect through the guard", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": {
        status: 302,
        headers: { location: "https://rdap.registrar.example-reg.net/domain/a.com" },
      },
      "https://rdap.registrar.example-reg.net/domain/a.com": { status: 200, body: REGISTERED },
    });
    const out = await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com");
    expect(out.status).toBe("registered");
  });

  it("maps an authoritative 404 to notFound", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/free.com": { status: 404 },
    });
    expect(await createRdapClient({ http, dns: dnsMap({}) }).lookup("free.com")).toEqual({ status: "notFound" });
  });

  it("maps a TLD missing from the bootstrap to unsupportedTld without a domain query", async () => {
    const http = recordingHttp({ [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP } });
    expect(await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.zz")).toEqual({ status: "unsupportedTld" });
    expect(http.calls).toHaveLength(1);
  });

  it.each([429, 500, 503])("maps HTTP %i to error", async (status) => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status },
    });
    const out = await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com");
    expect(out.status).toBe("error");
  });

  it("maps a timeout to error", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError", code: "ETIMEDOUT" });
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 0, error: timeout },
    });
    const out = await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com");
    expect(out).toMatchObject({ status: "error" });
  });

  it("maps a bootstrap failure to error, not unsupportedTld, and retries the bootstrap next time", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: [{ status: 503 }, { status: 200, body: BOOTSTRAP }],
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 404 },
    });
    const client = createRdapClient({ http, dns: dnsMap({}) });
    expect((await client.lookup("a.com")).status).toBe("error");
    expect(await client.lookup("a.com")).toEqual({ status: "notFound" });
  });

  it("fetches the bootstrap only once per client", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 404 },
      "https://rdap.verisign.com/com/v1/domain/b.com": { status: 404 },
    });
    const client = createRdapClient({ http, dns: dnsMap({}) });
    await Promise.all([client.lookup("a.com"), client.lookup("b.com")]);
    expect(http.calls.filter((c) => c.url === IANA_RDAP_BOOTSTRAP_URL)).toHaveLength(1);
  });

  it("maps invalid JSON in a 200 response to error", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 200, body: "<html>" },
    });
    expect((await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com")).status).toBe("error");
  });

  it("returns null dates when events are missing", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/a.com": { status: 200, body: JSON.stringify({ ldhName: "a.com" }) },
    });
    expect(await createRdapClient({ http, dns: dnsMap({}) }).lookup("a.com")).toEqual({
      status: "registered",
      registrationDate: null,
      expirationDate: null,
      nameservers: [],
    });
  });

  it("lowercases the domain and encodes it into the path", async () => {
    const http = recordingHttp({
      [IANA_RDAP_BOOTSTRAP_URL]: { status: 200, body: BOOTSTRAP },
      "https://rdap.verisign.com/com/v1/domain/xn--bcher-kva.com": { status: 404 },
    });
    expect(await createRdapClient({ http, dns: dnsMap({}) }).lookup("XN--BCHER-KVA.COM")).toEqual({
      status: "notFound",
    });
  });
});
