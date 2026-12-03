import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { REASON_CODE_VERDICT, type Finding, type ReasonCode } from "@link-necromancer/core/pure";
import { ComparisonView } from "../../components/Comparison";
import { buildComparison, type ComparisonInput } from "../../lib/compare/comparison";
import type { PlanResponse } from "../../lib/api-types";
import { finding, keyOf, occurrence, plan, recallBoth, seanceEvidence } from "../helpers/scan-data";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const saved = { source: "saved", savedAt: "2026-01-10T08:00:00.000Z" } as const;
const live = { source: "live" } as const;
const KEY = keyOf(finding());
const p: PlanResponse = { ...plan(), commits: { "README.md:14": "abc1234def" } };

function input(over: Partial<ComparisonInput> = {}): ComparisonInput {
  return { key: KEY, finding: finding(), checkedAt: "2026-01-09T08:00:00.000Z", provenance: live, recallStatus: "none", overBudget: false, ...over };
}

const render = (i: ComparisonInput, plan_ = p) => renderToStaticMarkup(<ComparisonView comparison={buildComparison(i, plan_)} />);

const drifted = (over: Partial<Finding> = {}) =>
  finding({ verdict: "zombie", reasonCode: "content-drift", confidence: 0.82, evidence: { httpStatus: 200, seance: seanceEvidence() }, ...over });

describe("ComparisonView", () => {
  it("uses the sentence as the heading of the comparison section", () => {
    const html = render(input());
    const id = /<section aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeDefined();
    expect(html).toContain(`<h2 id="${id}"`);
    expect(html).toContain("README.md line 14 linked this page on 12 March 2019 (commit abc1234).");
  });

  it("shows verdict, reason, confidence, runs code, unverified and changed from in the header", () => {
    const pr = { ...plan({}, [occurrence({ kind: "code-command", execution: "pipe-to-shell" })]) };
    const html = render(
      input({ finding: finding({ verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.6, unverified: true, reRegistrationSignal: true }), previousVerdict: "alive" }),
      pr,
    );
    for (const text of ["Vampire", "domain changed hands", "60%", "Runs code", "curl | sh", "Unverified: the page was not compared with its archived copy", "Changed from Alive after comparing with the archive"])
      expect(html).toContain(text);
    expect(html).toContain("text-vampire");
  });

  it("shows the link as text with Copy, never as a link, for a vampire", () => {
    const html = render(input({ finding: finding({ verdict: "vampire", reasonCode: "domain-available" }) }));
    expect(html).not.toContain(`href="https://old-docs.example.com/guide"`);
    expect(html).toContain("Copy");
    const ghost = render(input());
    expect(ghost).toContain(`href="https://old-docs.example.com/guide"`);
    expect(ghost).toContain('rel="noopener noreferrer nofollow"');
  });

  it("states the archive pacing while the recall runs", () => {
    expect(render(input({ recallStatus: "running" }))).toContain("Fetching the archived copy (archive requests are paced 2 s apart)");
  });

  it("shows the legend only when passages are marked", () => {
    const marked = render(input({ finding: drifted() }));
    expect(marked).toContain("dashed underline: no longer on the page · solid underline: new");
    expect(marked).toContain("run-gone");
    expect(render(input())).not.toContain("dashed underline");
  });

  it("shows the date line and the evidence below the texts", () => {
    const html = render(input({ recallStatus: "done", recall: recallBoth(KEY, undefined, { timestamp: "20210101000000", status: 404 }) }));
    const dates = html.indexOf("<ol aria-label=\"Dates");
    expect(dates).toBeGreaterThan(html.indexOf("Then"));
    expect(html.indexOf("Evidence")).toBeGreaterThan(dates);
  });

  it("property 4: saved data says Saved with its date and Checked, never Today", () => {
    const codes = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];
    fc.assert(
      fc.property(fc.constantFrom(...codes), fc.boolean(), (reasonCode, withRecall) => {
        const f = finding({ verdict: REASON_CODE_VERDICT[reasonCode], reasonCode, evidence: { httpStatus: 200, seance: withRecall ? seanceEvidence() : undefined } });
        const html = render(input({ finding: f, provenance: saved }));
        expect(html).toContain("Saved 10 January 2026");
        expect(html).toContain("Checked 9 January 2026");
        expect(html).not.toContain("Today");
        expect(html).not.toContain("today");
      }),
    );
  });

  it("renders on the server with no client hooks", () => {
    const source = readFileSync(join(webDir, "components/Comparison.tsx"), "utf8");
    expect(source).not.toContain("use client");
    expect(source).not.toMatch(/\buse[A-Z]\w*\(/);
    expect(() => render(input({ finding: drifted() }))).not.toThrow();
  });

  it("property 19: page text, link text, paths and URLs render escaped", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const evil = `<iframe src=x>${s}`;
        const url = `https://x.example/${evil}`;
        const f = drifted({ canonicalUrl: url, evidence: { httpStatus: 200, seance: seanceEvidence({ archiveText: evil, liveText: `${evil} more` }) } });
        const pl = plan({}, [occurrence({ url, canonicalUrl: url, file: `${evil}.md`, linkText: evil })]);
        const html = renderToStaticMarkup(<ComparisonView comparison={buildComparison(input({ key: keyOf(f), finding: f }), pl)} />);
        expect(html).not.toContain("<iframe");
      }),
      { numRuns: 40 },
    );
  });
});
