/**
 * scan() orchestration (core-engine task 18): extraction, Phase A checks,
 * Phase B séance budget, Phase C resolution, and every Runtime field.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../src/scan.js";
import { NecroError } from "../src/config.js";
import { InMemoryCache } from "../src/cache/index.js";
import { Scheduler } from "../src/scheduler/index.js";
import { sketchText } from "../src/lock/minhash.js";
import { extractMainText } from "../src/seance/readability.js";
import type { LockEntry } from "../src/lock/types.js";
import type { BlameProvider } from "../src/ports/blame.js";
import type { Finding } from "../src/types.js";
import { fakeNet, html, page, redirect, type FakeNetOptions, type Route } from "./support/fake-net.js";

let root: string;

function write(rel: string, text: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, text);
  return abs;
}

const NOT_FOUND: Route = { status: 404 };

function net(routes: Record<string, Route>, extra: FakeNetOptions = {}) {
  return fakeNet({ routes, fallback: NOT_FOUND, ...extra });
}

const key = (f: Finding): string => `${f.canonicalUrl}#${f.fragment ?? ""} ${f.verdict}/${f.reasonCode}`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "necro-scan-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scan", () => {
  it("returns one finding per canonical URL and fragment, with POSIX paths relative to rootDir", async () => {
    const dir = join(root, "basic");
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, "README.md"),
      "See [docs](https://acme.dev/docs) and [install](https://acme.dev/docs#install).\n[gone](https://acme.dev/gone)\n",
    );
    writeFileSync(join(dir, "docs", "guide.md"), "Again [docs](https://ACME.dev/docs).\n[mail](mailto:a@acme.dev)\n");
    const body = `<html><body><h2 id="install">Install</h2><p>${page("w", 30)}</p></body></html>`;
    const n = net({ "https://acme.dev/docs": html(body) });

    const result = await scan([join(dir, "README.md"), join(dir, "docs", "guide.md")], {}, n.ports, { rootDir: dir });

    expect(result.findings.map(key)).toEqual([
      "https://acme.dev/docs# alive/ok",
      "https://acme.dev/docs#install alive/ok",
      "https://acme.dev/gone# ghost/http-404",
      "mailto:a@acme.dev# unknown/skipped",
    ]);
    const docs = result.findings[0]!;
    expect(docs.occurrences.map((o) => `${o.file}:${o.line}`)).toEqual(["README.md:1", "docs/guide.md:1"]);
    expect(docs.fixes).toEqual([]);
    expect(docs.runsCode).toEqual([]);
    expect(n.count("https://acme.dev/docs")).toBe(1);
    expect(result.skippedSeanceCount).toBe(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("accepts paths relative to rootDir and skips files outside it", async () => {
    const dir = join(root, "relative");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[a](https://acme.dev/a)\n");
    write("outside.md", "[o](https://acme.dev/outside)\n");
    const n = net({ "https://acme.dev/a": html(page("a")) });
    const result = await scan(["a.md", "../outside.md"], {}, n.ports, { rootDir: dir });
    expect(result.findings.map((f) => f.canonicalUrl)).toEqual(["https://acme.dev/a"]);
    expect(result.findings[0]!.occurrences[0]!.file).toBe("a.md");
  });

  it("checks only occurrences in lineFilter", async () => {
    const dir = join(root, "filter");
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "a.md"), "[one](https://acme.dev/1)\n[two](https://acme.dev/2)\n");
    const n = net({});
    const result = await scan([join(dir, "docs", "a.md")], {}, n.ports, { rootDir: dir }, new Set(["docs/a.md:2"]));
    expect(result.findings.map((f) => f.canonicalUrl)).toEqual(["https://acme.dev/2"]);
    expect(n.requests.some((u) => u === "https://acme.dev/1")).toBe(false);
  });

  it("reads files through Runtime.readFile, and one failing file does not stop the scan", async () => {
    const read: string[] = [];
    const n = net({ "https://acme.dev/ok": html(page("ok")) });
    const result = await scan([join(root, "virtual", "bad.md"), join(root, "virtual", "good.md")], {}, n.ports, {
      rootDir: join(root, "virtual"),
      readFile: async (p) => {
        read.push(p);
        if (p.endsWith("bad.md")) throw new Error("EACCES");
        return Buffer.from("[ok](https://acme.dev/ok)\n");
      },
    });
    expect(read).toEqual([join(root, "virtual", "bad.md"), join(root, "virtual", "good.md")]);
    expect(result.findings.map(key)).toEqual(["https://acme.dev/ok# alive/ok"]);
    expect(result.findings[0]!.occurrences[0]!.file).toBe("good.md");
  });

  it("one failing URL does not stop the scan", async () => {
    const dir = join(root, "failing-url");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[x](https://explode.dev/x) [y](https://acme.dev/y)\n");
    const n = fakeNet({
      routes: { "https://acme.dev/y": html(page("y")) },
      fallback: NOT_FOUND,
    });
    n.ports.rdap.lookup = async () => {
      throw new Error("boom");
    };
    n.ports.dns.resolve = async (host) => {
      if (host === "explode.dev") throw new Error("resolver crashed");
      return { status: "ok", addresses: ["93.184.216.34"] };
    };
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir });
    expect(result.findings.map(key)).toEqual(["https://explode.dev/x# unknown/skipped", "https://acme.dev/y# alive/ok"]);
  });

  it("does not fetch URLs past maxUrls and reports them as skipped", async () => {
    const dir = join(root, "max");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[1](https://acme.dev/1) [2](https://acme.dev/2) [2b](https://acme.dev/2#x) [3](https://acme.dev/3)\n");
    const n = net({});
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir, maxUrls: 2 });
    expect(result.findings.map(key)).toEqual([
      "https://acme.dev/1# ghost/http-404",
      "https://acme.dev/2# ghost/http-404",
      "https://acme.dev/2#x ghost/http-404",
      "https://acme.dev/3# unknown/skipped",
    ]);
    expect(n.requests).not.toContain("https://acme.dev/3");
  });

  it("calls onFinding once per finding", async () => {
    const dir = join(root, "callback");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[a](https://acme.dev/a) [b](https://acme.dev/b) [m](mailto:x@acme.dev)\n");
    const n = net({ "https://acme.dev/a": html(page("a")) });
    const seen: string[] = [];
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir, onFinding: (f) => seen.push(key(f)) });
    expect(seen.sort()).toEqual(result.findings.map(key).sort());
  });

  it("uses the runtime cache and scheduler", async () => {
    const dir = join(root, "cache");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[a](https://acme.dev/a)\n");
    const n = net({ "https://acme.dev/a": html(page("a")) });
    const cache = new InMemoryCache();
    let runs = 0;
    const inner = new Scheduler();
    const scheduler = { run: <T>(host: string, fn: () => Promise<T>) => (runs++, inner.run(host, fn)) };
    await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir, cache, scheduler });
    expect(runs).toBeGreaterThan(0);
    const before = n.requests.length;
    await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir, cache });
    expect(n.requests.length).toBe(before);
  });

  it("spends the séance budget on re-registered and oldest links first", async () => {
    const dir = join(root, "budget");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[new](https://acme.dev/new)\n[old](https://acme.dev/old)\n");
    const dates: Record<number, Date> = { 1: new Date("2022-01-01T00:00:00Z"), 2: new Date("2019-01-01T00:00:00Z") };
    const blame: BlameProvider = { getLinkedAt: async (_f, line) => dates[line] ?? null };
    const n = net(
      { "https://acme.dev/new": html(page("new")), "https://acme.dev/old": html(page("old")) },
      { cdx: () => [] },
    );
    n.ports.blame = blame;
    const result = await scan([join(dir, "a.md")], { seance: { maxLinks: 1 } }, n.ports, { rootDir: dir });
    expect(result.skippedSeanceCount).toBe(1);
    expect(n.cdxQueries.map((q) => q.url)).toEqual(["https://acme.dev/old"]);
  });

  it("uses links.lock drift instead of a séance for fingerprinted URLs", async () => {
    const dir = join(root, "lock");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[post](https://acme.dev/post)\n");
    const then = page("then", 60, "Then");
    const entry: LockEntry = {
      linkedAt: "2021-01-01T00:00:00.000Z",
      recordedAt: "2021-01-01",
      finalUrl: "https://acme.dev/post",
      title: "Then",
      fingerprint: sketchText(extractMainText(then)),
      snapshot: null,
    };
    const n = net({ "https://acme.dev/post": html(page("now", 60, "Now")) }, { cdx: () => [] });
    n.ports.blame = { getLinkedAt: async () => new Date("2021-01-01T00:00:00Z") };
    const result = await scan([join(dir, "a.md")], {}, n.ports, {
      rootDir: dir,
      lockReference: { get: (u) => (u === "https://acme.dev/post" ? entry : undefined) },
    });
    const f = result.findings[0]!;
    expect(key(f)).toBe("https://acme.dev/post# zombie/content-drift");
    expect(f.confidence).toBeCloseTo(1, 1);
    expect(f.evidence.reference?.source).toBe("links.lock");
    // No séance query; the only CDX call is the History_Check for the dead finding (R10.1).
    expect(n.cdxQueries).toEqual([{ url: "https://acme.dev/post", options: { limit: 1 } }]);
  });

  it("resolves the re-registration table in Phase C", async () => {
    const dir = join(root, "rereg");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[x](https://acme.dev/x)\n");
    const n = net(
      { "https://acme.dev/x": html(page("casino")) },
      {
        rdap: {
          "acme.dev": {
            status: "registered",
            registrationDate: new Date("2024-01-01T00:00:00Z"),
            expirationDate: null,
            nameservers: [],
          },
        },
        cdx: () => [],
      },
    );
    n.ports.blame = { getLinkedAt: async () => new Date("2020-01-01T00:00:00Z") };
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir });
    const f = result.findings[0]!;
    expect(key(f)).toBe("https://acme.dev/x# vampire/domain-reregistered");
    expect(f.unverified).toBe(true);
    expect(f.evidence.rdapRegistrationDate).toEqual(new Date("2024-01-01T00:00:00Z"));
  });

  it("marks links that run code", async () => {
    const dir = join(root, "runs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), '<script src="https://cdn.acme.dev/x.js"></script>\n');
    const n = net({ "https://cdn.acme.dev/x.js": { status: 200, headers: { "content-type": "text/javascript" }, body: "1" } });
    const result = await scan([join(dir, "index.html")], {}, n.ports, { rootDir: dir });
    const f = result.findings[0]!;
    const expected = f.occurrences.some((o) => o.execution !== undefined) ? ["script-src"] : [];
    expect(f.runsCode).toEqual(expected);
  });

  it("resolves unfinished URLs as unknown/timeout when the signal aborts", async () => {
    const dir = join(root, "abort");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[slow](https://slow.dev/a)\n");
    const controller = new AbortController();
    const n = fakeNet({
      fallback: (_url, opts) =>
        new Promise<Route>((_resolve, reject) => {
          opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          setTimeout(() => controller.abort(), 20);
        }),
    });
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir, signal: controller.signal });
    expect(result.findings.map(key)).toEqual(["https://slow.dev/a# unknown/timeout"]);
  });

  it("applies ignoreUrls wildcards", async () => {
    const dir = join(root, "ignore");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[x](https://intranet.acme.dev/x) [y](https://acme.dev/y)\n");
    const n = net({ "https://acme.dev/y": html(page("y")) });
    const result = await scan([join(dir, "a.md")], { ignoreUrls: ["https://intranet.acme.dev/*"] }, n.ports, { rootDir: dir });
    expect(result.findings.map(key)).toEqual(["https://intranet.acme.dev/x# unknown/skipped", "https://acme.dev/y# alive/ok"]);
    expect(n.resolved).not.toContain("intranet.acme.dev");
  });

  it("rejects an invalid config before reading files or using the network", async () => {
    const n = net({});
    let reads = 0;
    await expect(
      scan(["a.md"], { concurrency: { global: -1 } }, n.ports, {
        rootDir: root,
        readFile: async () => {
          reads++;
          return Buffer.from("");
        },
      }),
    ).rejects.toBeInstanceOf(NecroError);
    expect(reads).toBe(0);
    expect(n.requests).toEqual([]);
  });

  it("follows a wanderer and keeps the redirect chain as evidence", async () => {
    const dir = join(root, "wanderer");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "[x](https://acme.dev/old)\n");
    const n = net({ "https://acme.dev/old": redirect(308, "https://acme.dev/new"), "https://acme.dev/new": html(page("new")) });
    const result = await scan([join(dir, "a.md")], {}, n.ports, { rootDir: dir });
    expect(key(result.findings[0]!)).toBe("https://acme.dev/old# wanderer/permanent-redirect");
    expect(result.findings[0]!.evidence.redirectChain).toEqual([{ url: "https://acme.dev/old", status: 308 }]);
  });
});
