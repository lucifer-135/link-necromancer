import { describe, expect, it } from "vitest";
import { formatReport } from "../src/format.js";
import type { AccuracyReport } from "../src/run.js";

function report(draft: boolean): AccuracyReport {
  return {
    draft,
    linkCount: 4,
    runTimeMs: 3_500,
    date: "2026-01-02T03:04:05.000Z",
    commit: "0123456789abcdef0123456789abcdef01234567",
    results: [],
    measures: {
      total: 4,
      aliveLabelled: 2,
      falseDead: 1,
      falseDeadRate: 0.5,
      perVerdict: [
        { verdict: "vampire", results: 0, matched: 0, share: null },
        { verdict: "ghost", results: 2, matched: 1, share: 0.5 },
        { verdict: "zombie", results: 0, matched: 0, share: null },
        { verdict: "wanderer", results: 0, matched: 0, share: null },
        { verdict: "alive", results: 1, matched: 1, share: 1 },
        { verdict: "unknown", results: 1, matched: 1, share: 1 },
      ],
      mismatches: [{ url: "https://nx.w3.org/page", expected: "alive", got: "ghost", reasonCode: "dns-nxdomain" }],
    },
  };
}

describe("formatReport", () => {
  it("prints the false dead rate, each verdict's share, run time, date and commit", () => {
    const text = formatReport(report(false));
    expect(text).toContain("False dead rate: 50.0 % (1 of 2 entries labelled alive)");
    expect(text).toMatch(/ghost\s+2 results\s+1 matched\s+50\.0 %/);
    expect(text).toMatch(/vampire\s+0 results\s+0 matched\s+n\/a/);
    expect(text).toContain("Run time: 3.5 s for 4 links");
    expect(text).toContain("Date: 2026-01-02T03:04:05.000Z");
    expect(text).toContain("Commit: 0123456789abcdef0123456789abcdef01234567");
    expect(text).toContain("https://nx.w3.org/page: labelled alive, got ghost/dns-nxdomain");
    expect(text).not.toMatch(/draft/i);
  });

  it("marks every figure as draft in a draft run", () => {
    const lines = formatReport(report(true)).split("\n");
    expect(lines[0]).toMatch(/^DRAFT/);
    const figureLines = lines.filter((line) => /%|n\/a|Run time/.test(line));
    expect(figureLines.length).toBe(8);
    for (const line of figureLines) expect(line).toMatch(/DRAFT/);
  });
});
