/**
 * observePage (src/lock/observe.ts) and the lock reference
 * (src/lock/reference.ts). HTTP runs through the production client on an
 * undici MockAgent; nothing reaches the live network.
 */

import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryCache } from "../src/cache/index.js";
import { observePage } from "../src/lock/observe.js";
import { createLockReference } from "../src/lock/reference.js";
import { estimateJaccard, sketchText } from "../src/lock/minhash.js";
import type { LockEntry } from "../src/lock/types.js";
import { createHttpClient } from "../src/ports/http-impl.js";
import type { DnsResolver } from "../src/ports/dns.js";
import type { HttpClient } from "../src/ports/http.js";
import type { Ports } from "../src/ports/index.js";
import { makeMockBlameProvider, makeMockGitHubClient } from "../src/ports/mocks/index.js";
import {
  RateLimitedError,
  type CdxCapture,
  type CdxQueryOptions,
  type WaybackClient,
} from "../src/ports/wayback.js";
import { Scheduler } from "../src/scheduler/index.js";
import { extractMainText } from "../src/seance/readability.js";

const ORIGIN = "https://docs.acme.dev";
const GUIDE = `${ORIGIN}/guide`;
const WORDS = Array.from({ length: 80 }, (_, i) => `secretword${i}`).join(" ");
const PAGE = `<!doctype html><html><head><title>Install \u202Eguide\u202C\n  now</title></head><body><main><h1>Install</h1><p>${WORDS}</p></main></body></html>`;

let agent: MockAgent;
let requests: string[];
let cdxCalls: Array<{ url: string; options: CdxQueryOptions }>;

function dns(): DnsResolver {
  return {
    async resolve(hostname) {
      return hostname === "blocked.acme.dev"
        ? { status: "ok", addresses: ["10.0.0.7"] }
        : { status: "ok", addresses: ["93.184.216.34"] };
    },
    async resolveNs() {
      return [];
    },
  };
}

function wayback(cdx: (url: string, o: CdxQueryOptions) => Promise<CdxCapture[]>): WaybackClient {
  return {
    async cdxQuery(url, options) {
      cdxCalls.push({ url, options });
      return cdx(url, options);
    },
    async fetchCapture() {
      throw new Error("no capture fetch expected");
    },
  };
}

function ports(
  cdx: (url: string, o: CdxQueryOptions) => Promise<CdxCapture[]> = async () => [],
): Ports {
  const inner = createHttpClient({ dispatcher: agent });
  const http: HttpClient = {
    fetch(url, options) {
      requests.push(`${options.method} ${url}`);
      return inner.fetch(url, options);
    },
  };
  return {
    http,
    dns: dns(),
    rdap: { lookup: async () => ({ status: "unsupportedTld" }) },
    wayback: wayback(cdx),
    github: makeMockGitHubClient({}),
    blame: makeMockBlameProvider(null),
  };
}

function runtime() {
  return { cache: new InMemoryCache(), scheduler: new Scheduler() };
}

const html = { headers: { "content-type": "text/html; charset=utf-8" } };

/** The soft-404 probe asks for a random sibling path; answer it with 404. */
function probe404(): void {
  agent
    .get(ORIGIN)
    .intercept({
      path: (p: string) => p !== "/guide" && p !== "/plain" && p !== "/old",
      method: "GET",
    })
    .reply(404, "not found", { headers: { "content-type": "text/plain" } })
    .persist();
}

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  requests = [];
  cdxCalls = [];
});

afterEach(async () => {
  await agent.close();
});

describe("observePage", () => {
  it("fingerprints a 200 HTML page and keeps a sanitised title, with one page fetch", async () => {
    agent.get(ORIGIN).intercept({ path: "/guide", method: "GET" }).reply(200, PAGE, html);
    probe404();
    const linkedAt = new Date("2021-03-04T10:22:31.000Z");
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt }, ports(), runtime(), {
      archive: false,
      timeoutMs: 5_000,
    });

    expect(obs.ok).toBe(true);
    expect(obs.title).toBe("Install guide now");
    expect(obs.finalUrl).toBe(GUIDE);
    expect(obs.linkedAt).toBe(linkedAt);
    expect(obs.snapshot).toBe("not-queried");
    expect(obs.fingerprint).not.toBeNull();
    expect(estimateJaccard(obs.fingerprint!, sketchText(extractMainText(PAGE)))).toBe(1);
    expect(requests.filter((r) => r === `GET ${GUIDE}`)).toHaveLength(1);
    expect(cdxCalls).toEqual([]);

    // No page text is written anywhere: not in the observation, not in a request.
    expect(JSON.stringify(obs)).not.toContain("secretword");
    expect(requests.join("\n")).not.toContain("secretword");
  });

  it("fingerprints a text/plain page with a null title", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/plain", method: "GET" })
      .reply(200, WORDS, { headers: { "content-type": "text/plain" } })
      .persist();
    const obs = await observePage(
      { canonicalUrl: `${ORIGIN}/plain`, linkedAt: null },
      ports(),
      runtime(),
      { archive: false, timeoutMs: 5_000 },
    );
    expect(obs.ok).toBe(true);
    expect(obs.title).toBeNull();
    expect(obs.fingerprint!.shingleCount).toBeGreaterThan(0);
  });

  it("drops query parameters a redirect added to the final URL", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/old", method: "GET" })
      .reply(301, "", { headers: { location: `${ORIGIN}/guide?session=s3cr3t` } });
    agent
      .get(ORIGIN)
      .intercept({ path: "/guide?session=s3cr3t", method: "GET" })
      .reply(200, PAGE, html);
    probe404();
    const obs = await observePage(
      { canonicalUrl: `${ORIGIN}/old`, linkedAt: null },
      ports(),
      runtime(),
      { archive: false, timeoutMs: 5_000 },
    );
    expect(obs.ok).toBe(true);
    expect(obs.finalUrl).toBe(GUIDE);
    expect(JSON.stringify(obs)).not.toContain("s3cr3t");
  });

  it("gives nulls for 404, application/pdf and an SSRF-blocked host", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/gone", method: "GET" })
      .reply(404, "gone", html)
      .persist();
    agent
      .get(ORIGIN)
      .intercept({ path: "/doc.pdf", method: "GET" })
      .reply(200, "%PDF-1.4", { headers: { "content-type": "application/pdf" } })
      .persist();
    for (const url of [`${ORIGIN}/gone`, `${ORIGIN}/doc.pdf`, "https://blocked.acme.dev/x"]) {
      const obs = await observePage({ canonicalUrl: url, linkedAt: null }, ports(), runtime(), {
        archive: false,
        timeoutMs: 5_000,
      });
      expect(obs, url).toMatchObject({ ok: false, finalUrl: null, title: null, fingerprint: null });
    }
    expect(requests.some((r) => r.includes("blocked.acme.dev"))).toBe(false);
  });

  it("gives nulls for a 403 bot wall", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/walled", method: "GET" })
      .reply(403, "denied", html)
      .persist();
    const obs = await observePage(
      { canonicalUrl: `${ORIGIN}/walled`, linkedAt: null },
      ports(),
      runtime(),
      { archive: false, timeoutMs: 5_000 },
    );
    expect(obs).toMatchObject({ ok: false, finalUrl: null, title: null, fingerprint: null });
  }, 15_000);

  it("asks CDX for the 200 capture closest to linkedAt, or the newest", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/gone", method: "GET" })
      .reply(404, "gone", html)
      .persist();
    const capture: CdxCapture = { timestamp: "20210305080012", status: 200, url: `${ORIGIN}/gone` };
    const p = ports(async () => [capture]);
    const linkedAt = new Date("2021-03-04T10:22:31.000Z");
    const a = await observePage({ canonicalUrl: `${ORIGIN}/gone`, linkedAt }, p, runtime(), {
      archive: true,
      timeoutMs: 5_000,
    });
    const b = await observePage({ canonicalUrl: `${ORIGIN}/gone`, linkedAt: null }, p, runtime(), {
      archive: true,
      timeoutMs: 5_000,
    });
    expect(a.snapshot).toEqual({
      timestamp: "20210305080012",
      url: `https://web.archive.org/web/20210305080012/${ORIGIN}/gone`,
    });
    expect(b.snapshot).toEqual(a.snapshot);
    expect(cdxCalls.map((c) => c.options)).toEqual([
      { statusFilter: [200], nearDate: linkedAt, sort: "closest", limit: 1 },
      { statusFilter: [200], sort: "newest", limit: 1 },
    ]);
  });

  it("gives a null snapshot for no capture and 'not-queried' for a CDX error", async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: "/gone", method: "GET" })
      .reply(404, "gone", html)
      .persist();
    const none = await observePage(
      { canonicalUrl: `${ORIGIN}/gone`, linkedAt: null },
      ports(async () => []),
      runtime(),
      { archive: true, timeoutMs: 5_000 },
    );
    expect(none.snapshot).toBeNull();
    for (const err of [new RateLimitedError(5), new Error("CDX query failed: HTTP 503")]) {
      const obs = await observePage(
        { canonicalUrl: `${ORIGIN}/gone`, linkedAt: null },
        ports(async () => Promise.reject(err)),
        runtime(),
        {
          archive: true,
          timeoutMs: 5_000,
        },
      );
      expect(obs.snapshot).toBe("not-queried");
    }
  });
});

describe("observePage only trusts a page verified as the one linked", () => {
  const LINKED = new Date("2021-03-04T10:22:31.000Z");
  const OTHER_WORDS = Array.from({ length: 80 }, (_, i) => `otherword${i}`).join(" ");
  const NOW_PAGE = `<!doctype html><html><head><title>Shop</title></head><body><main><h1>Shop</h1><p>${OTHER_WORDS}</p></main></body></html>`;
  const capture: CdxCapture = { timestamp: "20210305080012", status: 200, url: GUIDE };

  /** Ports whose Wayback answers every CDX query with `capture` and returns `archiveBody`. */
  function archived(archiveBody: string, overrides: Partial<Ports> = {}): Ports {
    const p = ports(async () => [capture]);
    return {
      ...p,
      wayback: {
        cdxQuery: p.wayback.cdxQuery,
        async fetchCapture() {
          return { status: 200, headers: html.headers, body: archiveBody };
        },
      },
      ...overrides,
    };
  }

  function serve(body: string): void {
    agent.get(ORIGIN).intercept({ path: "/guide", method: "GET" }).reply(200, body, html).persist();
  }

  const reRegistered: Partial<Ports> = {
    rdap: {
      lookup: async () => ({
        status: "registered",
        registrationDate: new Date("2023-01-01T00:00:00Z"),
        expirationDate: null,
        nameservers: [],
      }),
    },
  };

  it("does not record a page that drifted since its link date, and says why", async () => {
    serve(NOW_PAGE);
    probe404();
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: LINKED }, archived(PAGE), runtime(), {
      archive: true,
      timeoutMs: 5_000,
    });
    expect(obs).toMatchObject({
      ok: false,
      notVerified: true,
      verdict: "zombie",
      reasonCode: "content-drift",
      finalUrl: null,
      title: null,
      fingerprint: null,
    });
    expect(obs.snapshot).toEqual({ timestamp: capture.timestamp, url: `https://web.archive.org/web/${capture.timestamp}/${GUIDE}` });
    expect(JSON.stringify(obs)).not.toContain("otherword");
  });

  it("records the same page when it matches its snapshot", async () => {
    serve(PAGE);
    probe404();
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: LINKED }, archived(PAGE), runtime(), {
      archive: true,
      timeoutMs: 5_000,
    });
    expect(obs).toMatchObject({ ok: true, verdict: "alive", reasonCode: "ok", title: "Install guide now" });
    expect(obs.notVerified).toBeFalsy();
    expect(obs.fingerprint).not.toBeNull();
  });

  it("with acceptContentDrift records a drifted page as it is now", async () => {
    serve(NOW_PAGE);
    probe404();
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: LINKED }, archived(PAGE), runtime(), {
      archive: true,
      timeoutMs: 5_000,
      acceptContentDrift: true,
    });
    expect(obs).toMatchObject({ ok: true, verdict: "zombie", reasonCode: "content-drift", title: "Shop" });
    expect(estimateJaccard(obs.fingerprint!, sketchText(extractMainText(NOW_PAGE)))).toBe(1);
  });

  it("without archive access the other checks decide, and no séance runs", async () => {
    serve(NOW_PAGE);
    probe404();
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: LINKED }, archived(PAGE), runtime(), {
      archive: false,
      timeoutMs: 5_000,
    });
    expect(obs).toMatchObject({ ok: true, verdict: "alive" });
    expect(cdxCalls).toEqual([]);
  });

  it("an archive failure does not block recording", async () => {
    serve(NOW_PAGE);
    probe404();
    for (const err of [new RateLimitedError(5), new Error("CDX query failed: HTTP 503")]) {
      cdxCalls = [];
      const p = ports(async () => Promise.reject(err));
      const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: LINKED }, p, runtime(), {
        archive: true,
        timeoutMs: 5_000,
      });
      expect(obs).toMatchObject({ ok: true, verdict: "alive", snapshot: "not-queried" });
      expect(cdxCalls.length).toBeGreaterThan(0);
    }
  });

  it("does not record a soft-404 page", async () => {
    serve(PAGE);
    agent
      .get(ORIGIN)
      .intercept({ path: (p: string) => p !== "/guide", method: "GET" })
      .reply(200, PAGE, html)
      .persist();
    const obs = await observePage({ canonicalUrl: GUIDE, linkedAt: null }, ports(), runtime(), {
      archive: false,
      timeoutMs: 5_000,
      acceptContentDrift: true,
    });
    expect(obs).toMatchObject({ ok: false, notVerified: true, verdict: "zombie", reasonCode: "soft-404", fingerprint: null });
  });

  it("does not record an unverified re-registration, even with acceptContentDrift", async () => {
    serve(PAGE);
    probe404();
    for (const archive of [false, true]) {
      const p = archive ? ports(async () => Promise.reject(new Error("down"))) : ports();
      const obs = await observePage(
        { canonicalUrl: GUIDE, linkedAt: LINKED },
        { ...p, ...reRegistered },
        runtime(),
        { archive, timeoutMs: 5_000, acceptContentDrift: true },
      );
      expect(obs, `archive ${archive}`).toMatchObject({
        ok: false,
        notVerified: true,
        verdict: "vampire",
        reasonCode: "domain-reregistered",
        fingerprint: null,
      });
    }
  });

  it("records a re-registered domain whose page matches its snapshot", async () => {
    serve(PAGE);
    probe404();
    const obs = await observePage(
      { canonicalUrl: GUIDE, linkedAt: LINKED },
      archived(PAGE, reRegistered),
      runtime(),
      { archive: true, timeoutMs: 5_000 },
    );
    expect(obs).toMatchObject({ ok: true, verdict: "alive" });
  });

  it("a 404 is not ok and not flagged as an unverified page", async () => {
    agent.get(ORIGIN).intercept({ path: "/gone", method: "GET" }).reply(404, "gone", html).persist();
    const obs = await observePage({ canonicalUrl: `${ORIGIN}/gone`, linkedAt: null }, ports(), runtime(), {
      archive: false,
      timeoutMs: 5_000,
    });
    expect(obs).toMatchObject({ ok: false, verdict: "ghost", reasonCode: "http-404" });
    expect(obs.notVerified).toBeFalsy();
  });
});

describe("createLockReference", () => {
  const entry: LockEntry = {
    linkedAt: null,
    recordedAt: null,
    finalUrl: null,
    title: null,
    fingerprint: null,
    snapshot: null,
  };

  it("looks entries up by canonical URL and never exposes iteration", () => {
    const ref = createLockReference({ lockfileVersion: 1, links: new Map([[GUIDE, entry]]) });
    expect(ref.get(GUIDE)).toBe(entry);
    expect(ref.get(`${ORIGIN}/other`)).toBeUndefined();
    expect(Object.keys(ref)).toEqual(["get"]);
  });

  it("treats __proto__ as plain data and a missing lock as empty", () => {
    const ref = createLockReference({ lockfileVersion: 1, links: new Map([["__proto__", entry]]) });
    expect(ref.get("constructor")).toBeUndefined();
    expect(createLockReference(null).get(GUIDE)).toBeUndefined();
  });
});
