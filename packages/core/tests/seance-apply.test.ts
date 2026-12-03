/**
 * Tests for src/seance/apply.ts: applySeance re-runs Step 10 over
 * Finding.candidates with séance evidence, including the Phase C
 * re-registration table. Also checks that apply.ts, budget.ts and cdx.ts
 * pull in no Node built-in, directly or through imports.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { readFileSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applySeance } from "../src/seance/apply.js";
import { toCdxTimestamp } from "../src/seance/cdx.js";
import type { Finding, Occurrence, SeanceResult, VerdictCandidate } from "../src/types.js";

const DAY = 86_400_000;
const LINKED_AT = new Date("2018-06-01T00:00:00Z");

function occurrence(linkedAt: Date | undefined): Occurrence {
  return {
    url: "https://docs.acme.dev/guide",
    rawUrl: "https://docs.acme.dev/guide",
    canonicalUrl: "https://docs.acme.dev/guide",
    fragment: undefined,
    file: "README.md",
    line: 1,
    col: 1,
    byteRange: { start: 0, end: 27 },
    nodeRange: { start: 0, end: 27 },
    kind: "inline-link",
    linkText: "guide",
    linkedAt,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: "https://docs.acme.dev/guide",
    fragment: undefined,
    occurrences: [occurrence(LINKED_AT)],
    verdict: "alive",
    reasonCode: "ok",
    confidence: 1,
    unverified: false,
    evidence: { httpStatus: 200 },
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...overrides,
  };
}

const REREG_UNVERIFIED: VerdictCandidate = { verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.6 };
const PARKED: VerdictCandidate = { verdict: "vampire", reasonCode: "parked", confidence: 0.9 };
const SOFT404: VerdictCandidate = { verdict: "zombie", reasonCode: "soft-404", confidence: 0.85 };

function rereg(extra: VerdictCandidate[] = []): Finding {
  return finding({
    verdict: "vampire",
    reasonCode: "domain-reregistered",
    confidence: 0.6,
    unverified: true,
    candidates: [REREG_UNVERIFIED, ...extra],
    reRegistrationSignal: true,
  });
}

function seance(drift: number, daysAfter = 0): SeanceResult {
  return {
    ran: true,
    evidence: {
      snapshotTimestamp: toCdxTimestamp(new Date(LINKED_AT.getTime() + daysAfter * DAY)),
      snapshotUrl: "https://web.archive.org/web/20180601000000id_/https://docs.acme.dev/guide",
      drift,
      liveText: "now",
      archiveText: "then",
      wordDiff: "",
    },
  };
}

const NOT_RUN: SeanceResult = { ran: false };

describe("content-drift", () => {
  it("drift below the threshold leaves the finding alive", () => {
    const out = applySeance(finding(), seance(0.59), {});
    expect(out.verdict).toBe("alive");
    expect(out.reasonCode).toBe("ok");
    expect(out.evidence.seance?.drift).toBe(0.59);
    expect(out.candidates).toEqual([]);
  });

  it("drift at the threshold gives zombie/content-drift with formula confidence (R8.6, R8.7)", () => {
    const out = applySeance(finding(), seance(0.6), {});
    expect(out.verdict).toBe("zombie");
    expect(out.reasonCode).toBe("content-drift");
    expect(out.confidence).toBeCloseTo(0.8, 10);
    expect(out.unverified).toBe(false);
  });

  it("uses closeness from the earliest linkedAt", () => {
    const f = finding({ occurrences: [occurrence(new Date(LINKED_AT.getTime() + 100 * DAY)), occurrence(LINKED_AT)] });
    const out = applySeance(f, seance(1, 182.5), {});
    expect(out.confidence).toBeCloseTo(0.75, 10);
  });

  it("honours seance.driftThreshold from the config", () => {
    expect(applySeance(finding(), seance(0.5), { seance: { driftThreshold: 0.4 } }).reasonCode).toBe("content-drift");
    expect(applySeance(finding(), seance(0.7), { seance: { driftThreshold: 0.75 } }).reasonCode).toBe("ok");
  });

  it("adds no content-drift when the live page did not answer 200", () => {
    const out = applySeance(finding({ evidence: { httpStatus: 404 } }), seance(0.9), {});
    expect(out.reasonCode).toBe("ok");
  });

  it("a higher-precedence zombie code wins over content-drift", () => {
    const out = applySeance(finding({ candidates: [SOFT404] }), seance(0.9), {});
    expect(out.reasonCode).toBe("soft-404");
    expect(out.candidates.map((c) => c.reasonCode).sort()).toEqual(["content-drift", "soft-404"]);
  });

  it("replaces an earlier content-drift candidate instead of stacking a second one", () => {
    const first = applySeance(finding(), seance(0.9), {});
    const second = applySeance(first, seance(0.2), {});
    expect(second.reasonCode).toBe("ok");
    expect(second.candidates).toEqual([]);
    expect(second.evidence.seance?.drift).toBe(0.2);
  });
});

describe("re-registration table (Phase C)", () => {
  it("drift >= 0.8 gives vampire/domain-reregistered 0.9, verified", () => {
    const out = applySeance(rereg(), seance(0.8), {});
    expect(out.verdict).toBe("vampire");
    expect(out.reasonCode).toBe("domain-reregistered");
    expect(out.confidence).toBe(0.9);
    expect(out.unverified).toBe(false);
  });

  it("drift < 0.8 removes the vampire candidate; content-drift may remain", () => {
    const drifted = applySeance(rereg(), seance(0.7), {});
    expect(drifted.verdict).toBe("zombie");
    expect(drifted.reasonCode).toBe("content-drift");
    expect(drifted.unverified).toBe(false);
    expect(drifted.candidates.some((c) => c.reasonCode === "domain-reregistered")).toBe(false);

    const same = applySeance(rereg(), seance(0.1), {});
    expect(same.verdict).toBe("alive");
    expect(same.unverified).toBe(false);
  });

  it("séance not run gives vampire/domain-reregistered 0.6, unverified", () => {
    const out = applySeance(rereg(), NOT_RUN, {});
    expect(out.verdict).toBe("vampire");
    expect(out.reasonCode).toBe("domain-reregistered");
    expect(out.confidence).toBe(0.6);
    expect(out.unverified).toBe(true);
  });

  it("parked wins over domain-reregistered in every row", () => {
    for (const s of [seance(0.95), seance(0.3), NOT_RUN]) {
      const out = applySeance(rereg([PARKED]), s, {});
      expect(out.reasonCode).toBe("parked");
      expect(out.confidence).toBe(0.9);
      expect(out.unverified).toBe(false);
    }
  });

  it("never returns alive when the signal is set and drift >= 0.8", () => {
    fc.assert(
      fc.property(fc.double({ min: 0.8, max: 1, noNaN: true }), fc.integer({ min: 0, max: 400 }), (drift, days) => {
        const out = applySeance(rereg(), seance(drift, days), {});
        expect(out.verdict).toBe("vampire");
      }),
    );
  });

  it("ran: true without evidence counts as not run", () => {
    const out = applySeance(rereg(), { ran: true }, {});
    expect(out.confidence).toBe(0.6);
    expect(out.unverified).toBe(true);
  });
});

describe("a séance that did not run adds no information", () => {
  it("keeps earlier séance evidence and its content-drift verdict", () => {
    const drifted = applySeance(finding(), seance(0.9), {});
    const out = applySeance(drifted, NOT_RUN, {});
    expect(out.reasonCode).toBe("content-drift");
    expect(out.evidence.seance?.drift).toBe(0.9);
  });

  it("does not make an alive finding dead", () => {
    const out = applySeance(finding(), NOT_RUN, {});
    expect(out.verdict).toBe("alive");
    expect(out.evidence.seance).toBeUndefined();
  });

  it("keeps the verified re-registration result from an earlier séance", () => {
    const verified = applySeance(rereg(), seance(0.9), {});
    const out = applySeance(verified, NOT_RUN, {});
    expect(out.confidence).toBe(0.9);
    expect(out.unverified).toBe(false);
  });

  it("ignores evidence whose drift is not a number in [0, 1]", () => {
    for (const drift of [Number.NaN, -0.1, 1.5, Number.POSITIVE_INFINITY]) {
      const out = applySeance(finding(), seance(drift), {});
      expect(out.verdict).toBe("alive");
      expect(out.evidence.seance).toBeUndefined();
    }
  });
});

describe("purity", () => {
  it("does not mutate its inputs", () => {
    const f = rereg([PARKED]);
    const s = seance(0.9);
    const before = JSON.stringify({ f, s });
    applySeance(f, s, { seance: { driftThreshold: 0.5 } });
    expect(JSON.stringify({ f, s })).toBe(before);
  });

  it("keeps unrelated candidates and fields", () => {
    const f = finding({ candidates: [SOFT404], fixes: [{ url: "https://x.dev", confidence: 0.9, source: "sitemap", autoApply: false }] });
    const out = applySeance(f, seance(0.1), {});
    expect(out.candidates).toEqual([SOFT404]);
    expect(out.fixes).toEqual(f.fixes);
    expect(out.occurrences).toEqual(f.occurrences);
  });
});

// ── Browser safety: no Node built-in in the import graph ──────────────────────

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/g;
const BUILTINS = new Set(builtinModules);

/** Value (non-type-only) imports reachable from `entry`, as bare specifiers. */
function reachableBareImports(entry: string): { files: string[]; bare: string[] } {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(IMPORT_RE)) {
      if (m[1]) continue; // `import type` is erased at compile time
      const spec = m[2] as string;
      if (spec.startsWith(".")) {
        const target = resolve(dirname(file), spec.replace(/\.js$/, ".ts"));
        expect(existsSync(target), `${file} imports missing ${spec}`).toBe(true);
        stack.push(target);
      } else {
        bare.add(spec);
      }
    }
  }
  return { files: [...seen], bare: [...bare] };
}

describe("browser safety", () => {
  for (const name of ["apply.ts", "budget.ts", "cdx.ts"]) {
    it(`seance/${name} reaches no Node built-in`, () => {
      const { files, bare } = reachableBareImports(resolve(SRC, "seance", name));
      const node = bare.filter((s) => s.startsWith("node:") || BUILTINS.has(s.split("/")[0] as string));
      expect(node, `reached via ${files.join(", ")}`).toEqual([]);
      for (const file of files) {
        expect(readFileSync(file, "utf8")).not.toMatch(/\bBuffer\b|\bprocess\./);
      }
    });
  }

  it("apply.ts uses the shared precedence resolver", () => {
    const { files } = reachableBareImports(resolve(SRC, "seance", "apply.ts"));
    expect(files).toContain(resolve(SRC, "check", "precedence.ts"));
  });
});
