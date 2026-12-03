import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Run } from "../../lib/compare/align";
import { excerptRuns } from "../../lib/compare/excerpt";

const runArb = fc.record({
  text: fc.stringMatching(/^[a-z ,.\n]{0,30}$/),
  change: fc.constantFrom("same" as const, "removed" as const, "added" as const),
});

const words = (s: string) => s.split(/\s+/).filter((w) => w !== "").length;

describe("excerptRuns", () => {
  it("keeps a prefix of whole words, at most the limit, and says when it cut", () => {
    fc.assert(
      fc.property(fc.array(runArb, { maxLength: 12 }), fc.integer({ min: 1, max: 20 }), (runs: Run[], limit) => {
        const all = runs.map((r) => r.text).join("");
        const out = excerptRuns(runs, limit);
        const kept = out.runs.map((r) => r.text).join("");
        expect(all.startsWith(kept)).toBe(true);
        expect(words(kept)).toBeLessThanOrEqual(limit);
        expect(out.cut).toBe(words(all) > limit);
        if (out.cut) {
          expect(words(kept)).toBe(limit);
          expect(kept).toMatch(/\S$/);
          expect(all.slice(kept.length)).toMatch(/^\s/);
        } else expect(kept).toBe(all);
        for (const [i, r] of out.runs.entries()) expect(r.change).toBe(runs[i].change);
      }),
    );
  });

  it("cuts inside a run and keeps its mark", () => {
    const out = excerptRuns(
      [
        { text: "one two ", change: "same" },
        { text: "three four five", change: "removed" },
      ],
      3,
    );
    expect(out).toEqual({ runs: [{ text: "one two ", change: "same" }, { text: "three", change: "removed" }], cut: true });
  });
});
