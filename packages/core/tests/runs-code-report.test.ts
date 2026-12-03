/**
 * Links that run code in reports and fixes (core changes C3, C10;
 * unbreakable-links task 8, properties 9 and 10).
 */

import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import type { ExecutionKind } from "../src/exec/types.js";
import { applyFixes, type PatchIo } from "../src/patch/index.js";
import { formatJson } from "../src/report/json.js";
import { formatMarkdown } from "../src/report/markdown.js";
import { formatPatch } from "../src/report/patch.js";
import { formatSarif } from "../src/report/sarif.js";
import { byRunsCodeThenPrecedence } from "../src/report/order.js";
import { resurrect } from "../src/resurrect/index.js";
import type { TargetCheck } from "../src/resurrect/types.js";
import type { Finding, FixCandidate, Occurrence } from "../src/types.js";
import { VERDICT_PRECEDENCE, type ReasonCode, type Verdict } from "../src/verdicts.js";
import { fakeNet } from "./support/fake-net.js";

const KINDS: ExecutionKind[] = [
  "pipe-to-shell",
  "git-clone",
  "package-install",
  "script-src",
  "workflow-uses",
];
const REASON: Record<Verdict, ReasonCode> = {
  vampire: "parked",
  ghost: "http-404",
  zombie: "soft-404",
  wanderer: "permanent-redirect",
  alive: "ok",
  unknown: "http-403",
};

/** One Markdown line per link: `[l<i>](https://acme.dev/p<i>)`. */
function line(i: number): string {
  return `[l${i}](https://acme.dev/p${i})\n`;
}

function occurrenceAt(
  i: number,
  content: string,
  execution: ExecutionKind | undefined,
): Occurrence {
  const url = `https://acme.dev/p${i}`;
  const lineText = line(i);
  const lineStart = Buffer.byteLength(content.slice(0, content.indexOf(lineText)), "utf8");
  const start = lineStart + lineText.indexOf("https://");
  const o: Occurrence = {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file: "README.md",
    line: i + 1,
    col: lineText.indexOf("https://") + 1,
    byteRange: { start, end: start + Buffer.byteLength(url) },
    nodeRange: { start: lineStart, end: lineStart + lineText.length - 1 },
    kind: "inline-link",
    linkText: `l${i}`,
    linkedAt: undefined,
  };
  if (execution !== undefined) o.execution = execution;
  return o;
}

interface Spec {
  verdict: Verdict;
  execution: ExecutionKind | undefined;
  /** Whether Finding.runsCode is filled (surfaces may build findings without it). */
  withField: boolean;
}

const spec: fc.Arbitrary<Spec> = fc.record({
  verdict: fc.constantFrom(...VERDICT_PRECEDENCE),
  execution: fc.option(fc.constantFrom(...KINDS), { nil: undefined }),
  withField: fc.boolean(),
});

function build(specs: Spec[]): { content: string; findings: Finding[] } {
  const content = specs.map((_, i) => line(i)).join("");
  const findings = specs.map((s, i): Finding => {
    const fix: FixCandidate = {
      url: `https://acme.dev/new${i}`,
      confidence: 0.99,
      source: "live-redirect",
      autoApply: true,
    };
    return {
      canonicalUrl: `https://acme.dev/p${i}`,
      fragment: undefined,
      occurrences: [occurrenceAt(i, content, s.execution)],
      verdict: s.verdict,
      reasonCode: REASON[s.verdict],
      confidence: 0.95,
      unverified: true,
      evidence: { httpStatus: 404 },
      fixes: s.verdict === "alive" || s.verdict === "unknown" ? [] : [fix],
      candidates: [],
      reRegistrationSignal: false,
      ...(s.withField ? { runsCode: s.execution ? [s.execution] : [] } : {}),
    };
  });
  return { content, findings };
}

const isCode = (f: Finding): boolean => f.occurrences.some((o) => o.execution !== undefined);

function assertCodeFirst(order: string[], findings: Finding[]): void {
  const code = new Set(findings.filter(isCode).map((f) => f.canonicalUrl));
  const firstOther = order.findIndex((u) => !code.has(u));
  const lastCode = order.reduce((acc, u, i) => (code.has(u) ? i : acc), -1);
  if (firstOther !== -1) expect(lastCode).toBeLessThan(firstOther);
}

describe("property 9: code-running findings come first in every core format", () => {
  it("JSON, SARIF, Markdown and patch", () => {
    fc.assert(
      fc.property(fc.array(spec, { minLength: 1, maxLength: 12 }), (specs) => {
        const { content, findings } = build(specs);

        const json = JSON.parse(formatJson(findings)) as Array<{
          canonicalUrl: string;
          runsCode: string[];
        }>;
        assertCodeFirst(
          json.map((j) => j.canonicalUrl),
          findings,
        );
        expect(json).toHaveLength(findings.length);

        const sarif = JSON.parse(formatSarif(findings)) as {
          runs: Array<{ results: Array<{ properties: { canonicalUrl: string } }> }>;
        };
        assertCodeFirst(
          sarif.runs[0]!.results.map((r) => r.properties.canonicalUrl),
          findings,
        );

        const md = formatMarkdown(findings).split("\n");
        const mdOrder = md.flatMap((l) => {
          const m = /`(https:\/\/acme\.dev\/p\d+)`/.exec(l);
          return m && l.startsWith("- ") ? [m[1]!] : [];
        });
        expect(mdOrder).toHaveLength(findings.length);
        assertCodeFirst(mdOrder, findings);

        const patch = formatPatch(findings, {}, new Map([["README.md", Buffer.from(content)]]));
        const patchOrder = [
          ...patch.matchAll(/^\[unverified\] \S+ (https:\/\/acme\.dev\/p\d+)/gm),
        ].map((m) => m[1]!);
        assertCodeFirst(patchOrder, findings);
        for (const f of findings.filter(isCode)) expect(patchOrder).not.toContain(f.canonicalUrl);
      }),
      { numRuns: 200 },
    );
  });

  it("the comparator puts code first, then verdict precedence, then URL", () => {
    const { findings } = build([
      { verdict: "vampire", execution: undefined, withField: true },
      { verdict: "unknown", execution: "git-clone", withField: false },
      { verdict: "ghost", execution: "pipe-to-shell", withField: true },
    ]);
    expect([...findings].sort(byRunsCodeThenPrecedence).map((f) => f.verdict)).toEqual([
      "ghost",
      "unknown",
      "vampire",
    ]);
  });
});

describe("property 10: applyFixes never changes a code-running occurrence", () => {
  it("for any finding set", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(spec, { minLength: 1, maxLength: 12 }), async (specs) => {
        const { content, findings } = build(specs);
        let written: Buffer | undefined;
        const io: PatchIo = {
          readFile: async () => Buffer.from(content),
          writeFile: async (_file, data) => {
            written = data;
          },
        };
        await applyFixes(findings, { minConfidence: 0.9 }, false, io);
        const out = (written ?? Buffer.from(content)).toString("utf8").split("\n");
        specs.forEach((s, i) => {
          if (s.execution !== undefined) expect(out[i]).toBe(line(i).trimEnd());
        });
      }),
      { numRuns: 200 },
    );
  });

  it("leaves every occurrence of a code-running finding alone, even ordinary ones", async () => {
    const content = line(0) + line(1);
    const a = occurrenceAt(0, content, "git-clone");
    const b = {
      ...occurrenceAt(1, content, undefined),
      url: "https://acme.dev/p0",
      rawUrl: "https://acme.dev/p1",
    };
    const finding: Finding = {
      canonicalUrl: "https://acme.dev/p0",
      fragment: undefined,
      occurrences: [a, b],
      verdict: "ghost",
      reasonCode: "http-404",
      confidence: 1,
      unverified: false,
      evidence: {},
      fixes: [
        { url: "https://acme.dev/new", confidence: 1, source: "live-redirect", autoApply: true },
      ],
      candidates: [],
      reRegistrationSignal: false,
      runsCode: ["git-clone"],
    };
    const summary = await applyFixes([finding], {}, true, {
      readFile: async () => Buffer.from(content),
      writeFile: async () => undefined,
    });
    expect(summary.patchedFiles).toEqual([]);
  });
});

describe("fix candidates and labels", () => {
  function verifier(map: Record<string, TargetCheck>) {
    return async (url: string): Promise<TargetCheck> =>
      map[url] ?? { verdict: "ghost", reasonCode: "http-404", finalUrl: url, redirectChain: [] };
  }
  const OLD = "https://acme.dev/install.sh";
  const NEW = "https://acme.dev/get/install.sh";
  const checks = {
    [OLD]: {
      verdict: "wanderer",
      reasonCode: "permanent-redirect",
      finalUrl: NEW,
      redirectChain: [{ url: OLD, status: 301 }],
    },
    [NEW]: { verdict: "alive", reasonCode: "ok", finalUrl: NEW, redirectChain: [] },
  } satisfies Record<string, TargetCheck>;

  function wanderer(runsCode: ExecutionKind[] | undefined): Finding {
    const content = `curl ${OLD} | sh\n`;
    return {
      canonicalUrl: OLD,
      fragment: undefined,
      occurrences: [
        {
          url: OLD,
          rawUrl: OLD,
          canonicalUrl: OLD,
          fragment: undefined,
          file: "README.md",
          line: 1,
          col: 6,
          byteRange: { start: 5, end: 5 + OLD.length },
          nodeRange: { start: 0, end: content.length - 1 },
          kind: "code-command",
          linkText: "",
          linkedAt: undefined,
          ...(runsCode ? { execution: runsCode[0]! } : {}),
        },
      ],
      verdict: "wanderer",
      reasonCode: "permanent-redirect",
      confidence: 0.98,
      unverified: false,
      evidence: { httpStatus: 200 },
      fixes: [],
      candidates: [],
      reRegistrationSignal: false,
      ...(runsCode ? { runsCode } : {}),
    };
  }

  it("resurrect sets autoApply: false on every candidate of a code-running finding", async () => {
    const n = fakeNet();
    const plain = await resurrect(
      {
        ...wanderer(undefined),
        occurrences: [{ ...wanderer(undefined).occurrences[0]!, kind: "inline-link" }],
      },
      n.ports,
      {},
      {
        verifyTarget: verifier(checks),
      },
    );
    expect(plain.map((c) => [c.url, c.autoApply])).toEqual([[NEW, true]]);
    const code = await resurrect(
      wanderer(["pipe-to-shell"]),
      n.ports,
      {},
      { verifyTarget: verifier(checks) },
    );
    expect(code.length).toBeGreaterThan(0);
    expect(code.every((c) => c.autoApply === false)).toBe(true);
  });

  it("resurrect sets autoApply: false for namespace-available", async () => {
    const n = fakeNet();
    const f: Finding = {
      ...wanderer(undefined),
      verdict: "ghost",
      reasonCode: "namespace-available",
    };
    const fixes = await resurrect(
      { ...f, verdict: "wanderer" },
      n.ports,
      {},
      { verifyTarget: verifier(checks) },
    );
    expect(fixes.every((c) => c.autoApply === false)).toBe(true);
  });

  it("Markdown and SARIF carry the Runs code label in words", () => {
    const f: Finding = {
      ...wanderer(["pipe-to-shell"]),
      fixes: [{ url: NEW, confidence: 0.98, source: "live-redirect", autoApply: false }],
    };
    const md = formatMarkdown([f]);
    expect(md).toContain("## Runs code (1)");
    expect(md).toContain("**Runs code: pipe-to-shell**");
    expect(md).toContain("never fixed automatically");
    const sarif = JSON.parse(formatSarif([f])) as {
      runs: Array<{
        results: Array<{ message: { text: string }; properties: Record<string, unknown> }>;
      }>;
    };
    const r = sarif.runs[0]!.results[0]!;
    expect(r.properties["necro/runsCode"]).toEqual(["pipe-to-shell"]);
    expect(r.properties.tags).toEqual(["runs-code"]);
    expect(r.message.text).toMatch(/^Runs code: pipe-to-shell\. /);
    const json = JSON.parse(formatJson([f])) as Array<{ runsCode: string[] }>;
    expect(json[0]!.runsCode).toEqual(["pipe-to-shell"]);

    const plain = JSON.parse(formatSarif([wanderer(undefined)])) as typeof sarif;
    expect(plain.runs[0]!.results[0]!.properties["necro/runsCode"]).toEqual([]);
    expect(plain.runs[0]!.results[0]!.properties.tags).toBeUndefined();
  });

  it("the patch format omits a code-running occurrence even with an auto-apply fix", () => {
    const content = `curl ${OLD} | sh\n`;
    const f: Finding = {
      ...wanderer(["pipe-to-shell"]),
      fixes: [{ url: NEW, confidence: 0.98, source: "live-redirect", autoApply: true }],
    };
    expect(formatPatch([f], {}, new Map([["README.md", Buffer.from(content)]]))).toBe("");
  });
});
