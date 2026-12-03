/**
 * Offline smoke test of the demo (core-engine task 20, unbreakable-links
 * task 16): `scan()` over every file in examples/haunted-docs with ports
 * replaying the responses recorded in fixtures/haunted-docs/recorded.json.
 * Each planted link gets the verdict its line promises, code-running links
 * carry their `Runs code` kinds and come first in the report, and no request
 * goes unrecorded.
 */

import { describe, expect, it } from "vitest";
import { scan } from "../../src/scan.js";
import { formatMarkdown } from "../../src/report/markdown.js";
import type { Finding } from "../../src/types.js";
import type { ReasonCode, Verdict } from "../../src/verdicts.js";
import type { ExecutionKind } from "../../src/exec/types.js";
import { fixtureNet, readJson, type NetFixture } from "./support/fixture-net.js";
import { HAUNTED_DOCS_DIR, hauntedFiles, readHaunted } from "./support/haunted-docs.js";

interface ExpectedLink {
  file: string;
  url: string;
  verdict: Verdict;
  reasonCode: ReasonCode;
  runsCode: ExecutionKind[];
  /** Word the link's line uses to promise its verdict; absent for files without prose. */
  promise?: string;
}

function parseExpected(value: unknown): ExpectedLink[] {
  const v = value as { links?: unknown } | null;
  if (!v || !Array.isArray(v.links)) throw new Error("expected.json: expected { links: [...] }");
  return v.links as ExpectedLink[];
}

const expected = parseExpected(readJson("haunted-docs", "expected.json"));
const recorded = readJson("haunted-docs", "recorded.json") as NetFixture;

function key(f: Pick<Finding, "canonicalUrl" | "fragment">): string {
  return `${f.canonicalUrl}#${f.fragment ?? ""}`;
}

function expectedKey(url: string): string {
  const u = new URL(url);
  const fragment = u.hash === "" ? "" : decodeURIComponent(u.hash.slice(1));
  u.hash = "";
  return `${u.toString()}#${fragment}`;
}

async function scanDemo(): Promise<{ findings: Finding[]; misses: string[] }> {
  const net = fixtureNet(recorded);
  try {
    const result = await scan(hauntedFiles(), {}, net.ports, { rootDir: HAUNTED_DOCS_DIR });
    return { findings: result.findings, misses: [...net.misses] };
  } finally {
    await net.close();
  }
}

describe("haunted-docs demo", () => {
  it("covers all six verdicts and at least one link that runs code", () => {
    for (const v of ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"] as const) {
      expect(
        expected.some((e) => e.verdict === v),
        v,
      ).toBe(true);
    }
    expect(expected.some((e) => e.runsCode.includes("pipe-to-shell"))).toBe(true);
  });

  it("each prose line names the verdict it promises", () => {
    for (const e of expected.filter((x) => x.promise !== undefined)) {
      const lines = readHaunted(e.file)
        .split(/\r\n|\r|\n/)
        .filter((l) => l.includes(e.url));
      expect(lines, `${e.file} ${e.url}`).toHaveLength(1);
      expect(lines[0], e.url).toContain(e.promise);
    }
  });

  it("every planted link gets its expected verdict, offline", { timeout: 60_000 }, async () => {
    const { findings, misses } = await scanDemo();
    expect(misses).toEqual([]);

    const byKey = new Map(findings.map((f) => [key(f), f]));
    const want = new Map(expected.map((e) => [expectedKey(e.url), e]));
    expect([...byKey.keys()].sort()).toEqual([...want.keys()].sort());

    for (const [k, e] of want) {
      const f = byKey.get(k)!;
      expect(`${f.verdict}/${f.reasonCode}`, e.url).toBe(`${e.verdict}/${e.reasonCode}`);
      expect(f.runsCode ?? [], e.url).toEqual(e.runsCode);
      expect(
        f.occurrences.map((o) => o.file),
        e.url,
      ).toContain(e.file);
    }
  });

  it(
    "lists links that run code first, labelled Runs code: pipe-to-shell",
    { timeout: 60_000 },
    async () => {
      const { findings } = await scanDemo();
      const report = formatMarkdown(findings);
      const runsCode = report.indexOf("## Runs code");
      expect(runsCode).toBeGreaterThanOrEqual(0);
      const otherHeadings = [...report.matchAll(/^## (?!Runs code).*/gm)].map((m) => m.index ?? 0);
      for (const at of otherHeadings) expect(at).toBeGreaterThan(runsCode);
      expect(report).toContain("Runs code: pipe-to-shell");
    },
  );
});
