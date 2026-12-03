/**
 * Tests for the resurrection pipeline: resurrect() in src/resurrect/index.ts.
 *
 * All network ports are in-memory fakes; nothing touches the live network.
 */

import { describe, it, expect, vi } from "vitest";
import { resurrect, rankCandidates, createResurrectCache } from "../src/resurrect/index.js";
import type { TargetCheck, VerifyTarget } from "../src/resurrect/types.js";
import type { Finding, Occurrence, FixCandidate } from "../src/types.js";
import type {
  Ports,
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  WaybackClient,
  CdxCapture,
  CdxQueryOptions,
  CaptureResponse,
  GitHubClient,
} from "../src/ports/index.js";
import { makeMockDnsResolver } from "../src/ports/mocks/dns.js";
import { makeMockRdapClient } from "../src/ports/mocks/rdap.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";

const passthrough = {
  async run<T>(_host: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  },
};

function makeOccurrence(url: string, linkedAt?: Date): Occurrence {
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file: "docs/README.md",
    line: 1,
    col: 1,
    byteRange: { start: 0, end: url.length },
    nodeRange: { start: 0, end: url.length },
    kind: "inline-link",
    linkText: "link",
    linkedAt,
  };
}

function makeFinding(p: Partial<Finding> & { linkedAt?: Date } = {}): Finding {
  const url = p.canonicalUrl ?? "https://github.com/oldorg/widget/blob/main/docs/setup.md";
  const { linkedAt, ...rest } = p;
  return {
    canonicalUrl: url,
    fragment: undefined,
    occurrences: [makeOccurrence(url, linkedAt)],
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 0.95,
    unverified: false,
    evidence: { httpStatus: 404 },
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...rest,
  };
}

function fakeVerifier(table: Record<string, Partial<TargetCheck>>): VerifyTarget & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (url: string): Promise<TargetCheck> => {
    calls.push(url);
    const entry = table[url];
    const verdict = entry?.verdict ?? "unknown";
    return {
      verdict,
      reasonCode: entry?.reasonCode ?? (verdict === "alive" ? "ok" : "skipped"),
      finalUrl: entry?.finalUrl ?? url,
      redirectChain: entry?.redirectChain ?? [],
      response: entry?.response,
    };
  };
  return Object.assign(fn, { calls });
}

function response(status: number, headers: Record<string, string> = {}, body = ""): HttpResponse {
  return {
    status,
    headers,
    async bodyText() {
      return body;
    },
    async bodyBuffer() {
      return Buffer.from(body, "utf8");
    },
  };
}

function makeRoutedHttp(
  routes: Record<string, { status: number; headers?: Record<string, string>; body?: string }>,
): HttpClient & { calls: string[] } {
  const calls: string[] = [];
  const client: HttpClient = {
    async fetch(url: string, options: HttpRequestOptions) {
      if (options.approvedIps.length === 0) throw new Error("no approved IPs");
      calls.push(url);
      const r = routes[url];
      return r ? response(r.status, r.headers, r.body) : response(404);
    },
  };
  return Object.assign(client, { calls });
}

function makeFakeWayback(opts: {
  captures?: (options: CdxQueryOptions) => CdxCapture[];
  byTimestamp?: Record<string, CaptureResponse>;
}): WaybackClient & { queries: CdxQueryOptions[] } {
  const queries: CdxQueryOptions[] = [];
  return {
    queries,
    async cdxQuery(_url: string, options: CdxQueryOptions) {
      queries.push(options);
      return opts.captures?.(options) ?? [];
    },
    async fetchCapture(timestamp: string) {
      const r = opts.byTimestamp?.[timestamp];
      if (!r) throw new Error(`no capture ${timestamp}`);
      return r;
    },
  };
}

function makePorts(p: Partial<Ports> = {}): Ports {
  return {
    http: p.http ?? makeRoutedHttp({}),
    dns: p.dns ?? makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] }),
    rdap: p.rdap ?? makeMockRdapClient({ status: "unsupportedTld" }),
    wayback: p.wayback ?? makeFakeWayback({}),
    github: p.github ?? makeMockGitHubClient({}),
    blame: p.blame ?? makeMockBlameProvider(null),
  };
}

const redirectStatus = (o: CdxQueryOptions) => o.statusFilter?.some((s) => s >= 300 && s < 400) ?? false;

describe("resurrect — pipeline", () => {
  const original = "https://github.com/oldorg/widget/blob/main/docs/setup.md";
  const liveDest = "https://github.com/oldorg/widget/blob/main/docs/v2/setup.md";
  const archivedDest = "https://github.com/oldorg/widget/blob/main/docs/archived-setup.md";
  const renamed = "https://github.com/neworg/widget/blob/main/docs/setup.md";

  it("puts the first verified source first and keeps the others as ranked alternatives", async () => {
    const wayback = makeFakeWayback({
      captures: (o) =>
        redirectStatus(o) ? [{ timestamp: "20210101000000", status: 301, url: original }] : [],
      byTimestamp: { "20210101000000": { status: 301, headers: { location: archivedDest }, body: "" } },
    });
    const github = makeMockGitHubClient({ resolvedOwner: "neworg", resolvedRepo: "widget" });
    const v = fakeVerifier({
      [original]: { verdict: "ghost", finalUrl: liveDest, redirectChain: [{ url: original, status: 301 }] },
      [liveDest]: { verdict: "alive" },
      [archivedDest]: { verdict: "alive" },
      [renamed]: { verdict: "alive" },
    });
    const fixes = await resurrect(makeFinding(), makePorts({ wayback, github }), {}, {
      verifyTarget: v,
      scheduler: passthrough,
    });
    expect(fixes.map((f) => f.source)).toEqual(["live-redirect", "archived-redirect", "github-rename"]);
    expect(fixes[0]).toEqual({ url: liveDest, confidence: 0.98, source: "live-redirect", autoApply: true });
  });

  it("keeps the first verified winner first even when a later source scores higher", async () => {
    const wayback = makeFakeWayback({
      captures: (o) =>
        o.statusFilter?.includes(200) ? [{ timestamp: "20200101000000", status: 200, url: original }] : [],
    });
    const github = makeMockGitHubClient({
      treeEntries: [{ path: "website/docs/setup.md", type: "blob", url: "" }],
    });
    const moved = "https://github.com/oldorg/widget/blob/main/website/docs/setup.md";
    const v = fakeVerifier({ [moved]: { verdict: "alive" } });
    const fixes = await resurrect(makeFinding(), makePorts({ wayback, github }), {}, {
      verifyTarget: v,
      scheduler: passthrough,
    });
    expect(fixes.map((f) => f.source)).toEqual(["github-move", "snapshot-pin"]);
  });

  it("proposes a ghost snapshot pin only when no live or archived redirect was found", async () => {
    const wayback = makeFakeWayback({
      captures: (o) => (o.statusFilter?.includes(200) ? [{ timestamp: "20200101000000", status: 200, url: original }] : []),
    });
    const v = fakeVerifier({
      [original]: { verdict: "ghost", finalUrl: liveDest, redirectChain: [{ url: original, status: 301 }] },
      [liveDest]: { verdict: "alive" },
    });
    const fixes = await resurrect(makeFinding(), makePorts({ wayback }), {}, { verifyTarget: v, scheduler: passthrough });
    expect(fixes.map((f) => f.source)).toEqual(["live-redirect"]);
  });

  it("does not let an archived-redirect suggestion suppress the ghost snapshot pin", async () => {
    const docUrl = "https://docs.acme.dev/guide/getting-started";
    const spam = "https://best-casino-bonus.net/welcome";
    const wayback = makeFakeWayback({
      captures: (o) =>
        redirectStatus(o)
          ? [{ timestamp: "20210101000000", status: 301, url: docUrl }]
          : [{ timestamp: "20200101000000", status: 200, url: docUrl }],
      byTimestamp: { "20210101000000": { status: 301, headers: { location: spam }, body: "" } },
    });
    const v = fakeVerifier({ [spam]: { verdict: "alive" } });
    const fixes = await resurrect(makeFinding({ canonicalUrl: docUrl }), makePorts({ wayback }), {}, {
      verifyTarget: v,
      scheduler: passthrough,
    });
    expect(fixes).toEqual([
      { url: spam, confidence: 0.6, source: "archived-redirect", autoApply: false },
      {
        url: `https://web.archive.org/web/20200101000000/${docUrl}`,
        confidence: 0.9,
        source: "snapshot-pin",
        autoApply: true,
      },
    ]);
  });

  it("never proposes a URL whose verdict is vampire, from any source", async () => {
    const hostile = "https://github.com/oldorg/widget/blob/main/docs/hijacked.md";
    const wayback = makeFakeWayback({
      captures: (o) => (redirectStatus(o) ? [{ timestamp: "20210101000000", status: 301, url: original }] : []),
      byTimestamp: { "20210101000000": { status: 301, headers: { location: hostile }, body: "" } },
    });
    const v = fakeVerifier({ [hostile]: { verdict: "vampire", reasonCode: "hostile-redirect" } });
    const fixes = await resurrect(makeFinding(), makePorts({ wayback }), {}, { verifyTarget: v, scheduler: passthrough });
    expect(fixes.some((f) => f.url.startsWith(hostile))).toBe(false);
  });

  it("drops candidates on a registrable domain that verified as vampire", async () => {
    const ranked = rankCandidates(
      [
        { url: "https://bad.dev/a", confidence: 0.9, source: "archived-redirect", autoApply: true },
        { url: "https://web.archive.org/web/20200101000000/https://bad.dev/x", confidence: 0.9, source: "snapshot-pin", autoApply: true },
      ],
      new Set(["bad.dev"]),
    );
    expect(ranked.map((f) => f.source)).toEqual(["snapshot-pin"]);
  });

  it("ranks alternatives by confidence, ties by pipeline order, and removes duplicates", () => {
    const c = (source: FixCandidate["source"], confidence: number, url = `https://a.dev/${source}`): FixCandidate => ({
      url,
      confidence,
      source,
      autoApply: false,
    });
    const ranked = rankCandidates(
      [c("github-move", 0.75), c("snapshot-pin", 0.9), c("sitemap", 0.8), c("github-rename", 0.9), c("sitemap", 0.7, "https://a.dev/github-rename")],
      new Set(),
    );
    expect(ranked.map((f) => f.source)).toEqual(["github-move", "github-rename", "snapshot-pin", "sitemap"]);
  });

  it("absorbs a failing source and still returns the others", async () => {
    const github: GitHubClient = {
      ...makeMockGitHubClient({}),
      resolveRename: async () => {
        throw new Error("GitHub API down");
      },
      repoTree: async () => {
        throw new Error("GitHub API down");
      },
    };
    const wayback = makeFakeWayback({
      captures: (o) => (o.statusFilter?.includes(200) ? [{ timestamp: "20200101000000", status: 200, url: original }] : []),
    });
    const fixes = await resurrect(makeFinding(), makePorts({ github, wayback }), {}, {
      verifyTarget: fakeVerifier({}),
      scheduler: passthrough,
    });
    expect(fixes.map((f) => f.source)).toEqual(["snapshot-pin"]);
  });
});

describe("resurrect — by verdict", () => {
  const docUrl = "https://docs.acme.dev/guide/getting-started";

  it("tries only live-redirect for a wanderer", async () => {
    const cdxQuery = vi.fn(async () => []);
    const resolveRename = vi.fn(async (o: string, r: string) => ({ owner: o, repo: r }));
    const ports = makePorts({
      wayback: { cdxQuery, fetchCapture: async () => ({ status: 200, headers: {}, body: "" }) },
      github: { ...makeMockGitHubClient({}), resolveRename },
    });
    const dest = "https://docs.acme.dev/v2/getting-started";
    const v = fakeVerifier({
      [docUrl]: { verdict: "wanderer", finalUrl: dest, redirectChain: [{ url: docUrl, status: 301 }] },
      [dest]: { verdict: "alive" },
    });
    const finding = makeFinding({ canonicalUrl: docUrl, verdict: "wanderer", reasonCode: "permanent-redirect" });
    const fixes = await resurrect(finding, ports, {}, { verifyTarget: v, scheduler: passthrough });
    expect(fixes.map((f) => f.source)).toEqual(["live-redirect"]);
    expect(cdxQuery).not.toHaveBeenCalled();
    expect(resolveRename).not.toHaveBeenCalled();
    expect(v.calls).toEqual([docUrl, dest]);
  });

  it("does not try live-redirect for zombie/redirect-to-root", async () => {
    const v = fakeVerifier({});
    const finding = makeFinding({ canonicalUrl: docUrl, verdict: "zombie", reasonCode: "redirect-to-root" });
    await resurrect(finding, makePorts(), {}, { verifyTarget: v, scheduler: passthrough });
    expect(v.calls).not.toContain(docUrl);
  });

  it("suppresses the snapshot pin for zombie/content-drift when pinDrift is false", async () => {
    const wayback = makeFakeWayback({
      captures: (o) => (o.statusFilter?.includes(200) ? [{ timestamp: "20200101000000", status: 200, url: docUrl }] : []),
    });
    const finding = makeFinding({
      canonicalUrl: docUrl,
      verdict: "zombie",
      reasonCode: "content-drift",
      linkedAt: new Date("2020-01-01T00:00:00Z"),
    });
    const off = await resurrect(finding, makePorts({ wayback }), { fix: { pinDrift: false } }, {
      verifyTarget: fakeVerifier({}),
      scheduler: passthrough,
    });
    expect(off.some((f) => f.source === "snapshot-pin")).toBe(false);
    const on = await resurrect(finding, makePorts({ wayback }), { fix: { pinDrift: true } }, {
      verifyTarget: fakeVerifier({}),
      scheduler: passthrough,
    });
    expect(on.map((f) => f.source)).toEqual(["snapshot-pin"]);
  });

  it("proposes only unlink for a vampire with no pre-takeover capture", async () => {
    const resolveRename = vi.fn(async (o: string, r: string) => ({ owner: o, repo: r }));
    const finding = makeFinding({
      canonicalUrl: docUrl,
      verdict: "vampire",
      reasonCode: "domain-available",
      confidence: 0.95,
      evidence: {},
    });
    const v = fakeVerifier({});
    const fixes = await resurrect(finding, makePorts({ github: { ...makeMockGitHubClient({}), resolveRename } }), {}, {
      verifyTarget: v,
      scheduler: passthrough,
    });
    expect(fixes).toEqual([{ url: "", confidence: 0.95, source: "unlink", autoApply: true }]);
    expect(v.calls).toEqual([]);
    expect(resolveRename).not.toHaveBeenCalled();
  });

  it("returns no fixes for alive and unknown findings", async () => {
    for (const verdict of ["alive", "unknown"] as const) {
      const finding = makeFinding({ canonicalUrl: docUrl, verdict, reasonCode: verdict === "alive" ? "ok" : "http-403" });
      expect(await resurrect(finding, makePorts(), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough })).toEqual([]);
    }
  });
});

describe("resurrect — shared cache", () => {
  const origin = "https://docs.acme.dev";
  const siteFindings = () =>
    ["guide/getting-started", "guide/install", "guide/upgrade"].map((p) =>
      makeFinding({ canonicalUrl: `${origin}/${p}` }),
    );
  const urlset = (urls: string[]) =>
    `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  const count = (calls: string[], url: string) => calls.filter((c) => c === url).length;

  it("fetches robots.txt and each sitemap once per origin, sharing lookups still in progress", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const routes: Record<string, { status: number; body: string }> = {
      [`${origin}/robots.txt`]: { status: 200, body: `Sitemap: ${origin}/sm.xml\n` },
      [`${origin}/sm.xml`]: { status: 200, body: urlset([`${origin}/v2/install`]) },
    };
    const calls: string[] = [];
    const http: HttpClient = {
      async fetch(url: string, options: HttpRequestOptions) {
        if (options.approvedIps.length === 0) throw new Error("no approved IPs");
        calls.push(url);
        await gate;
        const r = routes[url];
        return r ? response(r.status, {}, r.body) : response(404);
      },
    };
    const cache = createResurrectCache();
    const ports = makePorts({ http });
    const runs = siteFindings().map((f) =>
      resurrect(f, ports, {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, cache }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([`${origin}/robots.txt`]);
    release();
    await Promise.all(runs);
    expect(count(calls, `${origin}/robots.txt`)).toBe(1);
    expect(count(calls, `${origin}/sm.xml`)).toBe(1);
    // The missing /sitemap.xml is a failed lookup; it is not retried either.
    expect(count(calls, `${origin}/sitemap.xml`)).toBe(1);
  });

  it("caches failed robots.txt and sitemap lookups", async () => {
    const http = makeRoutedHttp({});
    const cache = createResurrectCache();
    for (const f of siteFindings()) {
      await resurrect(f, makePorts({ http }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, cache });
    }
    expect(http.calls).toEqual([`${origin}/robots.txt`, `${origin}/sitemap.xml`]);
  });

  it("keeps origins apart", async () => {
    const http = makeRoutedHttp({});
    const cache = createResurrectCache();
    for (const url of [`${origin}/guide/a-page`, "https://blog.acme.dev/guide/a-page"]) {
      await resurrect(makeFinding({ canonicalUrl: url }), makePorts({ http }), {}, {
        verifyTarget: fakeVerifier({}),
        scheduler: passthrough,
        cache,
      });
    }
    expect(http.calls.filter((c) => c.endsWith("/robots.txt"))).toEqual([
      `${origin}/robots.txt`,
      "https://blog.acme.dev/robots.txt",
    ]);
  });

  const repoFindings = () =>
    ["docs/setup.md", "docs/install.md"].map((p) =>
      makeFinding({ canonicalUrl: `https://github.com/oldorg/widget/blob/main/${p}` }),
    );

  it("looks up each repository's rename and tree once across findings", async () => {
    const resolveRename = vi.fn(async (o: string, r: string) => ({ owner: o, repo: r }));
    const repoTree = vi.fn(async () => [{ path: "guides/setup.md", type: "blob" as const, url: "" }]);
    const github: GitHubClient = { ...makeMockGitHubClient({}), resolveRename, repoTree };
    const cache = createResurrectCache();
    for (const f of repoFindings()) {
      await resurrect(f, makePorts({ github }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, cache });
    }
    expect(resolveRename).toHaveBeenCalledTimes(1);
    expect(repoTree).toHaveBeenCalledTimes(1);
  });

  it("caches failed GitHub lookups", async () => {
    const resolveRename = vi.fn(async (): Promise<{ owner: string; repo: string }> => {
      throw new Error("GitHub API down");
    });
    const repoTree = vi.fn(async (): Promise<never[]> => {
      throw new Error("GitHub API down");
    });
    const github: GitHubClient = { ...makeMockGitHubClient({}), resolveRename, repoTree };
    const cache = createResurrectCache();
    for (const f of repoFindings()) {
      await resurrect(f, makePorts({ github }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, cache });
    }
    expect(resolveRename).toHaveBeenCalledTimes(1);
    expect(repoTree).toHaveBeenCalledTimes(1);
  });
});

describe("resurrect — design signature without injected verifier", () => {
  const docUrl = "https://docs.acme.dev/guide/getting-started";
  const dest = "https://docs.acme.dev/v2/getting-started";

  it("works as resurrect(finding, ports, config) and fetches through the SSRF guard", async () => {
    const http = makeRoutedHttp({
      [docUrl]: { status: 301, headers: { location: "/v2/getting-started" } },
      [dest]: { status: 200, body: "<html><title>Getting started</title></html>" },
    });
    const finding = makeFinding({ canonicalUrl: docUrl, verdict: "wanderer", reasonCode: "permanent-redirect" });
    const fixes = await resurrect(finding, makePorts({ http }), {});
    expect(fixes).toEqual([{ url: dest, confidence: 0.98, source: "live-redirect", autoApply: true }]);
  });

  it("proposes nothing when the destination resolves to an internal address", async () => {
    const http = makeRoutedHttp({
      [docUrl]: { status: 301, headers: { location: "/v2/getting-started" } },
      [dest]: { status: 200 },
    });
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["127.0.0.1"] });
    const finding = makeFinding({ canonicalUrl: docUrl, verdict: "wanderer", reasonCode: "permanent-redirect" });
    expect(await resurrect(finding, makePorts({ http, dns }), {})).toEqual([]);
    expect(http.calls).toEqual([]);
  });

  it("the built-in verifier judges targets on another domain with the full classifier", async () => {
    const other = "https://acme-docs.io/getting-started";
    const wayback = makeFakeWayback({
      captures: (o) => (redirectStatus(o) ? [{ timestamp: "20210101000000", status: 301, url: docUrl }] : []),
      byTimestamp: { "20210101000000": { status: 301, headers: { location: other }, body: "" } },
    });
    const finding = makeFinding({ canonicalUrl: docUrl, verdict: "zombie", reasonCode: "soft-404" });

    // A parked destination is refused.
    const parked = makeRoutedHttp({
      [docUrl]: { status: 301, headers: { location: other } },
      [other]: {
        status: 200,
        headers: { "content-type": "text/html" },
        body: "<html><head><title>This domain is for sale</title></head><body>x</body></html>",
      },
    });
    const refused = await resurrect(finding, makePorts({ http: parked, wayback }), {}, { scheduler: passthrough });
    expect(refused.some((f) => f.url.startsWith(other))).toBe(false);

    // A healthy destination on another domain is only a suggestion, never auto-applied.
    const healthy = makeRoutedHttp({
      [docUrl]: { status: 301, headers: { location: other } },
      [other]: { status: 200 },
    });
    const fixes = await resurrect(finding, makePorts({ http: healthy, wayback }), {}, { scheduler: passthrough });
    const suggestion = fixes.find((f) => f.url.startsWith(other));
    expect(suggestion).toMatchObject({ source: "archived-redirect", autoApply: false });
    expect(suggestion!.confidence).toBeLessThan(0.9);
  });
});

describe("resurrect — options.linkedAt for a finding without occurrences", () => {
  const docUrl = "https://docs.acme.dev/guide/getting-started";
  const linkedAt = new Date("2020-03-01T00:00:00Z");
  const okCaptures = (o: CdxQueryOptions): CdxCapture[] =>
    o.statusFilter?.includes(200) ? [{ timestamp: "20200301000000", status: 200, url: docUrl }] : [];

  it("pins a ghost to the capture closest to options.linkedAt", async () => {
    const wayback = makeFakeWayback({ captures: okCaptures });
    const finding = makeFinding({ canonicalUrl: docUrl, occurrences: [] });
    const fixes = await resurrect(finding, makePorts({ wayback }), {}, {
      verifyTarget: fakeVerifier({}),
      scheduler: passthrough,
      linkedAt,
    });
    expect(fixes.map((f) => f.source)).toEqual(["snapshot-pin"]);
    const pinQueries = wayback.queries.filter((q) => q.statusFilter?.includes(200));
    expect(pinQueries.length).toBeGreaterThan(0);
    for (const q of pinQueries) expect(q).toMatchObject({ nearDate: linkedAt, sort: "closest" });
  });

  it("uses the newest capture when neither occurrences nor options carry a date", async () => {
    const wayback = makeFakeWayback({ captures: okCaptures });
    const finding = makeFinding({ canonicalUrl: docUrl, occurrences: [] });
    await resurrect(finding, makePorts({ wayback }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough });
    const pinQueries = wayback.queries.filter((q) => q.statusFilter?.includes(200));
    for (const q of pinQueries) {
      expect(q.sort).toBe("newest");
      expect(q.nearDate).toBeUndefined();
    }
  });

  it("prefers the occurrence dates over options.linkedAt", async () => {
    const wayback = makeFakeWayback({ captures: okCaptures });
    const occurrenceDate = new Date("2018-06-01T00:00:00Z");
    const finding = makeFinding({ canonicalUrl: docUrl, linkedAt: occurrenceDate });
    await resurrect(finding, makePorts({ wayback }), {}, {
      verifyTarget: fakeVerifier({}),
      scheduler: passthrough,
      linkedAt,
    });
    const pinQueries = wayback.queries.filter((q) => q.statusFilter?.includes(200));
    expect(pinQueries.length).toBeGreaterThan(0);
    for (const q of pinQueries) expect(q.nearDate).toEqual(occurrenceDate);
  });

  it("pins a vampire to the last capture before options.linkedAt when the registration is older", async () => {
    const wayback = makeFakeWayback({ captures: okCaptures });
    const finding = makeFinding({
      canonicalUrl: docUrl,
      occurrences: [],
      verdict: "vampire",
      reasonCode: "parked",
      confidence: 0.95,
      evidence: { rdapRegistrationDate: new Date("2010-01-01T00:00:00Z") },
    });
    await resurrect(finding, makePorts({ wayback }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, linkedAt });
    expect(wayback.queries[0]).toMatchObject({ before: linkedAt, sort: "newest" });
  });

  it("treats a registration after options.linkedAt as the takeover date for a vampire", async () => {
    const wayback = makeFakeWayback({ captures: okCaptures });
    const registered = new Date("2023-01-01T00:00:00Z");
    const finding = makeFinding({
      canonicalUrl: docUrl,
      occurrences: [],
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      evidence: { rdapRegistrationDate: registered },
    });
    await resurrect(finding, makePorts({ wayback }), {}, { verifyTarget: fakeVerifier({}), scheduler: passthrough, linkedAt });
    expect(wayback.queries[0]).toMatchObject({ before: registered });
  });

  it("does not skip archived redirects after a registration older than options.linkedAt", async () => {
    const dest = "https://docs.acme.dev/v2/getting-started";
    const wayback = makeFakeWayback({
      captures: (o) => (redirectStatus(o) ? [{ timestamp: "20210101000000", status: 301, url: docUrl }] : []),
      byTimestamp: { "20210101000000": { status: 301, headers: { location: dest }, body: "" } },
    });
    const finding = makeFinding({
      canonicalUrl: docUrl,
      occurrences: [],
      evidence: { httpStatus: 404, rdapRegistrationDate: new Date("2020-06-01T00:00:00Z") },
    });
    const v = fakeVerifier({ [dest]: { verdict: "alive" } });
    const without = await resurrect(finding, makePorts({ wayback }), {}, { verifyTarget: v, scheduler: passthrough });
    expect(without.some((f) => f.source === "archived-redirect")).toBe(false);
    const withDate = await resurrect(finding, makePorts({ wayback }), {}, {
      verifyTarget: v,
      scheduler: passthrough,
      linkedAt: new Date("2021-06-01T00:00:00Z"),
    });
    expect(withDate[0]).toMatchObject({ url: dest, source: "archived-redirect", autoApply: true });
  });
});