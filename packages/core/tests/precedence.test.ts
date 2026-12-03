/**
 * Tests for src/check/precedence.ts (Step 10 precedence resolution).
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  REASON_PRIORITY,
  compareCandidates,
  resolveCandidates,
} from "../src/check/precedence.js";
import { VERDICT_PRECEDENCE } from "../src/verdicts.js";
import type { ReasonCode, Verdict } from "../src/verdicts.js";
import type { VerdictCandidate } from "../src/types.js";

const REASONS_BY_VERDICT: Record<Verdict, ReasonCode[]> = {
  vampire: ["domain-available", "domain-reregistered", "parked", "hostile-redirect", "page-hijacked", "namespace-available"],
  ghost: ["http-404", "http-410", "dns-nxdomain", "connection-refused"],
  zombie: ["soft-404", "redirect-to-root", "content-drift", "fragment-missing"],
  wanderer: ["permanent-redirect", "https-upgrade"],
  alive: ["ok"],
  unknown: ["http-403", "http-429", "http-999", "http-5xx", "timeout", "tls-error", "skipped"],
};

function c(verdict: Verdict, reasonCode: ReasonCode, confidence = 0.5): VerdictCandidate {
  return { verdict, reasonCode, confidence };
}

const candidateArb: fc.Arbitrary<VerdictCandidate> = fc
  .constantFrom(...VERDICT_PRECEDENCE)
  .chain((verdict) =>
    fc.record({
      verdict: fc.constant(verdict),
      reasonCode: fc.constantFrom(...REASONS_BY_VERDICT[verdict]),
      confidence: fc.double({ min: 0, max: 1, noNaN: true }),
    }),
  );

describe("REASON_PRIORITY", () => {
  it("lists every reason code from the verdict table exactly once", () => {
    const all = Object.values(REASONS_BY_VERDICT).flat();
    // The verdict table defines 24 codes (6 + 4 + 4 + 2 + 1 + 7).
    expect(all).toHaveLength(24);
    expect(REASON_PRIORITY).toHaveLength(all.length);
    expect(new Set(REASON_PRIORITY)).toEqual(new Set(all));
  });

  it("orders vampire codes domain-available > parked > hostile-redirect > page-hijacked > domain-reregistered", () => {
    const idx = (r: ReasonCode) => REASON_PRIORITY.indexOf(r);
    expect(idx("domain-available")).toBeLessThan(idx("parked"));
    expect(idx("parked")).toBeLessThan(idx("hostile-redirect"));
    expect(idx("hostile-redirect")).toBeLessThan(idx("page-hijacked"));
    expect(idx("page-hijacked")).toBeLessThan(idx("domain-reregistered"));
  });
});

describe("resolveCandidates", () => {
  it("returns alive/ok with confidence 1.0 when there are no candidates", () => {
    expect(resolveCandidates([])).toEqual({ verdict: "alive", reasonCode: "ok", confidence: 1 });
  });

  it("applies vampire > ghost > zombie > wanderer > alive > unknown", () => {
    const all = [
      c("unknown", "http-403", 0),
      c("alive", "ok", 1),
      c("wanderer", "permanent-redirect", 0.9),
      c("zombie", "soft-404", 0.85),
      c("ghost", "http-404", 1),
      c("vampire", "parked", 0.9),
    ];
    const expected: Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"];
    for (let i = 0; i < expected.length; i++) {
      expect(resolveCandidates(all.slice(0, all.length - i)).verdict).toBe(expected[i]);
    }
  });

  it("prefers parked over domain-reregistered even at equal confidence", () => {
    const r = resolveCandidates([
      c("vampire", "domain-reregistered", 0.9),
      c("vampire", "parked", 0.9),
    ]);
    expect(r.reasonCode).toBe("parked");
  });

  it("prefers domain-available over every other vampire code", () => {
    const r = resolveCandidates([
      c("vampire", "hostile-redirect", 0.85),
      c("vampire", "domain-available", 0.95),
      c("vampire", "parked", 0.9),
    ]);
    expect(r.reasonCode).toBe("domain-available");
  });

  it("picks the higher confidence when verdict and reason code tie", () => {
    const r = resolveCandidates([
      c("wanderer", "permanent-redirect", 0.6),
      c("wanderer", "permanent-redirect", 0.9),
    ]);
    expect(r.confidence).toBe(0.9);
  });

  it("does not mutate its input", () => {
    const input = [c("unknown", "timeout", 0), c("ghost", "http-410", 1)];
    const copy = structuredClone(input);
    resolveCandidates(input);
    expect(input).toEqual(copy);
  });

  it("property: the winner has the highest-precedence verdict among the candidates", () => {
    fc.assert(
      fc.property(fc.array(candidateArb, { minLength: 1, maxLength: 12 }), (cands) => {
        const winner = resolveCandidates(cands);
        const best = Math.min(...cands.map((x) => VERDICT_PRECEDENCE.indexOf(x.verdict)));
        expect(VERDICT_PRECEDENCE.indexOf(winner.verdict)).toBe(best);
        expect(cands).toContainEqual(winner);
      }),
    );
  });

  it("property: the result does not depend on candidate order", () => {
    fc.assert(
      fc.property(
        fc.array(candidateArb, { minLength: 1, maxLength: 12 }).chain((arr) =>
          fc.tuple(fc.constant(arr), fc.shuffledSubarray(arr, { minLength: arr.length })),
        ),
        ([a, b]) => {
          expect(resolveCandidates(a)).toEqual(resolveCandidates(b));
        },
      ),
    );
  });

  it("compareCandidates sorts the winner first", () => {
    const sorted = [c("unknown", "skipped", 0), c("ghost", "http-404", 1)].sort(compareCandidates);
    expect(sorted[0]?.verdict).toBe("ghost");
  });
});
