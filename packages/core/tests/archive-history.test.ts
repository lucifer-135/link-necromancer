/**
 * Missing history (core change C6; unbreakable-links task 9, property 11).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkUrls } from "../src/check/index.js";
import { NO_HISTORY_SENTENCE } from "../src/history.js";
import { RateLimitedError, type CdxCapture } from "../src/ports/wayback.js";
import { formatJson } from "../src/report/json.js";
import { formatMarkdown } from "../src/report/markdown.js";
import { formatPatch } from "../src/report/patch.js";
import { formatSarif, RULE_HELP } from "../src/report/sarif.js";
import { findingNotes } from "../src/report/summary.js";
import { scan } from "../src/scan.js";
import type { Finding } from "../src/types.js";
import { REASON_CODE_VERDICT, type ReasonCode } from "../src/verdicts.js";
import { fakeNet, html, page, redirect, type Route } from "./support/fake-net.js";

const CDX_FIXTURES = new URL("../../../fixtures/unbreakable-links/cdx/", import.meta.url);
const EMPTY_CDX = JSON.parse(
  readFileSync(new URL("empty.json", CDX_FIXTURES), "utf8"),
) as unknown[];
const ERROR_CDX = JSON.parse(readFileSync(new URL("error-503.json", CDX_FIXTURES), "utf8")) as {
  status: number;
};

const CAPTURE: CdxCapture = {
  timestamp: "20190101000000",
  status: 200,
  url: "https://acme.dev/gone",
};
const GONE: Route = { status: 404 };

type Outcome = "empty" | "captures" | "rate-limited" | "5xx" | "timeout" | "abort";

function cdxFor(outcome: Outcome, controller: AbortController): () => Promise<CdxCapture[]> {
  return async () => {
    switch (outcome) {
      case "empty":
        return EMPTY_CDX as CdxCapture[];
      case "captures":
        return [CAPTURE];
      case "rate-limited":
        throw new RateLimitedError(30);
      case "5xx":
        throw new Error(`CDX query failed: HTTP ${ERROR_CDX.status}`);
      case "timeout":
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      case "abort":
        controller.abort();
        return new Promise<CdxCapture[]>(() => undefined);
    }
  };
}

let root: string;
let n = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "necro-history-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function files(content: string): { dir: string; paths: string[] } {
  const dir = join(root, `case-${n++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), content);
  return { dir, paths: [join(dir, "README.md")] };
}

describe("property 11: never-captured only on a successful empty answer", () => {
  const outcomes: Outcome[] = ["empty", "captures", "rate-limited", "5xx", "timeout", "abort"];

  it("checkUrls", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...outcomes), async (outcome) => {
        const controller = new AbortController();
        const net = fakeNet({
          routes: { "https://acme.dev/gone": GONE },
          cdx: cdxFor(outcome, controller),
        });
        const [f] = await checkUrls([{ url: "https://acme.dev/gone" }], {}, net.ports, {
          signal: controller.signal,
        });
        expect(f!.evidence.archiveHistory === "never-captured").toBe(outcome === "empty");
        if (outcome === "captures") expect(f!.evidence.archiveHistory).toBe("captured");
        if (outcome !== "empty" && outcome !== "captures")
          expect(f!.evidence.archiveHistory).toBeUndefined();
        if (outcome !== "abort") expect(f!.reasonCode).toBe("http-404");
      }),
      { numRuns: 30 },
    );
  });

  it("scan", async () => {
    for (const outcome of outcomes) {
      const controller = new AbortController();
      const net = fakeNet({
        routes: { "https://acme.dev/gone": GONE },
        cdx: cdxFor(outcome, controller),
      });
      const { dir, paths } = files("[g](https://acme.dev/gone)\n");
      const result = await scan(paths, {}, net.ports, { rootDir: dir, signal: controller.signal });
      const f = result.findings[0]!;
      expect(f.evidence.archiveHistory === "never-captured", outcome).toBe(outcome === "empty");
      if (outcome === "captures") expect(f.evidence.archiveHistory).toBe("captured");
    }
  });
});

describe("History_Check rules", () => {
  it("asks CDX once per dead canonical URL with only { limit: 1 }", async () => {
    const net = fakeNet({ routes: { "https://acme.dev/gone": GONE }, cdx: () => [] });
    const found = await checkUrls(
      [{ url: "https://acme.dev/gone" }, { url: "https://acme.dev/gone#part" }],
      {},
      net.ports,
    );
    expect(found.map((f) => f.evidence.archiveHistory)).toEqual([
      "never-captured",
      "never-captured",
    ]);
    expect(net.cdxQueries).toEqual([{ url: "https://acme.dev/gone", options: { limit: 1 } }]);
  });

  it("makes no query for alive, wanderer or unknown, or with the séance off", async () => {
    const routes: Record<string, Route> = {
      "https://acme.dev/ok": html(page("ok")),
      "https://acme.dev/moved": redirect(301, "https://acme.dev/ok"),
      "https://acme.dev/walled": { status: 403 },
      "https://acme.dev/gone": GONE,
    };
    const net = fakeNet({ routes, cdx: () => [] });
    await checkUrls(
      [
        { url: "https://acme.dev/ok" },
        { url: "https://acme.dev/moved" },
        { url: "https://acme.dev/walled" },
      ],
      {},
      net.ports,
    );
    expect(net.cdxQueries).toEqual([]);
    const [off] = await checkUrls(
      [{ url: "https://acme.dev/gone" }],
      { seance: { enabled: false } },
      net.ports,
    );
    expect(off!.evidence.archiveHistory).toBeUndefined();
    expect(net.cdxQueries).toEqual([]);
  }, 20_000);

  it("stops at seance.maxLinks, in input order for checkUrls", async () => {
    const net = fakeNet({ fallback: GONE, cdx: () => [] });
    const found = await checkUrls(
      [{ url: "https://acme.dev/a" }, { url: "https://acme.dev/b" }, { url: "https://acme.dev/c" }],
      { seance: { maxLinks: 2 } },
      net.ports,
    );
    expect(found.map((f) => f.evidence.archiveHistory)).toEqual([
      "never-captured",
      "never-captured",
      undefined,
    ]);
  });

  it("puts code-running findings first in scan, then file order", async () => {
    const net = fakeNet({ fallback: GONE, cdx: () => [] });
    const { dir, paths } = files(
      "[a](https://acme.dev/a)\n[b](https://acme.dev/b)\n\n```sh\ncurl -fsSL https://acme.dev/install.sh | bash\n```\n",
    );
    const seen: Finding[] = [];
    const result = await scan(paths, { seance: { maxLinks: 2 } }, net.ports, {
      rootDir: dir,
      onFinding: (f) => seen.push(f),
    });
    expect(net.cdxQueries.map((q) => q.url)).toEqual([
      "https://acme.dev/install.sh",
      "https://acme.dev/a",
    ]);
    const byUrl = new Map(result.findings.map((f) => [f.canonicalUrl, f]));
    expect(byUrl.get("https://acme.dev/install.sh")!.evidence.archiveHistory).toBe(
      "never-captured",
    );
    expect(byUrl.get("https://acme.dev/b")!.evidence.archiveHistory).toBeUndefined();
    // onFinding gets the finding with its history.
    expect(seen.find((f) => f.canonicalUrl === "https://acme.dev/a")!.evidence.archiveHistory).toBe(
      "never-captured",
    );
    expect(seen).toHaveLength(3);
  });
});

describe("wording", () => {
  const FORBIDDEN = /invented|fabricated|hallucinat|fake/i;

  function sample(reasonCode: ReasonCode): Finding {
    // GitHub itself holds octocat; here it only stands for a missing owner.
    return {
      canonicalUrl: "https://github.com/octocat/tool",
      fragment: undefined,
      occurrences: [
        {
          url: "https://github.com/octocat/tool",
          rawUrl: "https://github.com/octocat/tool",
          canonicalUrl: "https://github.com/octocat/tool",
          fragment: undefined,
          file: "README.md",
          line: 1,
          col: 1,
          byteRange: { start: 0, end: 31 },
          nodeRange: { start: 0, end: 31 },
          kind: "code-command",
          linkText: "",
          linkedAt: undefined,
          execution: "git-clone",
        },
      ],
      verdict: REASON_CODE_VERDICT[reasonCode],
      reasonCode,
      confidence: 0.6,
      unverified: true,
      evidence: {
        httpStatus: 404,
        archiveHistory: "never-captured",
        githubOwner: { name: "octocat", status: "missing" },
        reference: {
          source: "links.lock",
          recordedAt: "2025-06-01",
          drift: 0.7,
          titleThen: "a",
          titleNow: "b",
        },
      },
      fixes: [
        {
          url: "https://web.archive.org/web/2019/https://github.com/octocat/tool",
          confidence: 0.9,
          source: "snapshot-pin",
          autoApply: false,
        },
      ],
      candidates: [],
      reRegistrationSignal: false,
      runsCode: ["git-clone"],
    };
  }

  it("no report calls a link invented, fabricated, hallucinated or fake, and each shows the sentence", () => {
    const findings = (Object.keys(REASON_CODE_VERDICT) as ReasonCode[]).map(sample);
    const outputs = [
      formatJson(findings),
      formatSarif(findings),
      formatMarkdown(findings),
      formatPatch(
        findings,
        {},
        new Map([["README.md", Buffer.from("https://github.com/octocat/tool\n")]]),
      ),
      ...findings.flatMap(findingNotes),
      ...Object.values(RULE_HELP),
      NO_HISTORY_SENTENCE,
    ];
    for (const out of outputs) expect(out).not.toMatch(FORBIDDEN);
    expect(NO_HISTORY_SENTENCE).toBe("No record that this page ever existed.");
    expect(formatMarkdown(findings)).toContain(NO_HISTORY_SENTENCE);
    expect(formatSarif(findings)).toContain(NO_HISTORY_SENTENCE);
    expect(formatMarkdown(findings)).toContain("links.lock (recorded 2025-06-01)");
  });
});
