/**
 * Tests for the individual resurrection sources in src/resurrect/.
 *
 * Every test runs offline: the target verifier is a table-driven fake, and
 * the HTTP, DNS, Wayback and GitHub ports are in-memory fakes.
 */

import { describe, it, expect, vi } from "vitest";
import { createResurrectContext } from "../src/resurrect/index.js";
import { liveRedirect } from "../src/resurrect/live-redirect.js";
import { archivedRedirect } from "../src/resurrect/archived-redirect.js";
import { githubRename } from "../src/resurrect/github-rename.js";
import { githubMove } from "../src/resurrect/github-move.js";
import {
  sitemapMatch,
  MAX_SITEMAP_URLS,
  MAX_ROBOTS_CHARS,
} from "../src/resurrect/sitemap.js";
import { snapshotPin } from "../src/resurrect/snapshot-pin.js";
import type { TargetCheck, VerifyTarget } from "../src/resurrect/types.js";
import type { Finding, Occurrence } from "../src/types.js";
import type { NecroConfig } from "../src/config.js";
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
  TreeEntry,
} from "../src/ports/index.js";
import { makeMockDnsResolver } from "../src/ports/mocks/dns.js";
import { makeMockRdapClient } from "../src/ports/mocks/rdap.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";

const PUBLIC_IP = "93.184.216.34";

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
  const url = p.canonicalUrl ?? "https://docs.acme.dev/guide/getting-started";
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

function check(
  verdict: TargetCheck["verdict"],
  extra: Partial<TargetCheck> = {},
): Partial<TargetCheck> {
  return { verdict, ...extra };
}

/** Table-driven verifier. URLs not in the table are reported as unknown. */
function fakeVerifier(
  table: Record<string, Partial<TargetCheck>>,
): VerifyTarget & { calls: string[] } {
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

function textResponse(status: number, body: string, headers: Record<string, string> = {}): HttpResponse {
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

interface RouteEntry {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

function makeRoutedHttp(routes: Record<string, RouteEntry>): HttpClient & { calls: string[] } {
  const calls: string[] = [];
  const client: HttpClient = {
    async fetch(url: string, options: HttpRequestOptions): Promise<HttpResponse> {
      if (options.approvedIps.length === 0) throw new Error("no approved IPs");
      calls.push(url);
      const r = routes[url];
      if (!r) return textResponse(404, "not found");
      return textResponse(r.status, r.body ?? "", r.headers ?? {});
    },
  };
  return Object.assign(client, { calls });
}

interface FakeWaybackOptions {
  captures?: CdxCapture[];
  byTimestamp?: Record<string, CaptureResponse>;
}

function makeFakeWayback(
  opts: FakeWaybackOptions,
): WaybackClient & { queries: Array<{ url: string; options: CdxQueryOptions }>; fetched: string[] } {
  const queries: Array<{ url: string; options: CdxQueryOptions }> = [];
  const fetched: string[] = [];
  return {
    queries,
    fetched,
    async cdxQuery(url: string, options: CdxQueryOptions) {
      queries.push({ url, options });
      return opts.captures ?? [];
    },
    async fetchCapture(timestamp: string) {
      fetched.push(timestamp);
      const r = opts.byTimestamp?.[timestamp];
      if (!r) throw new Error(`no capture ${timestamp}`);
      return r;
    },
  };
}

function makePorts(p: Partial<Ports> = {}): Ports {
  return {
    http: p.http ?? makeRoutedHttp({}),
    dns: p.dns ?? makeMockDnsResolver({ status: "ok", addresses: [PUBLIC_IP] }),
    rdap: p.rdap ?? makeMockRdapClient({ status: "unsupportedTld" }),
    wayback: p.wayback ?? makeFakeWayback({}),
    github: p.github ?? makeMockGitHubClient({}),
    blame: p.blame ?? makeMockBlameProvider(null),
  };
}

function ctxFor(
  finding: Finding,
  verifier: VerifyTarget,
  ports: Ports = makePorts(),
  config: NecroConfig = {},
) {
  return createResurrectContext(finding, ports, config, {
    verifyTarget: verifier,
    scheduler: passthrough,
  });
}

describe("liveRedirect", () => {
  const original = "https://docs.acme.dev/guide/getting-started";
  const dest = "https://docs.acme.dev/v2/guide/getting-started";

  it("proposes a 301 destination on the same registrable domain at 0.98, auto-apply", async () => {
    const v = fakeVerifier({
      [original]: check("wanderer", {
        reasonCode: "permanent-redirect",
        finalUrl: dest,
        redirectChain: [{ url: original, status: 301 }],
      }),
      [dest]: check("alive"),
    });
    const c = await liveRedirect(ctxFor(makeFinding({ verdict: "wanderer", reasonCode: "permanent-redirect" }), v));
    expect(c).toEqual({ url: dest, confidence: 0.98, source: "live-redirect", autoApply: true });
  });

  it("accepts a multi-hop 301/308 chain that stays on the registrable domain", async () => {
    const final = "https://www.acme.dev/docs/getting-started";
    const v = fakeVerifier({
      [original]: check("wanderer", {
        finalUrl: final,
        redirectChain: [
          { url: original, status: 308 },
          { url: "https://acme.dev/docs/getting-started", status: 301 },
        ],
      }),
      [final]: check("alive"),
    });
    const c = await liveRedirect(ctxFor(makeFinding(), v));
    expect(c?.url).toBe(final);
  });

  it("rejects a chain containing a temporary redirect", async () => {
    const v = fakeVerifier({
      [original]: check("alive", { finalUrl: dest, redirectChain: [{ url: original, status: 302 }] }),
      [dest]: check("alive"),
    });
    expect(await liveRedirect(ctxFor(makeFinding(), v))).toBeNull();
  });

  it("rejects a destination on a different registrable domain", async () => {
    const other = "https://acme-docs.io/getting-started";
    const v = fakeVerifier({
      [original]: check("wanderer", { finalUrl: other, redirectChain: [{ url: original, status: 301 }] }),
      [other]: check("alive"),
    });
    expect(await liveRedirect(ctxFor(makeFinding(), v))).toBeNull();
  });

  it("never treats a redirect to the site root as a fix", async () => {
    const root = "https://docs.acme.dev/";
    const v = fakeVerifier({
      [original]: check("wanderer", { finalUrl: root, redirectChain: [{ url: original, status: 301 }] }),
      [root]: check("alive"),
    });
    expect(await liveRedirect(ctxFor(makeFinding(), v))).toBeNull();
  });

  it("rejects a destination that is not alive", async () => {
    const v = fakeVerifier({
      [original]: check("wanderer", { finalUrl: dest, redirectChain: [{ url: original, status: 301 }] }),
      [dest]: check("zombie", { reasonCode: "soft-404" }),
    });
    expect(await liveRedirect(ctxFor(makeFinding(), v))).toBeNull();
  });

  it("rejects a vampire destination and remembers its domain", async () => {
    const v = fakeVerifier({
      [original]: check("wanderer", { finalUrl: dest, redirectChain: [{ url: original, status: 301 }] }),
      [dest]: check("vampire", { reasonCode: "parked" }),
    });
    const ctx = ctxFor(makeFinding(), v);
    expect(await liveRedirect(ctx)).toBeNull();
    expect(ctx.vampireDomains.has("acme.dev")).toBe(true);
  });

  it("is not attempted for zombie/redirect-to-root", async () => {
    const v = fakeVerifier({});
    const c = await liveRedirect(ctxFor(makeFinding({ verdict: "zombie", reasonCode: "redirect-to-root" }), v));
    expect(c).toBeNull();
    expect(v.calls).toEqual([]);
  });

  it("re-attaches the original fragment to the proposed URL", async () => {
    const v = fakeVerifier({
      [original]: check("wanderer", { finalUrl: dest, redirectChain: [{ url: original, status: 301 }] }),
      [dest]: check("alive"),
    });
    const c = await liveRedirect(ctxFor(makeFinding({ fragment: "install" }), v));
    expect(c?.url).toBe(`${dest}#install`);
  });
});

describe("archivedRedirect", () => {
  const original = "https://docs.acme.dev/guide/getting-started";

  it("inspects 3xx captures newest-first and proposes the verified Location at 0.90", async () => {
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "20190101000000", status: 301, url: original },
        { timestamp: "20210101000000", status: 301, url: original },
      ],
      byTimestamp: {
        "20190101000000": { status: 301, headers: { location: "https://docs.acme.dev/old" }, body: "" },
        "20210101000000": { status: 301, headers: { Location: "https://docs.acme.dev/start" }, body: "" },
      },
    });
    const v = fakeVerifier({
      "https://docs.acme.dev/old": check("alive"),
      "https://docs.acme.dev/start": check("alive"),
    });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c).toEqual({
      url: "https://docs.acme.dev/start",
      confidence: 0.9,
      source: "archived-redirect",
      autoApply: true,
    });
    expect(wayback.queries[0]?.options.sort).toBe("newest");
  });

  it("skips a vampire target and falls back to an older capture", async () => {
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "20210101000000", status: 302, url: original },
        { timestamp: "20190101000000", status: 301, url: original },
      ],
      byTimestamp: {
        "20210101000000": { status: 302, headers: { location: "https://acme-docs.io/start" }, body: "" },
        "20190101000000": { status: 301, headers: { location: "https://docs.acme.dev/start" }, body: "" },
      },
    });
    const v = fakeVerifier({
      "https://acme-docs.io/start": check("vampire", { reasonCode: "domain-reregistered" }),
      "https://docs.acme.dev/start": check("alive"),
    });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c?.url).toBe("https://docs.acme.dev/start");
  });

  it("resolves a relative Location against the original URL", async () => {
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20210101000000", status: 301, url: original }],
      byTimestamp: { "20210101000000": { status: 301, headers: { location: "/v2/start" }, body: "" } },
    });
    const v = fakeVerifier({ "https://docs.acme.dev/v2/start": check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c?.url).toBe("https://docs.acme.dev/v2/start");
  });

  it("unwraps a Location that Wayback rewrote into an archive URL", async () => {
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20210101000000", status: 301, url: original }],
      byTimestamp: {
        "20210101000000": {
          status: 301,
          headers: { location: "https://web.archive.org/web/20210101000000id_/https://docs.acme.dev/v2/start" },
          body: "",
        },
      },
    });
    const v = fakeVerifier({ "https://docs.acme.dev/v2/start": check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c?.url).toBe("https://docs.acme.dev/v2/start");
  });

  it("never proposes a site root or a non-http Location", async () => {
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "20210101000000", status: 301, url: original },
        { timestamp: "20200101000000", status: 301, url: original },
      ],
      byTimestamp: {
        "20210101000000": { status: 301, headers: { location: "https://docs.acme.dev/" }, body: "" },
        "20200101000000": { status: 301, headers: { location: "javascript:alert(1)" }, body: "" },
      },
    });
    const v = fakeVerifier({ "https://docs.acme.dev/": check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c).toBeNull();
    expect(v.calls).toEqual([]);
  });

  it("returns null when the CDX has no 3xx captures", async () => {
    const wayback = makeFakeWayback({ captures: [{ timestamp: "20210101000000", status: 200, url: original }] });
    const c = await archivedRedirect(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toBeNull();
  });

  const singleRedirect = (status: number, location: string, timestamp = "20210101000000") =>
    makeFakeWayback({
      captures: [{ timestamp, status, url: original }],
      byTimestamp: { [timestamp]: { status, headers: { location }, body: "" } },
    });

  it("only suggests a permanent redirect to an unrelated live site, at 0.60 without auto-apply", async () => {
    // A re-registered domain that redirected every page to a spam site.
    const spam = "https://best-casino-bonus.net/welcome";
    const wayback = singleRedirect(301, spam);
    const v = fakeVerifier({ [spam]: check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c).toEqual({ url: spam, confidence: 0.6, source: "archived-redirect", autoApply: false });
  });

  it.each([302, 303, 307])("never auto-applies a temporary %i redirect, even on the same domain", async (status) => {
    const login = "https://docs.acme.dev/login?next=%2Fguide";
    const wayback = singleRedirect(status, login);
    const v = fakeVerifier({ [login]: check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c).toEqual({ url: login, confidence: 0.6, source: "archived-redirect", autoApply: false });
  });

  it("does not auto-apply when the capture says 301 but the CDX listed a temporary status", async () => {
    const target = "https://docs.acme.dev/start";
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20210101000000", status: 302, url: original }],
      byTimestamp: { "20210101000000": { status: 301, headers: { location: target }, body: "" } },
    });
    const v = fakeVerifier({ [target]: check("alive") });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c?.autoApply).toBe(false);
    expect(c?.confidence).toBe(0.6);
  });

  it("prefers an older permanent same-domain redirect over a newer suggestion", async () => {
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "20220101000000", status: 302, url: original },
        { timestamp: "20190101000000", status: 308, url: original },
      ],
      byTimestamp: {
        "20220101000000": { status: 302, headers: { location: "https://docs.acme.dev/region/eu" }, body: "" },
        "20190101000000": { status: 308, headers: { location: "https://docs.acme.dev/start" }, body: "" },
      },
    });
    const v = fakeVerifier({
      "https://docs.acme.dev/region/eu": check("alive"),
      "https://docs.acme.dev/start": check("alive"),
    });
    const c = await archivedRedirect(ctxFor(makeFinding(), v, makePorts({ wayback })));
    expect(c).toEqual({
      url: "https://docs.acme.dev/start",
      confidence: 0.9,
      source: "archived-redirect",
      autoApply: true,
    });
  });

  it("ignores captures newer than a known takeover date", async () => {
    const spam = "https://best-casino-bonus.net/welcome";
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "20210101000000", status: 301, url: original },
        { timestamp: "20200801000000", status: 301, url: original },
      ],
      byTimestamp: {
        "20210101000000": { status: 301, headers: { location: spam }, body: "" },
        "20200801000000": { status: 301, headers: { location: "https://docs.acme.dev/start" }, body: "" },
      },
    });
    const v = fakeVerifier({ [spam]: check("alive"), "https://docs.acme.dev/start": check("alive") });
    const finding = makeFinding({
      linkedAt: new Date("2015-01-01T00:00:00Z"),
      evidence: { httpStatus: 404, rdapRegistrationDate: new Date("2020-06-01T00:00:00Z") },
    });
    expect(await archivedRedirect(ctxFor(finding, v, makePorts({ wayback })))).toBeNull();
    expect(v.calls).toEqual([]);
  });

  it("offers a capture taken before the takeover date", async () => {
    const other = "https://acme-docs.io/start";
    const wayback = singleRedirect(301, other, "20190101000000");
    const v = fakeVerifier({ [other]: check("alive") });
    const finding = makeFinding({
      linkedAt: new Date("2015-01-01T00:00:00Z"),
      evidence: { httpStatus: 404, rdapRegistrationDate: new Date("2020-06-01T00:00:00Z") },
    });
    const c = await archivedRedirect(ctxFor(finding, v, makePorts({ wayback })));
    expect(c).toEqual({ url: other, confidence: 0.6, source: "archived-redirect", autoApply: false });
  });

  it("does not treat a registration date older than linkedAt as a takeover", async () => {
    const other = "https://acme-docs.io/start";
    const wayback = singleRedirect(301, other, "20210101000000");
    const v = fakeVerifier({ [other]: check("alive") });
    const finding = makeFinding({
      linkedAt: new Date("2015-01-01T00:00:00Z"),
      evidence: { httpStatus: 404, rdapRegistrationDate: new Date("2005-01-01T00:00:00Z") },
    });
    const c = await archivedRedirect(ctxFor(finding, v, makePorts({ wayback })));
    expect(c?.url).toBe(other);
  });
});

describe("githubRename", () => {
  const original = "https://github.com/oldorg/widget/blob/main/README.md";
  const renamed = "https://github.com/neworg/widget2/blob/main/README.md";

  it("proposes the renamed repository URL at 0.90 when it is live", async () => {
    const github = makeMockGitHubClient({ resolvedOwner: "neworg", resolvedRepo: "widget2" });
    const v = fakeVerifier({ [renamed]: check("alive") });
    const c = await githubRename(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })));
    expect(c).toEqual({ url: renamed, confidence: 0.9, source: "github-rename", autoApply: true });
  });

  it("returns null when the repository was not renamed", async () => {
    const github = makeMockGitHubClient({});
    const v = fakeVerifier({});
    expect(await githubRename(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })))).toBeNull();
    expect(v.calls).toEqual([]);
  });

  it("returns null when the renamed URL is not live", async () => {
    const github = makeMockGitHubClient({ resolvedOwner: "neworg", resolvedRepo: "widget2" });
    const v = fakeVerifier({ [renamed]: check("ghost", { reasonCode: "http-404" }) });
    expect(await githubRename(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })))).toBeNull();
  });

  it("does not call GitHub for non-GitHub URLs", async () => {
    const resolveRename = vi.fn(async (o: string, r: string) => ({ owner: o, repo: r }));
    const github: GitHubClient = { ...makeMockGitHubClient({}), resolveRename };
    await githubRename(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ github })));
    expect(resolveRename).not.toHaveBeenCalled();
  });
});

describe("githubMove", () => {
  const original = "https://github.com/acme/widget/blob/main/docs/setup.md";
  const blob = (path: string): TreeEntry => ({ path, type: "blob", url: "" });

  it("proposes the new path of the same file at 0.75, never auto-applied", async () => {
    const github = makeMockGitHubClient({ treeEntries: [blob("README.md"), blob("docs/guides/setup.md")] });
    const moved = "https://github.com/acme/widget/blob/main/docs/guides/setup.md";
    const v = fakeVerifier({ [moved]: check("alive") });
    const c = await githubMove(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })));
    expect(c).toEqual({ url: moved, confidence: 0.75, source: "github-move", autoApply: false });
  });

  it("prefers the match that keeps the most of the original path", async () => {
    const github = makeMockGitHubClient({
      treeEntries: [blob("examples/setup.md"), blob("website/docs/setup.md")],
    });
    const best = "https://github.com/acme/widget/blob/main/website/docs/setup.md";
    const v = fakeVerifier({
      [best]: check("alive"),
      "https://github.com/acme/widget/blob/main/examples/setup.md": check("alive"),
    });
    const c = await githubMove(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })));
    expect(c?.url).toBe(best);
  });

  it("returns null when several paths match equally well", async () => {
    const github = makeMockGitHubClient({ treeEntries: [blob("a/setup.md"), blob("b/setup.md")] });
    const v = fakeVerifier({
      "https://github.com/acme/widget/blob/main/a/setup.md": check("alive"),
      "https://github.com/acme/widget/blob/main/b/setup.md": check("alive"),
    });
    expect(await githubMove(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })))).toBeNull();
  });

  it("falls back to the default branch when the original ref is gone", async () => {
    const github = makeMockGitHubClient({ treeEntries: [blob("docs/guides/setup.md")] });
    const head = "https://github.com/acme/widget/blob/HEAD/docs/guides/setup.md";
    const v = fakeVerifier({ [head]: check("alive") });
    const c = await githubMove(ctxFor(makeFinding({ canonicalUrl: original }), v, makePorts({ github })));
    expect(c?.url).toBe(head);
  });

  it("returns null when no file of that name exists", async () => {
    const github = makeMockGitHubClient({ treeEntries: [blob("docs/install.md")] });
    expect(await githubMove(ctxFor(makeFinding({ canonicalUrl: original }), fakeVerifier({}), makePorts({ github })))).toBeNull();
  });
});

describe("sitemapMatch", () => {
  const original = "https://docs.acme.dev/guide/getting-started";
  const archivedTitle = "<html><head><title>Getting Started | Acme Docs</title></head></html>";
  const waybackWithTitle = () =>
    makeFakeWayback({
      captures: [{ timestamp: "20200101000000", status: 200, url: original }],
      byTimestamp: { "20200101000000": { status: 200, headers: {}, body: archivedTitle } },
    });
  const urlset = (urls: string[]) =>
    `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
  const index = (urls: string[]) =>
    `<?xml version="1.0"?><sitemapindex>${urls.map((u) => `<sitemap><loc>${u}</loc></sitemap>`).join("")}</sitemapindex>`;
  const page = (title: string): Partial<TargetCheck> =>
    check("alive", { response: textResponse(200, `<html><title>${title}</title></html>`) });

  it("follows robots.txt to a sitemap index and proposes the best slug match, never auto-applied", async () => {
    const match = "https://docs.acme.dev/v2/getting-started";
    const http = makeRoutedHttp({
      "https://docs.acme.dev/robots.txt": { status: 200, body: "User-agent: *\nSitemap: https://docs.acme.dev/sm-index.xml\n" },
      "https://docs.acme.dev/sm-index.xml": { status: 200, body: index(["https://docs.acme.dev/sm-pages.xml"]) },
      "https://docs.acme.dev/sm-pages.xml": {
        status: 200,
        body: urlset(["https://docs.acme.dev/v2/install", match, "https://docs.acme.dev/blog/getting-started-with-acme-cloud"]),
      },
    });
    const v = fakeVerifier({
      [match]: page("Getting Started | Acme Docs"),
      "https://docs.acme.dev/blog/getting-started-with-acme-cloud": page("Blog"),
    });
    const c = await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })));
    expect(c?.url).toBe(match);
    expect(c?.source).toBe("sitemap");
    expect(c?.autoApply).toBe(false);
    expect(c?.confidence).toBeGreaterThanOrEqual(0.6);
    expect(c?.confidence).toBeLessThanOrEqual(0.85);
  });

  it("falls back to /sitemap.xml when robots.txt lists nothing", async () => {
    const match = "https://docs.acme.dev/v2/getting-started";
    const http = makeRoutedHttp({
      "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset([match]) },
    });
    const v = fakeVerifier({ [match]: page("Getting Started | Acme Docs") });
    const c = await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })));
    expect(c?.url).toBe(match);
  });

  it("rejects a match whose title differs from the archived title", async () => {
    const match = "https://docs.acme.dev/v2/getting-started";
    const http = makeRoutedHttp({ "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset([match]) } });
    const v = fakeVerifier({ [match]: page("Pricing plans for teams") });
    expect(await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })))).toBeNull();
  });

  it("never fetches sitemaps on other hosts or internal addresses listed in robots.txt", async () => {
    const http = makeRoutedHttp({
      "https://docs.acme.dev/robots.txt": {
        status: 200,
        body: "Sitemap: http://169.254.169.254/latest/meta-data\nSitemap: https://evil-sitemaps.net/sitemap.xml\nSitemap: file:///etc/passwd\n",
      },
    });
    await sitemapMatch(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ http, wayback: waybackWithTitle() })));
    expect(http.calls).toEqual(["https://docs.acme.dev/robots.txt", "https://docs.acme.dev/sitemap.xml"]);
  });

  it("sends every request through the SSRF guard", async () => {
    const http = makeRoutedHttp({});
    const dns = makeMockDnsResolver({ status: "ok", addresses: ["10.0.0.5"] });
    await sitemapMatch(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ http, dns, wayback: waybackWithTitle() })));
    expect(http.calls).toEqual([]);
  });

  it("ignores sitemap entries on other hosts", async () => {
    const http = makeRoutedHttp({
      "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset(["https://other.acme.dev/v2/getting-started"]) },
    });
    const v = fakeVerifier({ "https://other.acme.dev/v2/getting-started": page("Getting Started | Acme Docs") });
    expect(await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })))).toBeNull();
    expect(v.calls).toEqual([]);
  });

  it(`stops collecting after ${MAX_SITEMAP_URLS} URLs`, async () => {
    const filler = Array.from({ length: MAX_SITEMAP_URLS }, (_, i) => `https://docs.acme.dev/p/page-${i}`);
    const match = "https://docs.acme.dev/v2/getting-started";
    const http = makeRoutedHttp({
      "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset([...filler, match]) },
    });
    const v = fakeVerifier({ [match]: page("Getting Started | Acme Docs") });
    expect(await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })))).toBeNull();
  });

  it("follows sitemap indexes to depth 2 and no deeper", async () => {
    const http = makeRoutedHttp({
      "https://docs.acme.dev/sitemap.xml": { status: 200, body: index(["https://docs.acme.dev/d1.xml"]) },
      "https://docs.acme.dev/d1.xml": { status: 200, body: index(["https://docs.acme.dev/d2.xml"]) },
      "https://docs.acme.dev/d2.xml": { status: 200, body: index(["https://docs.acme.dev/d3.xml"]) },
      "https://docs.acme.dev/d3.xml": { status: 200, body: urlset(["https://docs.acme.dev/v2/getting-started"]) },
    });
    await sitemapMatch(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ http, wayback: waybackWithTitle() })));
    expect(http.calls).toContain("https://docs.acme.dev/d2.xml");
    expect(http.calls).not.toContain("https://docs.acme.dev/d3.xml");
  });

  it("ignores robots.txt content past the size limit", async () => {
    const padding = "#".repeat(MAX_ROBOTS_CHARS);
    const http = makeRoutedHttp({
      "https://docs.acme.dev/robots.txt": { status: 200, body: `${padding}\nSitemap: https://docs.acme.dev/late.xml\n` },
    });
    await sitemapMatch(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ http, wayback: waybackWithTitle() })));
    expect(http.calls).not.toContain("https://docs.acme.dev/late.xml");
  });

  it("fetches at most 5 matching pages", async () => {
    const matches = Array.from({ length: 8 }, (_, i) => `https://docs.acme.dev/v${i}/getting-started`);
    const http = makeRoutedHttp({ "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset(matches) } });
    const v = fakeVerifier({});
    await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })));
    expect(v.calls.length).toBe(5);
  });

  it("does not fetch pages when nothing matches the slug", async () => {
    const http = makeRoutedHttp({
      "https://docs.acme.dev/sitemap.xml": { status: 200, body: urlset(["https://docs.acme.dev/pricing"]) },
    });
    const v = fakeVerifier({});
    expect(await sitemapMatch(ctxFor(makeFinding(), v, makePorts({ http, wayback: waybackWithTitle() })))).toBeNull();
    expect(v.calls).toEqual([]);
  });
});

describe("snapshotPin", () => {
  const original = "https://docs.acme.dev/guide/getting-started";
  const linkedAt = new Date("2020-03-01T00:00:00Z");
  const goodPage: CaptureResponse = {
    status: 200,
    headers: { "content-type": "text/html" },
    body: "<html><head><title>Getting started</title></head><body><h1>Getting started</h1><p>Install the widget and run it.</p></body></html>",
  };
  const parkedPage: CaptureResponse = {
    status: 200,
    headers: { "content-type": "text/html" },
    body: `<html data-adblockkey="x"><head><title>Diese Website steht zum Verkauf!</title>
      <script src="//www.google.com/adsense/domains/caf.js"></script></head><body><div id="ads"></div></body></html>`,
  };
  const spamPage: CaptureResponse = {
    status: 200,
    headers: { "content-type": "text/html" },
    body: `<html><head><title>Online casino bonus</title></head><body><p>Online casino, free spins, poker,
      roulette, blackjack and slots. Claim your casino bonus and free spins now. Poker and roulette jackpot.</p></body></html>`,
  };
  const vampireFinding = (): Finding =>
    makeFinding({
      verdict: "vampire",
      reasonCode: "parked",
      confidence: 0.9,
      evidence: { rdapRegistrationDate: new Date("2022-06-01T00:00:00Z") },
    });
  const caps = (...timestamps: string[]): CdxCapture[] => timestamps.map((timestamp) => ({ timestamp, status: 200, url: original }));

  it("pins a ghost to the 200 capture closest to linkedAt at 0.90, auto-apply", async () => {
    const wayback = makeFakeWayback({ captures: [{ timestamp: "20200215120000", status: 200, url: original }] });
    const c = await snapshotPin(ctxFor(makeFinding({ linkedAt }), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({
      url: `https://web.archive.org/web/20200215120000/${original}`,
      confidence: 0.9,
      source: "snapshot-pin",
      autoApply: true,
    });
    expect(wayback.queries[0]?.options).toMatchObject({ statusFilter: [200], nearDate: linkedAt, sort: "closest" });
  });

  it("uses the newest 200 capture when linkedAt is unknown", async () => {
    const wayback = makeFakeWayback({ captures: [{ timestamp: "20230101000000", status: 200, url: original }] });
    await snapshotPin(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(wayback.queries[0]?.options).toMatchObject({ statusFilter: [200], sort: "newest" });
  });

  it("ignores captures with a malformed timestamp or non-200 status", async () => {
    const wayback = makeFakeWayback({
      captures: [
        { timestamp: "2020/../../x", status: 200, url: original },
        { timestamp: "20200101000000", status: 404, url: original },
      ],
    });
    expect(await snapshotPin(ctxFor(makeFinding(), fakeVerifier({}), makePorts({ wayback })))).toBeNull();
  });

  it("does not pin zombie/content-drift unless fix.pinDrift is true", async () => {
    const wayback = makeFakeWayback({ captures: [{ timestamp: "20200215120000", status: 200, url: original }] });
    const finding = makeFinding({ verdict: "zombie", reasonCode: "content-drift", linkedAt });
    expect(await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })))).toBeNull();
    expect(wayback.queries).toEqual([]);
  });

  it("pins zombie/content-drift to the séance snapshot when fix.pinDrift is true", async () => {
    const wayback = makeFakeWayback({});
    const finding = makeFinding({
      verdict: "zombie",
      reasonCode: "content-drift",
      linkedAt,
      evidence: {
        seance: {
          snapshotTimestamp: "20200301000000",
          snapshotUrl: `https://web.archive.org/web/20200301000000id_/${original}`,
          drift: 0.8,
          liveText: "",
          archiveText: "",
          wordDiff: "",
        },
      },
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback }), { fix: { pinDrift: true } }));
    expect(c).toEqual({
      url: `https://web.archive.org/web/20200301000000/${original}`,
      confidence: 0.9,
      source: "snapshot-pin",
      autoApply: true,
    });
  });

  it("pins a vampire to the last capture before the domain changed hands", async () => {
    const registered = new Date("2022-06-01T00:00:00Z");
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20220401000000", status: 200, url: original }],
      byTimestamp: { "20220401000000": goodPage },
    });
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      evidence: { rdapRegistrationDate: registered },
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({
      url: `https://web.archive.org/web/20220401000000/${original}`,
      confidence: 0.9,
      source: "snapshot-pin",
      autoApply: true,
    });
    expect(wayback.queries[0]?.options).toMatchObject({ statusFilter: [200], before: registered, sort: "newest" });
  });

  it("pins a vampire to linkedAt when the registration date is older than the link", async () => {
    // Registered 2005, linked 2015, parked since 2020.
    const linked = new Date("2015-05-01T00:00:00Z");
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20150420000000", status: 200, url: original }],
      byTimestamp: { "20150420000000": goodPage },
    });
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "parked",
      confidence: 0.9,
      linkedAt: linked,
      evidence: { rdapRegistrationDate: new Date("2005-01-01T00:00:00Z") },
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })));
    expect(c?.url).toBe(`https://web.archive.org/web/20150420000000/${original}`);
    expect(wayback.queries[0]?.options).toMatchObject({ before: linked, sort: "newest" });
  });

  it("pins a vampire to the registration date when it is after linkedAt", async () => {
    const registered = new Date("2022-06-01T00:00:00Z");
    const wayback = makeFakeWayback({
      captures: [{ timestamp: "20220401000000", status: 200, url: original }],
      byTimestamp: { "20220401000000": goodPage },
    });
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      linkedAt: new Date("2018-01-01T00:00:00Z"),
      evidence: { rdapRegistrationDate: registered },
    });
    await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })));
    expect(wayback.queries[0]?.options).toMatchObject({ before: registered });
  });

  it("proposes unlink for a vampire with no pre-takeover capture", async () => {
    const wayback = makeFakeWayback({ captures: [] });
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      evidence: { rdapRegistrationDate: new Date("2022-06-01T00:00:00Z") },
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({ url: "", confidence: 0.9, source: "unlink", autoApply: true });
  });

  it("does not raise a vampire fix above the finding's own confidence", async () => {
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.6,
      unverified: true,
      evidence: {},
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts()));
    expect(c).toEqual({ url: "", confidence: 0.6, source: "unlink", autoApply: true });
  });

  it("skips a parked capture before the takeover and pins an older good one", async () => {
    const wayback = makeFakeWayback({
      captures: caps("20220501000000", "20210101000000"),
      byTimestamp: { "20220501000000": parkedPage, "20210101000000": goodPage },
    });
    const c = await snapshotPin(ctxFor(vampireFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({
      url: `https://web.archive.org/web/20210101000000/${original}`,
      confidence: 0.9,
      source: "snapshot-pin",
      autoApply: true,
    });
    expect(wayback.fetched).toEqual(["20220501000000", "20210101000000"]);
  });

  it("skips a capture that the hijack detection calls spam", async () => {
    const wayback = makeFakeWayback({
      captures: caps("20220501000000", "20210101000000"),
      byTimestamp: { "20220501000000": spamPage, "20210101000000": goodPage },
    });
    const c = await snapshotPin(ctxFor(vampireFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c?.url).toBe(`https://web.archive.org/web/20210101000000/${original}`);
  });

  it("reads at most three captures for one finding, then unlinks", async () => {
    const wayback = makeFakeWayback({
      captures: caps("20220501000000", "20220401000000", "20220301000000", "20220201000000"),
      byTimestamp: {
        "20220501000000": parkedPage,
        "20220401000000": parkedPage,
        "20220301000000": parkedPage,
        "20220201000000": goodPage,
      },
    });
    const c = await snapshotPin(ctxFor(vampireFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({ url: "", confidence: 0.9, source: "unlink", autoApply: true });
    expect(wayback.fetched).toEqual(["20220501000000", "20220401000000", "20220301000000"]);
  });

  it("unlinks when every capture before the takeover is parked", async () => {
    const wayback = makeFakeWayback({
      captures: caps("20220501000000", "20210101000000"),
      byTimestamp: { "20220501000000": parkedPage, "20210101000000": parkedPage },
    });
    const c = await snapshotPin(ctxFor(vampireFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({ url: "", confidence: 0.9, source: "unlink", autoApply: true });
  });

  it("unlinks when the archive cannot read the capture", async () => {
    const wayback = makeFakeWayback({ captures: caps("20220501000000") });
    const c = await snapshotPin(ctxFor(vampireFinding(), fakeVerifier({}), makePorts({ wayback })));
    expect(c).toEqual({ url: "", confidence: 0.9, source: "unlink", autoApply: true });
  });

  it("keeps the seance capture of a hijacked page without reading it again", async () => {
    const wayback = makeFakeWayback({ captures: caps("20220501000000") });
    const finding = makeFinding({
      verdict: "vampire",
      reasonCode: "page-hijacked",
      confidence: 0.9,
      evidence: {
        seance: {
          snapshotTimestamp: "20200301000000",
          snapshotUrl: `https://web.archive.org/web/20200301000000id_/${original}`,
          drift: 0.9,
          liveText: "",
          archiveText: "",
          wordDiff: "",
        },
      },
    });
    const c = await snapshotPin(ctxFor(finding, fakeVerifier({}), makePorts({ wayback })));
    expect(c?.url).toBe(`https://web.archive.org/web/20200301000000/${original}`);
    expect(wayback.fetched).toEqual([]);
    expect(wayback.queries).toEqual([]);
  });
});
