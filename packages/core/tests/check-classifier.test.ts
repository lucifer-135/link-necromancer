/**
 * Classifier pipeline (core-engine task 14) and the checkUrls contract,
 * all offline through a URL-routed fake network.
 */

import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { checkUrl, checkUrls, createClassifier, createTargetVerifier } from "../src/check/index.js";
import { InMemoryCache } from "../src/cache/index.js";
import { resolveConfig } from "../src/config.js";
import { NecroError } from "../src/config.js";
import { Scheduler } from "../src/scheduler/index.js";
import { resurrect } from "../src/resurrect/index.js";
import { resolveCandidates } from "../src/check/precedence.js";
import { sketchText } from "../src/lock/minhash.js";
import { extractMainText } from "../src/seance/readability.js";
import type { LockEntry } from "../src/lock/types.js";
import type { Finding } from "../src/types.js";
import { fakeNet, html, page, redirect, type Route } from "./support/fake-net.js";

const NOT_FOUND: Route = { status: 404, body: "" };

/** Route table plus a 404 for every other URL (soft-404 probes land there). */
function net(routes: Record<string, Route | ((url: string) => Route | Promise<Route>)>, extra = {}) {
  return fakeNet({ routes, fallback: NOT_FOUND, ...extra });
}

function verdictOf(f: Finding): string {
  return `${f.verdict}/${f.reasonCode}`;
}

describe("classifier: one verdict per signal", () => {
  it("alive/ok for a clean 200 page", async () => {
    const n = net({ "https://acme.dev/docs": html(page("docs")) });
    const f = await checkUrl("https://acme.dev/docs", {}, n.ports);
    expect(verdictOf(f)).toBe("alive/ok");
    expect(f.confidence).toBe(1);
    expect(f.evidence.httpStatus).toBe(200);
    expect(f.occurrences).toEqual([]);
    expect(f.fixes).toEqual([]);
  });

  it("ghost/http-404 and ghost/http-410", async () => {
    const n = net({ "https://acme.dev/gone": { status: 410 } });
    expect(verdictOf(await checkUrl("https://acme.dev/missing", {}, n.ports))).toBe("ghost/http-404");
    expect(verdictOf(await checkUrl("https://acme.dev/gone", {}, n.ports))).toBe("ghost/http-410");
  });

  it("vampire/domain-available when DNS says NXDOMAIN and RDAP has no record", async () => {
    const n = net({}, { dns: { "lapsed.dev": { status: "nxdomain" } }, rdap: { "lapsed.dev": { status: "notFound" } } });
    const f = await checkUrl("https://lapsed.dev/x", {}, n.ports);
    expect(verdictOf(f)).toBe("vampire/domain-available");
    expect(f.confidence).toBe(0.95);
    expect(n.requests).toEqual([]);
  });

  it("ghost/dns-nxdomain when the domain is registered but does not resolve", async () => {
    const registered = { status: "registered" as const, registrationDate: null, expirationDate: null, nameservers: [] };
    const n = net({}, { dns: { "broken.dev": { status: "nxdomain" } }, rdap: { "broken.dev": registered } });
    expect(verdictOf(await checkUrl("https://broken.dev/x", {}, n.ports))).toBe("ghost/dns-nxdomain");
  });

  it("unknown/skipped without network for reserved names, other schemes and private addresses", async () => {
    const n = net({}, { dns: { "intranet.acme.dev": { status: "ok", addresses: ["10.0.0.5"] } } });
    const [reserved, mail, internal, literal] = await checkUrls(
      [
        { url: "https://example.com/a" },
        { url: "mailto:someone@acme.dev" },
        { url: "https://intranet.acme.dev/" },
        { url: "http://169.254.169.254/latest/meta-data" },
      ],
      {},
      n.ports,
    );
    for (const f of [reserved, mail, internal, literal]) expect(verdictOf(f!)).toBe("unknown/skipped");
    expect(internal!.evidence.ssrfRejected).toBe(true);
    expect(literal!.evidence.ssrfRejected).toBe(true);
    expect(n.requests).toEqual([]);
  });

  it("ignoreUrls wildcards skip a URL before any network access", async () => {
    const n = net({ "https://acme.dev/keep": html(page("keep")) });
    const [ignored, kept] = await checkUrls(
      [{ url: "https://acme.dev/private/x" }, { url: "https://acme.dev/keep" }],
      { ignoreUrls: ["https://acme.dev/private/*"] },
      n.ports,
    );
    expect(verdictOf(ignored!)).toBe("unknown/skipped");
    expect(verdictOf(kept!)).toBe("alive/ok");
    expect(n.requests.some((u) => u.includes("/private/"))).toBe(false);
  });

  it("vampire/parked when the nameservers belong to a parking provider", async () => {
    const n = net({ "https://parked.dev/": html(page("welcome")) }, { ns: { "parked.dev": ["ns1.sedoparking.com"] } });
    const f = await checkUrl("https://parked.dev/", {}, n.ports);
    expect(verdictOf(f)).toBe("vampire/parked");
    expect(f.evidence.parkingNs).toBe(true);
  });

  it("vampire/hostile-redirect when a cross-domain redirect lands on a parked page", async () => {
    const n = net(
      {
        "https://old-project.dev/docs": redirect(301, "https://lander.dev/?d=old-project.dev"),
        "https://lander.dev/?d=old-project.dev": html("<html><head><title>This domain is for sale</title></head><body>x</body></html>"),
      },
    );
    const f = await checkUrl("https://old-project.dev/docs", {}, n.ports);
    expect(verdictOf(f)).toBe("vampire/hostile-redirect");
    expect(f.confidence).toBe(0.85);
  });

  it("zombie/soft-404 when an unknown sibling path returns the same page", async () => {
    const body = html(page("notfound"));
    const n = fakeNet({ routes: {}, fallback: body });
    const f = await checkUrl("https://acme.dev/deep/page", {}, n.ports);
    expect(verdictOf(f)).toBe("zombie/soft-404");
    expect(f.evidence.softProbeStatus).toBe(200);
  });

  it("zombie/redirect-to-root when a deep link lands on the home page", async () => {
    const n = net({
      "https://acme.dev/guide/install": redirect(302, "https://acme.dev/"),
      "https://acme.dev/": html(page("home")),
    });
    expect(verdictOf(await checkUrl("https://acme.dev/guide/install", {}, n.ports))).toBe("zombie/redirect-to-root");
  });

  it("zombie/fragment-missing per fragment, sharing one page fetch", async () => {
    const body = `<html><body><h2 id="install">Install</h2><p>${page("w", 30)}</p></body></html>`;
    const n = net({ "https://acme.dev/docs": html(body) });
    const [found, missing, none] = await checkUrls(
      [{ url: "https://acme.dev/docs#install" }, { url: "https://acme.dev/docs#removed" }, { url: "https://acme.dev/docs" }],
      {},
      n.ports,
    );
    expect(found!.fragment).toBe("install");
    expect(verdictOf(found!)).toBe("alive/ok");
    expect(missing!.fragment).toBe("removed");
    expect(verdictOf(missing!)).toBe("zombie/fragment-missing");
    expect(none!.fragment).toBeUndefined();
    expect(n.count("https://acme.dev/docs")).toBe(1);
  });

  it("wanderer/permanent-redirect and wanderer/https-upgrade", async () => {
    const n = net({
      "https://acme.dev/old": redirect(301, "https://acme.dev/new"),
      "https://acme.dev/new": html(page("new")),
      "http://plain.dev/a": redirect(301, "https://plain.dev/a"),
      "https://plain.dev/a": html(page("a")),
    });
    const [moved, upgraded] = await checkUrls([{ url: "https://acme.dev/old" }, { url: "http://plain.dev/a" }], {}, n.ports);
    expect(verdictOf(moved!)).toBe("wanderer/permanent-redirect");
    expect(verdictOf(upgraded!)).toBe("wanderer/https-upgrade");
  });

  it("GitHub repository tab anchors (#readme, #...-ov-file) are not missing fragments", async () => {
    const repoPage = `<html><body><nav><a href="#readme-ov-file">Readme</a></nav><p>${page("repo", 40)}</p></body></html>`;
    const n = net({ "https://github.com/acme/tool": html(repoPage) });
    const findings = await checkUrls(
      ["#readme", "#MIT-1-ov-file", "#security-ov-file", "#installation"].map((f) => ({
        url: `https://github.com/acme/tool${f}`,
      })),
      {},
      n.ports,
    );
    expect(findings.map(verdictOf)).toEqual(["alive/ok", "alive/ok", "alive/ok", "zombie/fragment-missing"]);
  });

  it("a .git repository link that GitHub redirects to the repository page is alive", async () => {
    const n = net({
      "https://github.com/acme/tool.git": redirect(301, "https://github.com/acme/tool"),
      "https://github.com/acme/tool": html(page("tool")),
    });
    const f = await checkUrl("https://github.com/acme/tool.git", {}, n.ports);
    expect(verdictOf(f)).toBe("alive/ok");
    expect(f.fixes).toEqual([]);
  });
});

describe("classifier: bot walls are never dead", () => {
  it("namespace-available is the weakest vampire reason", () => {
    const winner = resolveCandidates([
      { verdict: "vampire", reasonCode: "namespace-available", confidence: 0.6 },
      { verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.6 },
    ]);
    expect(winner.reasonCode).toBe("domain-reregistered");
  });

  it("property: 403, 429, 999, 5xx and timeouts never give ghost or vampire", async () => {
    const statuses = fc.oneof(
      fc.constantFrom<number | "timeout">(403, 429, 999, "timeout"),
      fc.integer({ min: 500, max: 599 }),
    );
    await fc.assert(
      fc.asyncProperty(statuses, async (status) => {
        const n = fakeNet({
          fallback: () => {
            if (status === "timeout") throw Object.assign(new Error("timed out"), { code: "UND_ERR_HEADERS_TIMEOUT" });
            return { status };
          },
        });
        const classifier = createClassifier(n.ports, {
          config: resolveConfig({}),
          scheduler: new Scheduler(),
          cache: new InMemoryCache(),
          sleep: async () => undefined,
        });
        const { finding } = await classifier.classify("https://acme.dev/x", undefined, []);
        expect(finding.verdict).toBe("unknown");
        expect(n.requests.length).toBe(3); // first attempt + 2 retries
      }),
      { numRuns: 40 },
    );
  });
});

describe("checkUrls contract", () => {
  const linkedAt = new Date("2021-03-01T00:00:00Z");
  const archived = page("then", 60, "Then");

  function seanceNet(live: string) {
    return net(
      { "https://acme.dev/post": html(live) },
      {
        cdx: () => [{ timestamp: "20210301000000", status: 200, url: "https://acme.dev/post" }],
        captures: {
          "20210301000000/https://acme.dev/post": {
            status: 200,
            headers: { "content-type": "text/html" },
            body: archived,
          },
        },
      },
    );
  }

  it("runs the séance for a 200 page with linkedAt and fills evidence.seance even without drift", async () => {
    const n = seanceNet(archived);
    const [f] = await checkUrls([{ url: "https://acme.dev/post", linkedAt }], {}, n.ports);
    expect(verdictOf(f!)).toBe("alive/ok");
    expect(f!.evidence.seance?.drift).toBe(0);
    expect(f!.evidence.seance?.snapshotTimestamp).toBe("20210301000000");
  });

  it("reports content drift with the confidence of a capture taken on the link date", async () => {
    const n = seanceNet(page("now", 60, "Now"));
    const [f] = await checkUrls([{ url: "https://acme.dev/post", linkedAt }], {}, n.ports);
    expect(verdictOf(f!)).toBe("zombie/content-drift");
    expect(f!.confidence).toBeCloseTo(1, 5);
  });

  it("does not run the séance when it is disabled", async () => {
    const n = seanceNet(archived);
    const [f] = await checkUrls([{ url: "https://acme.dev/post", linkedAt }], { seance: { enabled: false } }, n.ports);
    expect(f!.evidence.seance).toBeUndefined();
    expect(n.cdxQueries).toEqual([]);
  });

  it("a domain registered after linkedAt with no capture is an unverified vampire", async () => {
    const rereg = {
      status: "registered" as const,
      registrationDate: new Date("2023-01-01T00:00:00Z"),
      expirationDate: null,
      nameservers: [],
    };
    const n = net({ "https://acme.dev/post": html(page("casino")) }, { rdap: { "acme.dev": rereg } });
    const [f] = await checkUrls([{ url: "https://acme.dev/post", linkedAt }], {}, n.ports);
    expect(verdictOf(f!)).toBe("vampire/domain-reregistered");
    expect(f!.confidence).toBe(0.6);
    expect(f!.unverified).toBe(true);
    expect(f!.reRegistrationSignal).toBe(true);
  });

  it("looks up RDAP once per registrable domain", async () => {
    const n = net({
      "https://a.acme.dev/1": html(page("one")),
      "https://b.acme.dev/2": html(page("two")),
      "https://acme.dev/3": html(page("three")),
    });
    await checkUrls(
      ["https://a.acme.dev/1", "https://b.acme.dev/2", "https://acme.dev/3"].map((url) => ({ url, linkedAt })),
      { seance: { enabled: false } },
      n.ports,
    );
    expect(n.rdapLookups).toEqual(["acme.dev"]);
  });

  it("resolves unfinished targets as unknown/timeout when the signal aborts, and never rejects", async () => {
    const controller = new AbortController();
    const n = fakeNet({
      routes: { "https://fast.dev/": html(page("fast")) },
      fallback: (_url, opts) =>
        new Promise<Route>((_resolve, reject) => {
          opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          setTimeout(() => controller.abort(), 20);
        }),
    });
    const findings = await checkUrls(
      [{ url: "https://slow.dev/a" }, { url: "https://slow.dev/b#part" }],
      {},
      n.ports,
      { signal: controller.signal },
    );
    expect(findings.map(verdictOf)).toEqual(["unknown/timeout", "unknown/timeout"]);
    expect(findings[1]!.fragment).toBe("part");
  });

  it("an already aborted signal gives unknown/timeout without any request", async () => {
    const controller = new AbortController();
    controller.abort();
    const n = net({ "https://acme.dev/": html(page("x")) });
    const [f] = await checkUrls([{ url: "https://acme.dev/" }], {}, n.ports, { signal: controller.signal });
    expect(verdictOf(f!)).toBe("unknown/timeout");
    expect(n.requests).toEqual([]);
  });

  it("shares the runtime cache: a second call makes no request", async () => {
    const n = net({ "https://acme.dev/docs": html(page("docs")) });
    const cache = new InMemoryCache();
    await checkUrls([{ url: "https://acme.dev/docs" }], {}, n.ports, { cache });
    const before = n.requests.length;
    const [again] = await checkUrls([{ url: "https://acme.dev/docs" }], {}, n.ports, { cache });
    expect(verdictOf(again!)).toBe("alive/ok");
    expect(n.requests.length).toBe(before);
  });

  it("does not cache a bot-wall answer", async () => {
    let calls = 0;
    const n = fakeNet({
      routes: {
        "https://acme.dev/docs": () => {
          calls++;
          return calls <= 3 ? { status: 503 } : html(page("docs"));
        },
      },
      fallback: NOT_FOUND,
    });
    const cache = new InMemoryCache();
    const classifier = () =>
      createClassifier(n.ports, { config: resolveConfig({}), scheduler: new Scheduler(), cache, sleep: async () => undefined });
    expect((await classifier().classify("https://acme.dev/docs", undefined, [])).finding.verdict).toBe("unknown");
    expect((await classifier().classify("https://acme.dev/docs", undefined, [])).finding.verdict).toBe("alive");
  });

  it("adds lock drift from Runtime.lockReference", async () => {
    const then = page("then", 60, "Then");
    const entry: LockEntry = {
      linkedAt: null,
      recordedAt: "2022-01-01",
      finalUrl: "https://acme.dev/post",
      title: "Then",
      fingerprint: sketchText(extractMainText(then)),
      snapshot: null,
    };
    const n = net({ "https://acme.dev/post": html(page("now", 60, "Now")) });
    const [f] = await checkUrls([{ url: "https://acme.dev/post" }], {}, n.ports, {
      lockReference: { get: (u) => (u === "https://acme.dev/post" ? entry : undefined) },
    });
    expect(f!.evidence.reference).toMatchObject({ source: "links.lock", recordedAt: "2022-01-01", titleThen: "Then", titleNow: "Now" });
    expect(f!.evidence.reference!.drift).toBeGreaterThan(0.9);
    expect(verdictOf(f!)).toBe("zombie/content-drift");
    expect(f!.evidence.seance).toBeUndefined();
  });

  it("calls onFinding once per target", async () => {
    const n = net({ "https://acme.dev/a": html(page("a")) });
    const seen: string[] = [];
    await checkUrls([{ url: "https://acme.dev/a" }, { url: "https://acme.dev/b" }], {}, n.ports, {
      onFinding: (f) => seen.push(verdictOf(f)),
    });
    expect(seen.sort()).toEqual(["alive/ok", "ghost/http-404"]);
  });

  it("rejects an invalid config before any network activity", async () => {
    const n = net({});
    await expect(checkUrls([{ url: "https://acme.dev/" }], { seance: { driftThreshold: 2 } }, n.ports)).rejects.toBeInstanceOf(
      NecroError,
    );
    expect(n.requests).toEqual([]);
    expect(n.resolved).toEqual([]);
  });
});

describe("resurrection verifier on the full classifier", () => {
  it("the verifier reports a parked page as vampire and a soft-404 page as zombie", async () => {
    const n = fakeNet({
      routes: {
        "https://acme.dev/for-sale": html("<html><head><title>This domain is for sale</title></head><body>x</body></html>"),
      },
      fallback: html(page("same")),
    });
    const verify = createTargetVerifier(n.ports, {});
    expect((await verify("https://acme.dev/for-sale")).verdict).toBe("vampire");
    expect((await verify("https://acme.dev/deep/link")).reasonCode).toBe("soft-404");
  });

  it("resurrect never proposes a live redirect to a parked page", async () => {
    const n = net({
      "https://acme.dev/old": redirect(301, "https://acme.dev/new"),
      "https://acme.dev/new": html("<html><head><title>This domain is for sale</title></head><body>x</body></html>"),
    });
    const wanderer: Finding = {
      canonicalUrl: "https://acme.dev/old",
      fragment: undefined,
      occurrences: [],
      verdict: "wanderer",
      reasonCode: "permanent-redirect",
      confidence: 0.9,
      unverified: false,
      evidence: {},
      fixes: [],
      candidates: [],
      reRegistrationSignal: false,
    };
    expect(await resurrect(wanderer, n.ports, {})).toEqual([]);
  });

  it("resurrect proposes a live redirect to a healthy page", async () => {
    const n = net({
      "https://acme.dev/old": redirect(301, "https://acme.dev/new"),
      "https://acme.dev/new": html(page("new")),
    });
    const ghost: Finding = {
      canonicalUrl: "https://acme.dev/old",
      fragment: undefined,
      occurrences: [],
      verdict: "wanderer",
      reasonCode: "permanent-redirect",
      confidence: 0.9,
      unverified: false,
      evidence: {},
      fixes: [],
      candidates: [],
      reRegistrationSignal: false,
    };
    expect(await resurrect(ghost, n.ports, {})).toEqual([
      { url: "https://acme.dev/new", confidence: 0.98, source: "live-redirect", autoApply: true },
    ]);
  });
});
