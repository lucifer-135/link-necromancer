/**
 * Core gaps reported by the surfaces: the never-checked rule, reserved
 * subdomains, Octokit logging, unsupported-type reports in file selection,
 * isScannableFile, recallThen, the URL-keyed mock HTTP client and the
 * extra ./node exports.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockAgent, fetch as undiciFetch } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as core from "../src/index.js";
import * as pure from "../src/pure.js";
import * as node from "../src/node/index.js";
import * as testing from "../src/testing.js";
import { createGitHubClient } from "../src/ports/github-impl.js";
import type { HttpRequestOptions } from "../src/ports/http.js";
import type { CaptureResponse, CdxCapture, CdxQueryOptions, WaybackClient } from "../src/ports/wayback.js";

describe("isReservedName", () => {
  it.each([
    "example.com",
    "www.example.com",
    "docs.example.org",
    "a.b.example.net",
    "WWW.Example.COM",
    "example.dev",
    "api.example.io",
    "localhost",
    "app.localhost",
    "site.test",
    "x.invalid",
  ])("%s is reserved", (host) => {
    expect(core.isReservedName(host)).toBe(true);
  });

  it.each(["myexample.com", "example-docs.com", "example.com.au", "examples.org", "acme.dev", "test.acme.dev", "testing"])(
    "%s is not reserved",
    (host) => {
      expect(core.isReservedName(host)).toBe(false);
    },
  );

  it("is the same function in ./pure", () => {
    expect(pure.isReservedName("www.example.com")).toBe(true);
  });
});

describe("isNeverChecked", () => {
  it.each([
    "https://www.example.com/a",
    "http://localhost:3000/",
    "https://docs.test/x",
    "http://10.0.0.1/",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://0x7f000001/",
    "mailto:someone@acme.dev",
    "ftp://acme.dev/file",
    "javascript:alert(1)",
    "not a url",
  ])("%s is never checked", (url) => {
    expect(core.isNeverChecked(url)).toBe(true);
  });

  it.each(["https://acme.dev/docs", "http://93.184.216.34/", "http://[2606:4700::1111]/", "https://test.acme.dev/"])(
    "%s is checked",
    (url) => {
      expect(core.isNeverChecked(url)).toBe(false);
    },
  );
});

describe("GitHub client logging", () => {
  let agent: MockAgent;

  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await agent.close();
  });

  function mockFetch(): typeof globalThis.fetch {
    return ((input: string | URL | Request, init?: RequestInit) =>
      undiciFetch(input as Parameters<typeof undiciFetch>[0], {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher: agent,
      })) as unknown as typeof globalThis.fetch;
  }

  it("writes nothing to the console for 404 answers", async () => {
    const pool = agent.get("https://api.github.com");
    pool.intercept({ path: "/users/ghost-owner", method: "GET" }).reply(404, { message: "Not Found" });
    pool.intercept({ path: "/repos/acme/gone", method: "GET" }).reply(404, { message: "Not Found" });
    pool.intercept({ path: "/users/acme", method: "GET" }).reply(200, { login: "acme" }, { headers: { "content-type": "application/json" } });
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const stderr = vi.spyOn(process.stderr, "write");

    const client = createGitHubClient({ fetch: mockFetch() });
    expect(await client.ownerStatus("ghost-owner")).toBe("missing");
    expect(await client.ownerStatus("acme")).toBe("exists");
    await expect(client.resolveRename("acme", "gone")).rejects.toBeDefined();

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });
});

describe("selectFiles unsupported-type", () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "necro-select-")));
    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "README.md"), "https://acme.dev/\n");
    fs.writeFileSync(path.join(root, "docs", "notes.txt"), "https://acme.dev/\n");
    fs.writeFileSync(path.join(root, "docs", "logo.png"), "png");
    fs.writeFileSync(path.join(root, "data.json"), "{}");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const sel = { include: [...node.DEFAULT_INCLUDE], exclude: [...node.DEFAULT_EXCLUDE] };

  it("is not reported for listed files that match no include pattern", async () => {
    const skips: Array<[string, string]> = [];
    const files = await node.selectFiles(root, [], sel, null, { onSkip: (p, r) => skips.push([p, r]) });
    expect(files).toEqual(["README.md"]);
    expect(skips).toEqual([]);
  });

  it("is reported for a named file whose type is not scanned, which is left out", async () => {
    const skips: Array<[string, string]> = [];
    const files = await node.selectFiles(root, ["docs/logo.png", "data.json"], sel, null, {
      onSkip: (p, r) => skips.push([p, r]),
    });
    expect(files).toEqual([]);
    expect(skips).toEqual([
      ["docs/logo.png", "unsupported-type"],
      ["data.json", "unsupported-type"],
    ]);
  });

  it("a named file of a scannable type still bypasses include", async () => {
    const skips: Array<[string, string]> = [];
    const files = await node.selectFiles(root, ["docs/notes.txt"], sel, null, { onSkip: (p, r) => skips.push([p, r]) });
    expect(files).toEqual(["docs/notes.txt"]);
    expect(skips).toEqual([]);
  });

  it("a named file that matches include is selected whatever its type", async () => {
    const files = await node.selectFiles(root, ["data.json"], { include: ["*.json"], exclude: [] }, null);
    expect(files).toEqual(["data.json"]);
  });
});

describe("isScannableFile", () => {
  it.each([
    "README.md",
    "docs/Guide.MD",
    "a.mdx",
    "a.markdown",
    "site/index.html",
    "x.htm",
    "notes.txt",
    "doc.rst",
    "doc.adoc",
    "package.json",
    "pkg/sub/package.json",
    ".github/workflows/ci.yml",
    "pkg/.github/workflows/release.yaml",
    "docs\\guide.md",
  ])("%s is scannable", (p) => {
    expect(pure.isScannableFile(p)).toBe(true);
  });

  it.each([
    "logo.png",
    "data.json",
    "packages.json",
    "Makefile",
    "README",
    "node_modules/pkg/README.md",
    "a/node_modules/b/package.json",
    ".github/ci.yml",
    "config.yml",
    "",
  ])("%s is not scannable", (p) => {
    expect(pure.isScannableFile(p)).toBe(false);
  });
});

function words(seed: string, n = 40): string {
  return Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");
}

function archivePage(text: string): string {
  return `<!doctype html><html><head><title>Then</title></head><body><main><p>${text}</p></main></body></html>`;
}

function wayback(captures: CdxCapture[], bodies: Record<string, CaptureResponse | Error>) {
  const queries: Array<{ url: string; options: CdxQueryOptions }> = [];
  const fetched: string[] = [];
  const client: WaybackClient = {
    async cdxQuery(url, options) {
      queries.push({ url, options });
      return captures;
    },
    async fetchCapture(timestamp, url) {
      fetched.push(`${timestamp}/${url}`);
      const b = bodies[timestamp];
      if (b === undefined) throw new Error(`no capture ${timestamp}`);
      if (b instanceof Error) throw b;
      return b;
    },
  };
  return { client, queries, fetched };
}

const HTML = { "content-type": "text/html" };
const URL_GONE = "https://acme.dev/gone";
const LINKED = new Date("2020-06-01T00:00:00Z");

describe("recallThen", () => {
  it("returns the main text of the closest 200 capture", async () => {
    const w = wayback(
      [
        { timestamp: "20200101000000", status: 200, url: URL_GONE },
        { timestamp: "20200605000000", status: 200, url: URL_GONE },
      ],
      {
        "20200605000000": { status: 200, headers: HTML, body: archivePage(words("near")) },
        "20200101000000": { status: 200, headers: HTML, body: archivePage(words("far")) },
      },
    );
    const r = await core.recallThen(URL_GONE, LINKED, { wayback: w.client });
    expect(r).toEqual({
      ran: true,
      snapshotTimestamp: "20200605000000",
      snapshotUrl: `https://web.archive.org/web/20200605000000id_/${URL_GONE}`,
      archiveText: expect.stringContaining("near0 near1"),
    });
    expect(w.queries[0]!.options).toMatchObject({ statusFilter: [200], windowDays: 365, sort: "closest" });
  });

  it("skips unusable captures and tries the next", async () => {
    const w = wayback(
      [
        { timestamp: "20200602000000", status: 200, url: URL_GONE },
        { timestamp: "20200603000000", status: 200, url: URL_GONE },
        { timestamp: "20200604000000", status: 200, url: URL_GONE },
      ],
      {
        "20200602000000": { status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF" },
        "20200603000000": new Error("reset"),
        "20200604000000": { status: 200, headers: HTML, body: archivePage(words("ok")) },
      },
    );
    const r = await core.recallThen(URL_GONE, LINKED, { wayback: w.client });
    expect(r.ran).toBe(true);
    if (r.ran) expect(r.snapshotTimestamp).toBe("20200604000000");
  });

  it("returns plain text, never HTML", async () => {
    const w = wayback([{ timestamp: "20200601000000", status: 200, url: URL_GONE }], {
      "20200601000000": {
        status: 200,
        headers: HTML,
        body: archivePage(`${words("t")} <script>alert(1)</script> <b>bold\u202Etext</b>`),
      },
    });
    const r = await core.recallThen(URL_GONE, LINKED, { wayback: w.client });
    expect(r.ran).toBe(true);
    if (r.ran) {
      expect(r.archiveText).not.toMatch(/[<>]/);
      expect(r.archiveText).not.toContain("\u202E");
    }
  });

  it.each([
    ["no capture", [] as CdxCapture[]],
    ["captures outside 365 days", [{ timestamp: "20180101000000", status: 200, url: URL_GONE }]],
    ["only non-200 captures", [{ timestamp: "20200601000000", status: 404, url: URL_GONE }]],
  ])("ran: false with %s", async (_name, captures) => {
    const w = wayback(captures, {});
    expect(await core.recallThen(URL_GONE, LINKED, { wayback: w.client })).toEqual({ ran: false, reason: "no-capture" });
    expect(w.fetched).toEqual([]);
  });

  it("ran: false, page too short, when every usable capture has no main text", async () => {
    const w = wayback([{ timestamp: "20200601000000", status: 200, url: URL_GONE }], {
      "20200601000000": { status: 200, headers: HTML, body: "<html><body></body></html>" },
    });
    expect(await core.recallThen(URL_GONE, LINKED, { wayback: w.client })).toEqual({ ran: false, reason: "page-too-short" });
  });

  it("ran: false, archive unavailable, when every capture fetch fails", async () => {
    const w = wayback([{ timestamp: "20200601000000", status: 200, url: URL_GONE }], {
      "20200601000000": new Error("reset"),
    });
    expect(await core.recallThen(URL_GONE, LINKED, { wayback: w.client })).toEqual({
      ran: false,
      reason: "archive-unavailable",
    });
  });

  it("ran: false, never throws, when the archive fails or the date is invalid", async () => {
    const failing: WaybackClient = {
      cdxQuery: async () => {
        throw new testing.RateLimitedError(30);
      },
      fetchCapture: async () => {
        throw new Error("unused");
      },
    };
    expect(await core.recallThen(URL_GONE, LINKED, { wayback: failing })).toEqual({
      ran: false,
      reason: "archive-unavailable",
    });
    expect(await core.recallThen(URL_GONE, new Date(Number.NaN), { wayback: failing })).toEqual({ ran: false });
  });

  it("ran: false when the signal is already aborted", async () => {
    const w = wayback([{ timestamp: "20200601000000", status: 200, url: URL_GONE }], {
      "20200601000000": { status: 200, headers: HTML, body: archivePage(words("x")) },
    });
    const r = await core.recallThen(URL_GONE, LINKED, { wayback: w.client }, { signal: AbortSignal.abort() });
    expect(r).toEqual({ ran: false });
    expect(w.queries).toEqual([]);
  });
});

describe("makeMockHttpRouter", () => {
  const opts: HttpRequestOptions = { method: "GET", redirect: "manual", approvedIps: ["93.184.216.34"] };

  it("answers by URL in any order and records requests", async () => {
    const http = testing.makeMockHttpRouter({
      "https://acme.dev/a": { status: 200, body: "a" },
      "https://acme.dev/b": { status: 404 },
    });
    const b = await http.fetch("https://acme.dev/b", opts);
    const a = await http.fetch("https://acme.dev/a", opts);
    const a2 = await http.fetch("https://acme.dev/a", opts);
    expect(b.status).toBe(404);
    expect(await a.bodyText()).toBe("a");
    expect((await a2.bodyBuffer()).toString("utf8")).toBe("a");
    expect(http.requests).toEqual(["https://acme.dev/b", "https://acme.dev/a", "https://acme.dev/a"]);
  });

  it("plays a list of answers for one URL in order and repeats the last", async () => {
    const http = testing.makeMockHttpRouter({ "https://acme.dev/x": [{ status: 503 }, { status: 200 }] });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await http.fetch("https://acme.dev/x", opts)).status);
    expect(statuses).toEqual([503, 200, 200]);
  });

  it("uses the fallback for other URLs, and throws without one", async () => {
    const withFallback = testing.makeMockHttpRouter({}, { fallback: { status: 404 } });
    expect((await withFallback.fetch("https://acme.dev/other", opts)).status).toBe(404);
    const strict = testing.makeMockHttpRouter({});
    await expect(strict.fetch("https://acme.dev/other", opts)).rejects.toThrow(/unrouted/);
  });

  it("requires approvedIps, like the queue mock", async () => {
    const http = testing.makeMockHttpRouter({ "https://acme.dev/a": { status: 200 } });
    await expect(http.fetch("https://acme.dev/a", { ...opts, approvedIps: [] })).rejects.toThrow(/approvedIps/);
  });

  it("drives a scan of many URLs through checkUrls", async () => {
    const routes: Record<string, { status: number; headers?: Record<string, string>; body?: string }> = {};
    const targets = [];
    for (let i = 0; i < 12; i++) {
      const url = `https://site${i}.acme.dev/page`;
      routes[url] = i % 2 === 0 ? { status: 410 } : { status: 403 };
      targets.push({ url });
    }
    const ports = {
      http: testing.makeMockHttpRouter(routes),
      dns: testing.makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] }),
      rdap: testing.makeMockRdapClient({ status: "unsupportedTld" }),
      wayback: testing.makeMockWaybackClient({ captures: [], captureBody: "" }),
      github: testing.makeMockGitHubClient({}),
      blame: testing.makeMockBlameProvider(null),
    };
    const findings = await core.checkUrls(targets, { seance: { enabled: false } }, ports);
    expect(findings.map((f) => `${f.verdict}/${f.reasonCode}`)).toEqual(
      targets.map((_, i) => (i % 2 === 0 ? "ghost/http-410" : "unknown/http-403")),
    );
  });
});

describe("extra exports", () => {
  it("./node exports findGitOnPath, GLOB_LIMITS and the wildcard helpers", () => {
    expect(typeof node.findGitOnPath).toBe("function");
    expect(node.GLOB_LIMITS).toEqual({ maxPatternLength: 1000, maxBraceDepth: 32 });
    const glob: node.GlobMatcher = node.compileGlob("**/*.md");
    expect(glob.test("a/b.md")).toBe(true);
    const wild: node.WildcardMatcher = node.compileWildcard("https://acme.dev/*");
    expect(wild.test("https://acme.dev/x")).toBe(true);
    expect(node.matchesWildcard("a*c", "abc")).toBe(true);
  });

  it("the root entry exports isNeverChecked, recallThen, isScannableFile and isPatchablePath", () => {
    for (const name of ["isNeverChecked", "recallThen", "isScannableFile", "isPatchablePath", "formatReport"]) {
      expect(core).toHaveProperty(name);
    }
    expect(testing).toHaveProperty("makeMockHttpRouter");
  });
});
