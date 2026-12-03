/**
 * Evidence.finalUrl: where a redirect leads. Set whenever there was a
 * redirect, to the last URL that answered, without credentials; written by
 * every report format; and part of the cached page check, so entries cached
 * before it existed are not reused.
 */

import { describe, expect, it } from "vitest";
import { checkUrl } from "../src/check/index.js";
import { httpCheck } from "../src/check/http-check.js";
import { InMemoryCache, cacheKeys } from "../src/cache/index.js";
import { formatReport } from "../src/report/index.js";
import type { Finding, Occurrence } from "../src/types.js";
import { fakeNet, html, page, redirect, type Route } from "./support/fake-net.js";

const NOT_FOUND: Route = { status: 404, body: "" };

function net(routes: Record<string, Route>) {
  return fakeNet({ routes, fallback: NOT_FOUND });
}

const scheduler = { run: <T>(_host: string, fn: () => Promise<T>): Promise<T> => fn() };

describe("httpCheck evidence.finalUrl", () => {
  it("is the last URL that answered after a redirect", async () => {
    const n = net({
      "https://acme.dev/old": redirect(301, "https://acme.dev/new"),
      "https://acme.dev/new": html(page("new")),
    });
    const r = await httpCheck("https://acme.dev/old", n.ports, scheduler);
    expect(r.evidence.redirectChain).toEqual([{ url: "https://acme.dev/old", status: 301 }]);
    expect(r.evidence.finalUrl).toBe("https://acme.dev/new");
  });

  it("follows several hops and records the last one", async () => {
    const n = net({
      "https://acme.dev/a": redirect(302, "https://acme.dev/b"),
      "https://acme.dev/b": redirect(301, "https://docs.acme.dev/c"),
      "https://docs.acme.dev/c": { status: 404 },
    });
    const r = await httpCheck("https://acme.dev/a", n.ports, scheduler);
    expect(r.evidence.finalUrl).toBe("https://docs.acme.dev/c");
    expect(r.evidence.httpStatus).toBe(404);
  });

  it("drops credentials from the final URL", async () => {
    const n = net({
      "https://acme.dev/login": redirect(302, "https://user:secret@acme.dev/home?q=1#top"),
      "https://user:secret@acme.dev/home?q=1#top": html(page("home")),
    });
    const r = await httpCheck("https://acme.dev/login", n.ports, scheduler);
    expect(r.evidence.finalUrl).toBe("https://acme.dev/home?q=1#top");
    expect(JSON.stringify(r.evidence)).not.toContain("secret@");
  });

  it("is the last URL that answered when a later hop fails", async () => {
    const n = fakeNet({
      routes: { "https://acme.dev/x": redirect(301, "https://down.acme.dev/x") },
      dns: { "down.acme.dev": { status: "ok", addresses: ["10.0.0.1"] } },
    });
    const r = await httpCheck("https://acme.dev/x", n.ports, scheduler);
    expect(r.evidence.ssrfRejected).toBe(true);
    expect(r.evidence.finalUrl).toBe("https://acme.dev/x");
  });

  it("is absent without a redirect", async () => {
    const n = net({ "https://acme.dev/page": html(page("page")) });
    const r = await httpCheck("https://acme.dev/page", n.ports, scheduler);
    expect(r.evidence).not.toHaveProperty("finalUrl");
  });
});

describe("checkUrl evidence.finalUrl", () => {
  it("reaches the finding", async () => {
    const n = net({
      "https://acme.dev/old": redirect(308, "https://acme.dev/new"),
      "https://acme.dev/new": html(page("new")),
    });
    const f = await checkUrl("https://acme.dev/old", {}, n.ports);
    expect(f.verdict).toBe("wanderer");
    expect(f.evidence.finalUrl).toBe("https://acme.dev/new");
  });

  it("ignores a page check cached before finalUrl existed", async () => {
    const url = "https://acme.dev/old";
    const cache = new InMemoryCache();
    await cache.set(
      cacheKeys.http(url),
      {
        version: 1,
        page: {
          candidates: [{ verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.9 }],
          evidence: { httpStatus: 200, redirectChain: [{ url, status: 301 }] },
          finalUrl: "https://acme.dev/new",
          redirectChain: [{ url, status: 301 }],
          pageChecks: false,
          resolved: true,
        },
      },
      60_000,
    );
    const n = net({
      [url]: redirect(301, "https://acme.dev/new"),
      "https://acme.dev/new": html(page("new")),
    });
    const f = await checkUrl(url, {}, n.ports, { cache });
    expect(n.count(url)).toBe(1);
    expect(f.evidence.finalUrl).toBe("https://acme.dev/new");

    // The fresh entry is reused.
    const again = await checkUrl(url, {}, n.ports, { cache });
    expect(n.count(url)).toBe(1);
    expect(again.evidence.finalUrl).toBe("https://acme.dev/new");
  });
});

function occurrence(): Occurrence {
  return {
    url: "https://acme.dev/old",
    rawUrl: "https://acme.dev/old",
    canonicalUrl: "https://acme.dev/old",
    fragment: undefined,
    file: "README.md",
    line: 3,
    col: 5,
    byteRange: { start: 10, end: 30 },
    nodeRange: { start: 5, end: 31 },
    kind: "inline-link",
    linkText: "old",
    linkedAt: undefined,
  };
}

function redirected(): Finding {
  return {
    canonicalUrl: "https://acme.dev/old",
    fragment: undefined,
    occurrences: [occurrence()],
    verdict: "wanderer",
    reasonCode: "permanent-redirect",
    confidence: 0.9,
    unverified: false,
    evidence: {
      httpStatus: 200,
      redirectChain: [{ url: "https://acme.dev/old", status: 301 }],
      finalUrl: "https://acme.dev/new`path",
    },
    fixes: [],
    candidates: [{ verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.9 }],
    reRegistrationSignal: false,
  };
}

describe("report formats carry finalUrl", () => {
  it("json", () => {
    const [entry] = JSON.parse(formatReport([redirected()], "json", {})) as Array<{ evidence: { finalUrl: string } }>;
    expect(entry!.evidence.finalUrl).toBe("https://acme.dev/new`path");
  });

  it("sarif: property bag and message", () => {
    const log = JSON.parse(formatReport([redirected()], "sarif", {})) as {
      runs: Array<{ results: Array<{ message: { text: string }; properties: Record<string, unknown> }> }>;
    };
    const result = log.runs[0]!.results[0]!;
    expect(result.properties["necro/finalUrl"]).toBe("https://acme.dev/new`path");
    expect(result.message.text).toContain("Redirects to https://acme.dev/new`path");
  });

  it("sarif: null when there was no redirect", () => {
    const f = redirected();
    delete f.evidence.finalUrl;
    delete f.evidence.redirectChain;
    const log = JSON.parse(formatReport([f], "sarif", {})) as {
      runs: Array<{ results: Array<{ message: { text: string }; properties: Record<string, unknown> }> }>;
    };
    expect(log.runs[0]!.results[0]!.properties["necro/finalUrl"]).toBeNull();
    expect(log.runs[0]!.results[0]!.message.text).not.toContain("Redirects to");
  });

  it("markdown: an inert code span", () => {
    const md = formatReport([redirected()], "markdown", {});
    expect(md).toContain("  - Redirects to `` https://acme.dev/new`path ``");
  });

  it("patch: the preamble names where an unverified finding redirects", () => {
    const content = "x [old](https://acme.dev/old)\n";
    const start = content.indexOf("https://");
    const o: Occurrence = {
      ...occurrence(),
      line: 1,
      byteRange: { start, end: start + "https://acme.dev/old".length },
      nodeRange: { start: 2, end: content.length - 1 },
    };
    const f: Finding = {
      ...redirected(),
      occurrences: [o],
      unverified: true,
      evidence: { ...redirected().evidence, finalUrl: "https://acme.dev/new" },
      fixes: [{ url: "https://acme.dev/new", confidence: 0.98, source: "live-redirect", autoApply: true }],
    };
    const patch = formatReport([f], "patch", {}, new Map([["README.md", new TextEncoder().encode(content)]]));
    const preamble = patch.slice(0, patch.indexOf("diff --git"));
    expect(preamble).toContain("redirects to https://acme.dev/new");
    expect(patch).toContain("+x [old](https://acme.dev/new)");
  });
});
