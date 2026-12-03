import { describe, expect, it } from "vitest";
import type { Finding } from "@link-necromancer/core/pure";
import type { RecallResponse } from "../../lib/api-types";
import {
  buildComparison,
  evidenceLines,
  forLanding,
  type ComparisonInput,
  type PlanView,
} from "../../lib/compare/comparison";
import { finding, keyOf, occurrence, plan, recallBoth, seanceEvidence, target } from "../helpers/scan-data";

const live = { source: "live" } as const;
const KEY = keyOf(finding());

function input(over: Partial<ComparisonInput> = {}): ComparisonInput {
  return {
    key: KEY,
    finding: finding(),
    checkedAt: "2026-01-10T08:00:00.000Z",
    provenance: live,
    recallStatus: "none",
    overBudget: false,
    ...over,
  };
}

const drifted = (over: Partial<Finding> = {}) =>
  finding({
    verdict: "zombie",
    reasonCode: "content-drift",
    confidence: 0.82,
    evidence: { httpStatus: 200, seance: seanceEvidence() },
    ...over,
  });

function view(over: Partial<PlanView> = {}): PlanView {
  const p = plan();
  return { occurrences: p.occurrences, commits: p.commits, targets: p.targets, ...over };
}

describe("buildComparison: sentence", () => {
  it("names the file, line, date and commit of the earliest occurrence", () => {
    const p = plan({}, [
      occurrence({ file: "docs/a.md", line: 3, linkedAt: new Date("2021-01-01T00:00:00Z") }),
      occurrence({ file: "README.md", line: 14, linkedAt: new Date("2019-03-12T10:00:00Z") }),
    ]);
    const c = buildComparison(input(), { ...p, commits: { "README.md:14": "abc1234def5678" } });
    expect(c.header.sentence).toBe("README.md line 14 linked this page on 12 March 2019 (commit abc1234).");
  });

  it("leaves the commit out when blame gave none", () => {
    expect(buildComparison(input(), view()).header.sentence).toBe(
      "README.md line 14 linked this page on 12 March 2019.",
    );
  });

  it("says the date is unknown without blame", () => {
    const p = plan({}, [occurrence({ linkedAt: undefined })]);
    expect(buildComparison(input(), p).header.sentence).toBe(
      "README.md line 14 links this page; the date it was added is unknown.",
    );
  });

  it("only uses occurrences of this key", () => {
    const p = plan({}, [
      occurrence({ url: "https://other.example/x", canonicalUrl: "https://other.example/x", file: "x.md", line: 1, linkedAt: new Date("2010-01-01T00:00:00Z") }),
      occurrence(),
    ]);
    expect(buildComparison(input(), p).header.sentence).toContain("README.md line 14");
  });
});

describe("buildComparison: header", () => {
  it("carries verdict, plain reason, confidence, unverified and provenance", () => {
    const c = buildComparison(
      input({ finding: finding({ verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.6, unverified: true, reRegistrationSignal: true }) }),
      view(),
    );
    expect(c.header).toMatchObject({
      verdict: "vampire",
      reason: "domain changed hands",
      confidence: 0.6,
      unverified: true,
      provenance: live,
    });
    expect(c.header.changedFrom).toBeUndefined();
  });

  it("states the earlier verdict when the archive changed it", () => {
    const c = buildComparison(input({ finding: drifted(), previousVerdict: "alive" }), view());
    expect(c.header.changedFrom).toBe("alive");
    const same = buildComparison(input({ finding: drifted(), previousVerdict: "zombie" }), view());
    expect(same.header.changedFrom).toBeUndefined();
  });

  it("shows the runs-code kind from the occurrences", () => {
    const p = plan({}, [occurrence({ kind: "code-command", execution: "pipe-to-shell" })]);
    expect(buildComparison(input(), p).header.runsCode).toBe("curl | sh");
    expect(buildComparison(input(), view()).header.runsCode).toBeUndefined();
  });
});

describe("buildComparison: then side", () => {
  it("shows archived text from a both-sides recall", () => {
    const f = drifted({ evidence: { httpStatus: 200 } });
    const c = buildComparison(
      input({ finding: f, recallStatus: "done", recall: recallBoth(KEY, seanceEvidence()) }),
      view(),
    );
    expect(c.then).toEqual({
      kind: "text",
      capturedAt: "2019-03-04T12:00:00.000Z",
      snapshotUrl: seanceEvidence().snapshotUrl,
      text: "Install with make. Run the command below.",
    });
  });

  it("shows archived text from a then-only recall", () => {
    const recall: RecallResponse = {
      key: KEY,
      want: "then",
      then: { ran: true, snapshotTimestamp: "20180101000000", snapshotUrl: "https://web.archive.org/web/20180101000000id_/x", archiveText: "Old words." },
      archive: { status: "ok", newest: { timestamp: "20220101000000", status: 404 } },
    };
    const c = buildComparison(input({ recallStatus: "done", recall }), view());
    expect(c.then).toMatchObject({ kind: "text", text: "Old words.", capturedAt: "2018-01-01T00:00:00.000Z" });
  });

  it("uses séance evidence already on the finding (saved data)", () => {
    const c = buildComparison(input({ finding: drifted() }), view());
    expect(c.then.kind).toBe("text");
  });

  it("is fetching while the recall runs", () => {
    expect(buildComparison(input({ recallStatus: "running" }), view()).then).toEqual({ kind: "fetching" });
  });

  it("shows the lock facts when there is no archived text", () => {
    const lock = { writtenAt: "2019-03-12", title: "Guide", hasFingerprint: true };
    const p = view({ targets: [target({ lock })] });
    const recall: RecallResponse = { key: KEY, want: "then", then: { ran: false }, archive: { status: "ok", newest: { timestamp: "20200101000000", status: 404 } }, lockEstimate: 0.4 };
    expect(buildComparison(input({ recallStatus: "done", recall }), p).then).toEqual({ kind: "lock", lock, estimate: 0.4 });
    expect(buildComparison(input(), p).then).toEqual({ kind: "lock", lock });
  });

  it("missing: no-date when blame gave no date", () => {
    const p = plan({}, [occurrence({ linkedAt: undefined })]);
    const f = finding({ verdict: "alive", reasonCode: "ok", evidence: { httpStatus: 200 } });
    expect(buildComparison(input({ finding: f }), p).then).toEqual({ kind: "missing", why: "no-date" });
  });

  it("missing: no-capture-near-date when the recall found nothing but the archive has captures", () => {
    const recall: RecallResponse = { key: KEY, want: "then", then: { ran: false }, archive: { status: "ok", newest: { timestamp: "20200101000000", status: 404 } } };
    expect(buildComparison(input({ recallStatus: "done", recall }), view()).then).toEqual({ kind: "missing", why: "no-capture-near-date" });
  });

  it("missing: no-record only when a successful query shows no capture for a dead link", () => {
    const recall: RecallResponse = { key: KEY, want: "then", then: { ran: false }, archive: { status: "ok" } };
    expect(buildComparison(input({ recallStatus: "done", recall }), view()).then).toEqual({ kind: "missing", why: "no-record" });
    const unknown = finding({ verdict: "unknown", reasonCode: "timeout", evidence: {} });
    expect(buildComparison(input({ finding: unknown, recallStatus: "done", recall }), view()).then).toEqual({ kind: "missing", why: "no-capture-near-date" });
  });

  it("missing: no-record from the core flag", () => {
    const f = finding({ evidence: { httpStatus: 404, archiveHistory: "never-captured" } });
    expect(buildComparison(input({ finding: f }), view()).then).toEqual({ kind: "missing", why: "no-record" });
  });

  it("missing: archive-unavailable on a failed or slow recall, never no-record", () => {
    const recall: RecallResponse = { key: KEY, want: "then", then: { ran: false }, archive: { status: "unavailable" }, reason: "archive-unavailable" };
    expect(buildComparison(input({ recallStatus: "done", recall }), view()).then).toEqual({ kind: "missing", why: "archive-unavailable" });
    expect(buildComparison(input({ recallStatus: "failed" }), view()).then).toEqual({ kind: "missing", why: "archive-unavailable" });
  });

  it("missing: over-budget and not-yet before any recall", () => {
    expect(buildComparison(input({ overBudget: true }), view()).then).toEqual({ kind: "missing", why: "over-budget" });
    expect(buildComparison(input({ recallStatus: "queued" }), view()).then).toEqual({ kind: "missing", why: "not-yet" });
  });
});

describe("buildComparison: now side", () => {
  it("shows live text when the statement allows it", () => {
    const c = buildComparison(input({ finding: drifted() }), view());
    expect(c.now).toMatchObject({ kind: "text", checkedAt: "2026-01-10T08:00:00.000Z", text: seanceEvidence().liveText });
    expect(c.now.statement.headline).toBe("The page is still there, but its text has changed.");
  });

  it("states what took the page's place when it is gone", () => {
    const c = buildComparison(input(), view());
    expect(c.now).toMatchObject({ kind: "statement", checkedAt: "2026-01-10T08:00:00.000Z" });
    expect(c.now.statement.headline).toBe("Nothing. The server answers 404 Not Found.");
  });

  it.each(["parked", "hostile-redirect", "page-hijacked"] as const)("never carries the live text of a %s page", (reasonCode) => {
    const f = finding({
      verdict: "vampire",
      reasonCode,
      evidence: {
        httpStatus: 200,
        redirectChain: [{ url: "https://evil.example/landing", status: 200 }],
        seance: seanceEvidence({ liveText: "BUY THIS DOMAIN NOW" }),
      },
    });
    const c = buildComparison(input({ finding: f }), view());
    expect(c.now.kind).toBe("statement");
    expect(JSON.stringify(c.now)).not.toContain("BUY THIS DOMAIN NOW");
    expect(JSON.stringify(c.evidence)).not.toContain("BUY THIS DOMAIN NOW");
    expect(c.alignment).toBeUndefined();
  });

  it("quotes the first words of a hijacked page after the sentence, from the recalled live text, never the whole page", () => {
    const liveText = `Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025, then ${"more betting words ".repeat(40)}`;
    const hijacked = (category: "gambling" | "adult") =>
      finding({
        verdict: "vampire",
        reasonCode: "page-hijacked",
        confidence: 0.9,
        evidence: { httpStatus: 200, hijack: { category, terms: ["sportsbook"] } },
      });
    const recall = recallBoth(KEY, seanceEvidence({ liveText, drift: 1 }));
    const c = buildComparison(input({ finding: hijacked("gambling"), recall, recallStatus: "done" }), view());
    expect(c.now.kind).toBe("statement");
    expect(c.now.statement.quote).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    expect(JSON.stringify(c.now)).not.toContain("more betting words");
    const adult = buildComparison(input({ finding: hijacked("adult"), recall, recallStatus: "done" }), view());
    expect(adult.now.statement.quote).toBeUndefined();
    expect(JSON.stringify(adult.now)).not.toContain("Sportsbook");
  });

  it("is fetching while a both-sides recall runs", () => {
    const f = finding({ verdict: "alive", reasonCode: "ok", evidence: { httpStatus: 200 } });
    expect(buildComparison(input({ finding: f, recallStatus: "running" }), view()).now.kind).toBe("fetching");
    expect(buildComparison(input({ recallStatus: "running" }), view()).now.kind).toBe("statement");
  });
});

describe("buildComparison: alignment, date line, evidence, fixes", () => {
  it("aligns only when both sides are text", () => {
    const both = buildComparison(input({ finding: drifted() }), view());
    expect(both.alignment?.status).toBe("aligned");
    expect(buildComparison(input(), view()).alignment).toBeUndefined();
  });

  it("builds the date line from blame, the newest capture and the check", () => {
    const p = { ...plan(), commits: { "README.md:14": "abc1234def5678" } };
    const recall = recallBoth(KEY, undefined, { timestamp: "20210602000000", status: 404 });
    const c = buildComparison(input({ recallStatus: "done", recall }), p);
    expect(c.timeline.flatMap((g) => g.moments.map((m) => `${m.label} | ${m.source}`))).toEqual([
      "Linked | git blame, commit abc1234",
      "Last archived (status 404) | Wayback Machine",
      "Today | Link Necromancer check",
    ]);
  });

  it("uses the lock's written date when blame has none", () => {
    const p = plan({}, [occurrence({ linkedAt: undefined })]);
    const withLock = { ...p, targets: [target({ linkedAt: undefined, lock: { writtenAt: "2018-05-01", hasFingerprint: true } })] };
    const c = buildComparison(input(), withLock);
    expect(c.timeline[0].moments[0]).toMatchObject({ label: "Linked", source: "links.lock", date: "2018-05-01" });
  });

  it("passes the fixes through", () => {
    const fixes = [{ url: "https://web.archive.org/web/2019/x", confidence: 0.9, source: "snapshot-pin" as const, autoApply: true }];
    expect(buildComparison(input({ finding: finding({ fixes }) }), view()).fixes).toEqual(fixes);
  });
});

describe("evidenceLines", () => {
  it("lists every evidence field that is present", () => {
    const f = finding({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      evidence: {
        httpStatus: 200,
        redirectChain: [{ url: "https://new.example/", status: 301 }],
        dnsResult: "resolved",
        rdapRegistrationDate: new Date("2023-05-10T00:00:00Z"),
        ssrfRejected: true,
        parkingNs: true,
        pageSignatureMatch: true,
        softProbeStatus: 200,
        softProbeSimilarity: 0.93,
        seance: seanceEvidence({ drift: 0.85 }),
        githubOwner: { name: "gone-owner", status: "missing" },
        archiveHistory: "never-captured",
        reference: { source: "links.lock", recordedAt: "2019-03-12", drift: 0.4, titleThen: "a", titleNow: "b" },
      },
    });
    const labels = evidenceLines(f).map((l) => l.label);
    expect(labels).toEqual([
      "HTTP status",
      "Redirect",
      "DNS",
      "RDAP registration date",
      "SSRF guard",
      "Name servers",
      "Page",
      "Probe status",
      "Probe similarity",
      "Text changed",
      "Fingerprint drift",
      "GitHub owner",
      "Archive history",
    ]);
    const drift = evidenceLines(f).find((l) => l.label === "Text changed");
    expect(drift?.value).toBe("85% of the text changed (above the 60% mark for changed text and the 80% mark for a different site)");
  });

  it("lists nothing for empty evidence and never links a vampire URL", () => {
    expect(evidenceLines(finding({ evidence: {} }))).toEqual([]);
    const v = finding({ verdict: "vampire", reasonCode: "hostile-redirect", evidence: { redirectChain: [{ url: "https://evil.example/", status: 302 }] } });
    expect(evidenceLines(v)[0].href).toBeNull();
    const w = finding({ verdict: "wanderer", reasonCode: "permanent-redirect", evidence: { redirectChain: [{ url: "https://new.example/", status: 301 }] } });
    expect(evidenceLines(w)[0].href).toBe("https://new.example/");
  });
});

describe("forLanding", () => {
  const hijacked = finding({
    verdict: "vampire",
    reasonCode: "page-hijacked",
    confidence: 0.9,
    evidence: {
      httpStatus: 200,
      redirectChain: [{ url: "http://blog.example.com/post", status: 301 }],
      hijack: { category: "gambling", terms: ["sportsbook"] },
      seance: seanceEvidence({ drift: 1, liveText: "Best odds for every game this week" }),
    },
  });
  const full = buildComparison(input({ finding: hijacked, previousVerdict: "zombie", recallStatus: "done", recall: recallBoth(KEY, seanceEvidence({ drift: 1, liveText: "Best odds for every game this week" })) }), view());

  it("keeps the scan page's comparison whole", () => {
    expect(full.header.changedFrom).toBe("zombie");
    expect(full.now.statement.evidence.some((l) => l.label === "Redirect")).toBe(true);
    expect(full.evidence.some((l) => l.label === "Redirect")).toBe(true);
    expect(full.now.statement.evidence.find((l) => l.label === "Text changed")?.value).toContain("marks");
  });

  it("leaves out Changed from, the redirect rows and the words about marks and drift", () => {
    const c = forLanding(full);
    expect(c.header.changedFrom).toBeUndefined();
    for (const lines of [c.now.statement.evidence, c.evidence]) {
      expect(lines.some((l) => l.label === "Redirect")).toBe(false);
      expect(lines.find((l) => l.label === "Text changed")?.value).toBe("100% of the text changed");
      expect(JSON.stringify(lines)).not.toMatch(/mark|drift/i);
    }
    expect(c.now.statement.headline).toBe(full.now.statement.headline);
    expect(c.now.statement.quote).toBe("Best odds for every game this week");
    expect(c.then).toEqual(full.then);
    expect(c.timeline).toEqual(full.timeline);
    expect(c.fixes).toEqual(full.fixes);
  });
});
