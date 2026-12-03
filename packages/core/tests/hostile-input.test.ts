/**
 * Hostile page bodies must not freeze the process.
 *
 * Page bodies are capped at 2 MB, so every page check gets a 2 MB body of
 * each shape known to make a backtracking regex or a recursive tree walk
 * slow, and must finish well within the time budget. Deeply nested HTML must
 * not throw. The report formatters get URLs and paths of the same shapes.
 */

import { describe, it, expect } from "vitest";
import { checkFragment, indexAnchors } from "../src/check/fragment.js";
import { checkParked, hasParkingSignature } from "../src/check/parked.js";
import { checkSoft404, isSpaShell } from "../src/check/soft-404.js";
import { extractMainText, extractVisibleText } from "../src/seance/readability.js";
import { shingleJaccard } from "../src/seance/shingle.js";
import { formatJson } from "../src/report/json.js";
import { formatMarkdown } from "../src/report/markdown.js";
import { formatSarif } from "../src/report/sarif.js";
import { toPosixPath } from "../src/report/paths.js";
import type { HttpClient, HttpResponse } from "../src/ports/http.js";
import type { DnsResolver, DnsResult } from "../src/ports/dns.js";
import type { Finding } from "../src/types.js";

const SIZE = 2 * 1024 * 1024;
/** Per call. Linear code handles 2 MB in a few hundred milliseconds. */
const BUDGET_MS = 2000;

function fill(unit: string, size = SIZE): string {
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

const SHAPES: Record<string, string> = {
  "a-a-a blocks": fill("a-"),
  "a-a-a blocks in a body": `<html><body><p>${fill("a-", SIZE - 40)}</p></body></html>`,
  "a.a.a blocks": fill("a."),
  "repeated unclosed script tags": fill("<script "),
  "repeated script tags with src": fill("<script src=x "),
  "repeated unclosed iframe tags": fill("<iframe a "),
  "repeated unclosed title tags": fill("<title>"),
  "repeated title open with text": fill("<title>x "),
  "100 000 nested divs": `${"<div>".repeat(100_000)}deep text${fill("x", SIZE - 500_100)}`,
  "250 nested divs around 2 MB of text": `${"<div>".repeat(250)}<p>${fill("lorem ipsum dolor sit amet ", SIZE - 1260)}</p>`,
  "80 nested tables around text": `${"<table><tr><td>".repeat(80)}${fill("lorem ipsum dolor ", SIZE - 1200)}`,
  "nested divs with headings": "<div><h2 id=a>A</h2>".repeat(100_000),
  "user-content prefixes": fill("user-content-install"),
  "hyphen run": `<h2>${fill("-", SIZE - 20)}x</h2>`,
  "whitespace run": fill(" "),
  "repeated id attributes": fill(`<p id = "`),
  "id then spaces": `id${fill(" ", SIZE - 4)}=x`,
  "domain for sale lookalike": fill("this domain a.a.a.a.a.a is for "),
  "many words": fill("lorem ipsum dolor sit amet "),
  "password inputs": fill(`<input type="password" `),
  "cookie and challenge words": fill("cookie consent just a moment cf_chl_ "),
};

function timed(fn: () => unknown): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

async function timedAsync(fn: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

function echoHttp(body: string): HttpClient {
  return {
    async fetch(): Promise<HttpResponse> {
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        bodyText: async () => body,
        bodyBuffer: async () => Buffer.from(body, "utf8"),
      };
    },
  };
}

const dns: DnsResolver = {
  resolve: async (): Promise<DnsResult> => ({ status: "ok", addresses: ["93.184.216.34"] }),
  resolveNs: async () => [],
};

const passthrough = {
  async run<T>(_host: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  },
};

describe.each(Object.entries(SHAPES))("hostile body: %s", (_name, body) => {
  it("parked check", async () => {
    expect(timed(() => hasParkingSignature(body))).toBeLessThan(BUDGET_MS);
    expect(
      await timedAsync(() => checkParked({ url: "https://acme.com/x", body }, dns)),
    ).toBeLessThan(BUDGET_MS);
  });

  it("soft-404 check (page and probe both hostile)", async () => {
    const ms = await timedAsync(() =>
      checkSoft404({ url: "https://acme.com/docs/x", body }, { http: echoHttp(body), dns }, passthrough),
    );
    expect(ms).toBeLessThan(BUDGET_MS * 2);
    expect(timed(() => isSpaShell(body))).toBeLessThan(BUDGET_MS);
  });

  it("fragment check", () => {
    expect(timed(() => indexAnchors(body))).toBeLessThan(BUDGET_MS);
    const index = indexAnchors(body);
    const ms = timed(() => {
      checkFragment("install", index, "https://github.com/acme/widgets");
      checkFragment(fill("-a", 100_000), index, "https://github.com/acme/widgets");
      checkFragment("nope", index, "https://acme.com/docs");
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("text extraction and shingling", () => {
    let text = "";
    expect(timed(() => (text = extractMainText(body)))).toBeLessThan(BUDGET_MS);
    expect(timed(() => extractVisibleText(body))).toBeLessThan(BUDGET_MS);
    expect(timed(() => shingleJaccard(text, body))).toBeLessThan(BUDGET_MS);
  });
});

describe("deeply nested HTML", () => {
  const nested = `<html><body>${"<div>".repeat(100_000)}<h2 id="deep">Deep heading</h2>deep words here${"</div>".repeat(100_000)}</body></html>`;

  it("does not throw", () => {
    expect(() => extractVisibleText(nested)).not.toThrow();
    expect(() => extractMainText(nested)).not.toThrow();
    expect(() => indexAnchors(nested)).not.toThrow();
    expect(() => hasParkingSignature(nested)).not.toThrow();
  });

  it("never reports an anchor past the parse limit as missing", () => {
    const words = `<p>${"Readable server-rendered words. ".repeat(10)}</p>`;
    const r = checkFragment("deep", `${words}${nested}`, "https://acme.com/docs");
    expect(r.status).not.toBe("missing");
  });

  it("soft-404 check completes", async () => {
    const result = await checkSoft404(
      { url: "https://acme.com/docs/x", body: nested },
      { http: echoHttp(nested), dns },
      passthrough,
    );
    expect(result.evidence.softProbeStatus).toBe(200);
  });
});

describe("report formatters with hostile URLs and paths", () => {
  const shapes = [fill("`", 200_000), fill("./", 200_000), fill("a-", 200_000), fill("\n|", 200_000)];
  const findings: Finding[] = shapes.map((s) => ({
    canonicalUrl: `https://acme.com/${s}`,
    fragment: s,
    occurrences: [
      {
        url: `https://acme.com/${s}`,
        rawUrl: `https://acme.com/${s}`,
        canonicalUrl: `https://acme.com/${s}`,
        fragment: s,
        file: s,
        line: 1,
        col: 1,
        byteRange: { start: 0, end: 1 },
        nodeRange: { start: 0, end: 1 },
        kind: "bare-url",
        linkText: "",
        linkedAt: undefined,
      },
    ],
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes: [{ url: `https://acme.com/${s}`, confidence: 1, source: "snapshot-pin", autoApply: true }],
    candidates: [],
    reRegistrationSignal: false,
  }));

  it("formats each format within the budget", () => {
    expect(timed(() => formatMarkdown(findings))).toBeLessThan(BUDGET_MS);
    expect(timed(() => formatSarif(findings))).toBeLessThan(BUDGET_MS);
    expect(timed(() => formatJson(findings))).toBeLessThan(BUDGET_MS);
    for (const s of shapes) expect(timed(() => toPosixPath(s))).toBeLessThan(BUDGET_MS);
  });
});
