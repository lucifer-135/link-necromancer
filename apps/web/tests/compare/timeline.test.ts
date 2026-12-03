import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Finding } from "@link-necromancer/core/pure";
import { buildTimeline, type MomentGroup, type TimelineInput } from "../../lib/compare/timeline";

function finding(over: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: "https://old-docs.example.com/guide",
    fragment: undefined,
    occurrences: [],
    verdict: "vampire",
    reasonCode: "domain-reregistered",
    confidence: 0.9,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...over,
  };
}

const live = { source: "live" } as const;
const saved = { source: "saved", savedAt: "2026-01-10T00:00:00.000Z" } as const;
const kinds = (groups: MomentGroup[]) => groups.flatMap((g) => g.moments.map((m) => m.kind));

const full: TimelineInput = {
  linkedAt: new Date("2019-02-28T10:00:00Z"),
  linkedCommit: "abc1234def5678",
  newestCapture: { timestamp: "20210602120000", status: 200 },
  finding: finding({
    reRegistrationSignal: true,
    evidence: { rdapRegistrationDate: new Date("2023-05-10T00:00:00Z") },
  }),
  checkedAt: "2026-01-10T08:00:00.000Z",
  provenance: live,
};

describe("buildTimeline", () => {
  it("builds the four moments with labels and sources in date order", () => {
    const groups = buildTimeline(full);
    expect(groups.map((g) => g.date)).toEqual([
      "2019-02-28",
      "2021-06-02",
      "2023-05-10",
      "2026-01-10",
    ]);
    expect(groups.flatMap((g) => g.moments)).toEqual([
      { kind: "linked", date: "2019-02-28", label: "Linked", source: "git blame, commit abc1234" },
      {
        kind: "last-archived",
        date: "2021-06-02",
        label: "Last archived",
        source: "Wayback Machine",
      },
      {
        kind: "domain-changed",
        date: "2023-05-10",
        label: "Domain changed hands",
        source: "RDAP registration date",
      },
      { kind: "checked", date: "2026-01-10", label: "Today", source: "Link Necromancer check" },
    ]);
    expect(groups[0].offsetPct).toBe(0);
    expect(groups[3].offsetPct).toBe(100);
  });

  it("says 'Checked <date>' for saved data, never 'Today'", () => {
    const groups = buildTimeline({ ...full, provenance: saved });
    const checked = groups.flatMap((g) => g.moments).find((m) => m.kind === "checked");
    expect(checked?.label).toBe("Checked 10 January 2026");
    expect(JSON.stringify(groups)).not.toContain("Today");
  });

  it("adds the status to a non-200 newest capture", () => {
    const groups = buildTimeline({
      ...full,
      newestCapture: { timestamp: "20210602120000", status: 404 },
    });
    const m = groups.flatMap((g) => g.moments).find((x) => x.kind === "last-archived");
    expect(m?.label).toBe("Last archived (status 404)");
  });

  it("uses the links.lock date only when blame has none", () => {
    const lockOnly = buildTimeline({
      ...full,
      linkedAt: undefined,
      linkedCommit: undefined,
      lockWrittenAt: "2018-07-01T00:00:00Z",
    });
    expect(lockOnly[0].moments[0]).toEqual({
      kind: "linked",
      date: "2018-07-01",
      label: "Linked",
      source: "links.lock",
    });
    const both = buildTimeline({ ...full, lockWrittenAt: "2018-07-01T00:00:00Z" });
    expect(both[0].moments[0].source).toBe("git blame, commit abc1234");
  });

  it("says 'git blame' when the commit is unknown", () => {
    const groups = buildTimeline({ ...full, linkedCommit: undefined });
    expect(groups[0].moments[0].source).toBe("git blame");
  });

  it("shows domain-changed only with the re-registration signal and a date", () => {
    const noSignal = buildTimeline({
      ...full,
      finding: finding({ evidence: full.finding.evidence }),
    });
    expect(kinds(noSignal)).not.toContain("domain-changed");
    const noDate = buildTimeline({ ...full, finding: finding({ reRegistrationSignal: true }) });
    expect(kinds(noDate)).not.toContain("domain-changed");
  });

  it("omits moments with invalid source values instead of guessing", () => {
    const groups = buildTimeline({
      ...full,
      linkedAt: new Date("nope"),
      newestCapture: { timestamp: "2021", status: 200 },
      checkedAt: "garbage",
    });
    expect(kinds(groups)).toEqual(["domain-changed"]);
  });

  it("merges moments on the same day", () => {
    const groups = buildTimeline({
      ...full,
      newestCapture: { timestamp: "20190228235959", status: 200 },
    });
    expect(groups[0].date).toBe("2019-02-28");
    expect(groups[0].moments.map((m) => m.kind)).toEqual(["linked", "last-archived"]);
    expect(groups).toHaveLength(3);
  });

  it("gives a single group offset 0 and no groups for no inputs", () => {
    const one = buildTimeline({
      finding: finding(),
      provenance: live,
      checkedAt: "2026-01-10T00:00:00Z",
    });
    expect(one).toHaveLength(1);
    expect(one[0].offsetPct).toBe(0);
    expect(buildTimeline({ finding: finding(), provenance: live })).toEqual([]);
  });

  it("spreads neighbours at least 12% apart", () => {
    const groups = buildTimeline({
      ...full,
      linkedAt: new Date("2000-01-01T00:00:00Z"),
      newestCapture: { timestamp: "20251230000000", status: 200 },
      finding: finding({
        reRegistrationSignal: true,
        evidence: { rdapRegistrationDate: new Date("2026-01-05T00:00:00Z") },
      }),
      checkedAt: "2026-01-10T00:00:00Z",
    });
    expect(groups).toHaveLength(4);
    const offs = groups.map((g) => g.offsetPct);
    expect(offs[0]).toBe(0);
    expect(offs[3]).toBe(100);
    for (let i = 1; i < offs.length; i++)
      expect(offs[i] - offs[i - 1]).toBeGreaterThanOrEqual(12 - 1e-9);
  });

  it("property 10: date line honesty", () => {
    const day = fc.date({
      noInvalidDate: true,
      min: new Date("1995-01-01T00:00:00Z"),
      max: new Date("2030-12-31T23:59:59Z"),
    });
    const ts = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const arb = fc.record({
      linkedAt: fc.option(day, { nil: undefined }),
      commit: fc.option(fc.stringMatching(/^[0-9a-f]{40}$/), { nil: undefined }),
      lock: fc.option(day, { nil: undefined }),
      newest: fc.option(fc.tuple(day, fc.constantFrom(200, 301, 404)), { nil: undefined }),
      rdap: fc.option(day, { nil: undefined }),
      signal: fc.boolean(),
      checked: fc.option(day, { nil: undefined }),
      saved: fc.boolean(),
    });
    fc.assert(
      fc.property(arb, (a) => {
        const input: TimelineInput = {
          linkedAt: a.linkedAt,
          linkedCommit: a.commit,
          lockWrittenAt: a.lock?.toISOString(),
          newestCapture: a.newest ? { timestamp: ts(a.newest[0]), status: a.newest[1] } : undefined,
          finding: finding({
            reRegistrationSignal: a.signal,
            evidence: a.rdap ? { rdapRegistrationDate: a.rdap } : {},
          }),
          checkedAt: a.checked?.toISOString(),
          provenance: a.saved ? saved : live,
        };
        const groups = buildTimeline(input);
        const moments = groups.flatMap((g) => g.moments);

        const expected = new Map<string, string>();
        const linked = a.linkedAt ?? a.lock;
        if (linked) expected.set("linked", linked.toISOString().slice(0, 10));
        if (a.newest) expected.set("last-archived", a.newest[0].toISOString().slice(0, 10));
        if (a.signal && a.rdap) expected.set("domain-changed", a.rdap.toISOString().slice(0, 10));
        if (a.checked) expected.set("checked", a.checked.toISOString().slice(0, 10));

        expect(new Map(moments.map((m) => [m.kind, m.date]))).toEqual(expected);
        expect(moments).toHaveLength(expected.size);

        const dates = groups.map((g) => g.date);
        expect([...dates].sort()).toEqual(dates);
        expect(new Set(dates).size).toBe(dates.length);
        for (const g of groups) for (const m of g.moments) expect(m.date).toBe(g.date);

        // Removing one input removes only its moment.
        if (a.checked) {
          const without = buildTimeline({ ...input, checkedAt: undefined }).flatMap(
            (g) => g.moments,
          );
          expect(without.map((m) => m.kind)).toEqual(
            moments.filter((m) => m.kind !== "checked").map((m) => m.kind),
          );
        }
        if (a.newest) {
          const without = buildTimeline({ ...input, newestCapture: undefined }).flatMap(
            (g) => g.moments,
          );
          expect(without.map((m) => m.kind)).toEqual(
            moments.filter((m) => m.kind !== "last-archived").map((m) => m.kind),
          );
        }

        for (let i = 1; i < groups.length; i++) {
          expect(groups[i].offsetPct - groups[i - 1].offsetPct).toBeGreaterThanOrEqual(12 - 1e-9);
        }
        for (const g of groups) {
          expect(g.offsetPct).toBeGreaterThanOrEqual(0);
          expect(g.offsetPct).toBeLessThanOrEqual(100);
        }
      }),
      { numRuns: 400 },
    );
  });
});
