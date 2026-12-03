import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FixCandidate } from "@link-necromancer/core/pure";
import { DateLine } from "../../components/DateLine";
import { EvidenceList } from "../../components/EvidenceList";
import { evidenceLines } from "../../lib/compare/comparison";
import { buildTimeline } from "../../lib/compare/timeline";
import { finding, seanceEvidence } from "../helpers/scan-data";

const live = { source: "live" } as const;

const groups = buildTimeline({
  linkedAt: new Date("2019-02-28T10:00:00Z"),
  linkedCommit: "abc1234def",
  newestCapture: { timestamp: "20210602120000", status: 404 },
  finding: finding({ reRegistrationSignal: true, evidence: { rdapRegistrationDate: new Date("2023-05-10T00:00:00Z") } }),
  checkedAt: "2026-01-10T08:00:00.000Z",
  provenance: live,
});

describe("DateLine", () => {
  it("is an ordered list of <time> elements with each moment's source", () => {
    const html = renderToStaticMarkup(<DateLine groups={groups} />);
    expect(html).toContain("<ol");
    expect(html.match(/<li/g)?.length).toBe(4);
    expect([...html.matchAll(/<time dateTime="([^"]+)"|<time datetime="([^"]+)"/gi)].map((m) => m[1] ?? m[2])).toEqual([
      "2019-02-28",
      "2021-06-02",
      "2023-05-10",
      "2026-01-10",
    ]);
    for (const text of ["Linked", "git blame, commit abc1234", "Last archived (status 404)", "Wayback Machine", "Domain changed hands", "RDAP registration date", "Today", "Link Necromancer check"])
      expect(html).toContain(text);
  });

  it("merges moments on one day into one item", () => {
    const g = buildTimeline({ linkedAt: new Date("2026-01-10T01:00:00Z"), finding: finding(), checkedAt: "2026-01-10T08:00:00.000Z", provenance: live });
    const html = renderToStaticMarkup(<DateLine groups={g} />);
    expect(html.match(/<li/g)?.length).toBe(1);
    expect(html).toContain("Linked");
    expect(html).toContain("Today");
  });

  it("renders nothing without moments", () => {
    expect(renderToStaticMarkup(<DateLine groups={[]} />)).toBe("");
  });

  it("spaces moments in proportion to time", () => {
    const html = renderToStaticMarkup(<DateLine groups={groups} />);
    const cols = /--date-cols:([^;"]+)/.exec(html)?.[1] ?? "";
    expect(cols.match(/fr/g)?.length).toBe(3);
  });
});

describe("EvidenceList", () => {
  const fixes: FixCandidate[] = [
    { url: "https://web.archive.org/web/2019/https://a.example/", confidence: 0.9, source: "snapshot-pin", autoApply: true },
    { url: "https://a.example/new", confidence: 0.62, source: "sitemap", autoApply: false },
  ];

  it("lists every evidence field present, drift with the 0.6 and 0.8 marks", () => {
    const f = finding({
      evidence: {
        httpStatus: 200,
        dnsResult: "resolved",
        rdapRegistrationDate: new Date("2023-05-10T00:00:00Z"),
        softProbeStatus: 200,
        softProbeSimilarity: 0.91,
        seance: seanceEvidence({ drift: 0.7 }),
      },
    });
    const html = renderToStaticMarkup(<EvidenceList lines={evidenceLines(f)} fixes={[]} />);
    for (const label of ["HTTP status", "DNS", "RDAP registration date", "Probe status", "Probe similarity", "Text changed"]) expect(html).toContain(label);
    expect(html).toContain("70% of the text changed (above the 60% mark for changed text, below the 80% mark for a different site)");
  });

  it("lists every fix with its source, confidence and auto-apply", () => {
    const html = renderToStaticMarkup(<EvidenceList lines={[]} fixes={fixes} />);
    expect(html).toContain("Wayback snapshot");
    expect(html).toContain("Sitemap match");
    expect(html).toContain("90%");
    expect(html).toContain("62%");
    expect(html).toContain("Safe to apply automatically");
    expect(html).toContain("Needs review");
    expect(html).toContain('href="https://a.example/new"');
  });

  it("says when no fix was found", () => {
    expect(renderToStaticMarkup(<EvidenceList lines={[]} fixes={[]} fixState="done" />)).toContain("No fix found");
    expect(renderToStaticMarkup(<EvidenceList lines={[]} fixes={[]} fixState="pending" />)).toContain("Searching for a fix");
  });

  it("property 19: evidence values and fix URLs render escaped", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const evil = `<svg onload=alert(1)>${s}`;
        const html =
          renderToStaticMarkup(<EvidenceList lines={[{ label: evil, value: `301 https://x.example/${evil}`, href: null }]} fixes={[{ url: `https://x.example/${evil}`, confidence: 0.5, source: "sitemap", autoApply: false }]} />) +
          renderToStaticMarkup(<DateLine groups={[{ date: "2020-01-01", offsetPct: 0, moments: [{ kind: "linked", date: "2020-01-01", label: evil, source: evil }] }]} />);
        expect(html).not.toContain("<svg");
      }),
      { numRuns: 50 },
    );
  });
});
