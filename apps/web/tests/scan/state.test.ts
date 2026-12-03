import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Finding, Verdict } from "@link-necromancer/core/pure";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import type { PlanResponse } from "../../lib/api-types";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { ledgerRows } from "../../lib/scan/selectors";
import { finding, occurrence, plan, recallBoth, seanceEvidence } from "../helpers/scan-data";

const live = { source: "live" } as const;
const saved = { source: "saved", savedAt: "2026-01-10T00:00:00.000Z" } as const;

const REASON_BY_VERDICT = new Map<Verdict, ReasonCode>();
for (const [code, verdict] of Object.entries(REASON_CODE_VERDICT) as [ReasonCode, Verdict][])
  if (!REASON_BY_VERDICT.has(verdict)) REASON_BY_VERDICT.set(verdict, code);

const VERDICTS: Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "unknown", "alive"];

function urlFor(i: number): string {
  return `https://site${i % 3}.example/page/${i}`;
}

function planFor(n: number): PlanResponse {
  const occs = Array.from({ length: n }, (_, i) =>
    occurrence({
      url: urlFor(i),
      canonicalUrl: urlFor(i),
      line: i + 1,
      linkedAt: new Date(Date.UTC(2015 + (i % 7), i % 12, 1)),
    }),
  );
  return plan({}, occs);
}

function findingFor(i: number, verdict: Verdict, confidence = 0.9): Finding {
  return finding({
    canonicalUrl: urlFor(i),
    verdict,
    reasonCode: REASON_BY_VERDICT.get(verdict) ?? "ok",
    confidence,
    evidence: { httpStatus: verdict === "alive" ? 200 : 404 },
  });
}

function run(events: ScanEvent[], from: ScanState = initialScanState()): ScanState {
  return events.reduce(scanReducer, from);
}

function ready(n: number): ScanState {
  return run([{ type: "plan-started" }, { type: "plan-ready", plan: planFor(n) }]);
}

const keyFor = (i: number) => `${urlFor(i)}#`;

function withoutSelection(s: ScanState) {
  const { selected: _s, autoSelected: _a, selectedBy: _b, ...rest } = s;
  return rest;
}

const liveEvents = (n: number) =>
  fc
    .array(
      fc.record({
        verdict: fc.constantFrom(...VERDICTS),
        confidence: fc.double({ min: 0, max: 1, noNaN: true }),
        withFixes: fc.boolean(),
        timeout: fc.boolean(),
      }),
      { minLength: n, maxLength: n },
    )
    .map((specs) =>
      specs.flatMap((spec, i): ScanEvent[] => {
        const events: ScanEvent[] = [
          { type: "finding", key: keyFor(i), finding: findingFor(i, spec.verdict, spec.confidence), checkedAt: `2026-01-10T08:00:0${i % 10}.000Z`, provenance: live },
        ];
        if (spec.withFixes)
          events.push({ type: "fixes", key: keyFor(i), fixes: [{ url: `https://fix.example/${i}`, confidence: 0.9, source: "snapshot-pin", autoApply: true }] });
        if (spec.timeout) events.push({ type: "fix-timeout", key: keyFor(i) });
        return events;
      }),
    );

describe("scanReducer", () => {
  it("lists every target as pending when the plan arrives", () => {
    const s = ready(4);
    expect(s.phase).toBe("checking");
    expect([...s.pending].sort()).toEqual([0, 1, 2, 3].map(keyFor).sort());
    expect(s.entries.size).toBe(0);
  });

  it("property 2: event order and repeats do not change the state", () => {
    fc.assert(
      fc.property(
        liveEvents(5).chain((events) =>
          fc.tuple(fc.constant(events), fc.shuffledSubarray(events, { minLength: events.length, maxLength: events.length })),
        ),
        ([events, shuffled]) => {
          const base = ready(5);
          const a = run(events, base);
          const b = run(shuffled, base);
          const twice = run(events.flatMap((e) => [e, e]), base);
          expect(withoutSelection(b)).toEqual(withoutSelection(a));
          expect(withoutSelection(twice)).toEqual(withoutSelection(a));
        },
      ),
    );
  });

  it("property 3: a live finding always beats a saved one", () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), (isLive) => {
        const events: ScanEvent[] = isLive.map((l, n) => ({
          type: "finding",
          key: keyFor(0),
          finding: findingFor(0, l ? "ghost" : "zombie"),
          checkedAt: `2026-01-1${n % 10}T00:00:00.000Z`,
          provenance: l ? live : saved,
        }));
        const s = run(events, ready(1));
        const entry = s.entries.get(keyFor(0));
        expect(entry?.provenance.source).toBe(isLive.includes(true) ? "live" : "saved");
        if (isLive.includes(true)) expect(entry?.finding.verdict).toBe("ghost");
      }),
    );
  });

  it("property 7: until the user selects a row, the selection follows the top row that is not alive", () => {
    fc.assert(
      fc.property(liveEvents(6), (events) => {
        let s = ready(6);
        for (const e of events) {
          s = scanReducer(s, e);
          const top = ledgerRows(s)[0];
          if (top && top.status === "decided" && top.verdict !== "alive") expect(s.selected).toBe(top.key);
          else expect(s.selected).toBeUndefined();
        }
      }),
    );
  });

  it("follows the most severe finding as findings arrive", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(3));
    expect(s.selected).toBeUndefined();
    s = scanReducer(s, { type: "finding", key: keyFor(1), finding: findingFor(1, "wanderer"), checkedAt: "2026-01-10T00:00:01.000Z", provenance: live });
    expect(s.selected).toBe(keyFor(1));
    s = scanReducer(s, { type: "finding", key: keyFor(2), finding: findingFor(2, "ghost"), checkedAt: "2026-01-10T00:00:02.000Z", provenance: live });
    expect(s.selected).toBe(keyFor(2));
    expect(s.selectedBy).toBe("auto");
  });

  it("lets a Selected event win and stop the following", () => {
    let s = scanReducer(ready(2), { type: "selected", key: keyFor(1) });
    s = scanReducer(s, { type: "finding", key: keyFor(0), finding: findingFor(0, "vampire"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live });
    expect(s.selected).toBe(keyFor(1));
    expect(s.autoSelected).toBe(true);
  });

  it("counts recalls started from the automatic budget", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(2));
    s = scanReducer(s, { type: "recall-started", key: keyFor(0), auto: true });
    expect(s.autoRecalls).toBe(1);
    expect(scanReducer(s, { type: "recall-started", key: keyFor(0), auto: true }).autoRecalls).toBe(1);
    s = scanReducer(s, { type: "recall-failed", key: keyFor(0) });
    s = scanReducer(s, { type: "recall-started", key: keyFor(0) });
    expect(s.autoRecalls).toBe(1);
  });

  it("selects the oldest linked row when every finding is alive", () => {
    const events: ScanEvent[] = [0, 1, 2].map((i) => ({ type: "finding", key: keyFor(i), finding: findingFor(i, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }));
    const s = run([...events, { type: "phase", phase: "done" }], ready(3));
    // linkedAt years: 2015, 2016, 2017
    expect(s.selected).toBe(keyFor(0));
    expect(s.phase).toBe("done");
  });

  it("attaches the plan's occurrences to findings (the server sends none)", () => {
    const s = run([{ type: "finding", key: keyFor(1), finding: findingFor(1, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(2));
    const occ = s.entries.get(keyFor(1))?.finding.occurrences ?? [];
    expect(occ.map((o) => o.line)).toEqual([2]);
    expect(occ[0].linkedAt).toBeInstanceOf(Date);
  });

  it("tracks fixes: pending, done, timed out", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(1));
    expect(s.entries.get(keyFor(0))?.fixes).toBe("pending");
    const t = scanReducer(s, { type: "fix-timeout", key: keyFor(0) });
    expect(t.entries.get(keyFor(0))?.fixes).toBe("timeout");
    const fix = { url: "https://fix.example/", confidence: 0.9, source: "snapshot-pin" as const, autoApply: true };
    s = scanReducer(s, { type: "fixes", key: keyFor(0), fixes: [fix] });
    expect(s.entries.get(keyFor(0))?.fixes).toBe("done");
    expect(s.entries.get(keyFor(0))?.finding.fixes).toEqual([fix]);
    const alive = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(1));
    expect(alive.entries.get(keyFor(0))?.fixes).toBe("done");
  });

  it("moves unchecked targets out of pending, and back to decided when a retry decides them", () => {
    let s = scanReducer(ready(2), { type: "unchecked", key: keyFor(0), reason: "time-limit" });
    expect(s.unchecked.get(keyFor(0))).toBe("time-limit");
    expect(s.pending.has(keyFor(0))).toBe(false);
    s = scanReducer(s, { type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live });
    expect(s.unchecked.has(keyFor(0))).toBe(false);
    expect(s.entries.has(keyFor(0))).toBe(true);
  });

  it("RecallDone applies the séance with core applySeance and records the earlier verdict", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(1));
    s = run([{ type: "recall-queued", keys: [keyFor(0)] }, { type: "recall-started", key: keyFor(0) }], s);
    expect(s.entries.get(keyFor(0))?.recall.status).toBe("running");
    s = scanReducer(s, { type: "recall-done", key: keyFor(0), response: recallBoth(keyFor(0), seanceEvidence({ drift: 0.9 })), provenance: live });
    const e = s.entries.get(keyFor(0));
    expect(e?.finding.verdict).toBe("zombie");
    expect(e?.finding.reasonCode).toBe("content-drift");
    expect(e?.previousVerdict).toBe("alive");
    expect(e?.recall.status).toBe("done");
    const again = scanReducer(s, { type: "recall-done", key: keyFor(0), response: recallBoth(keyFor(0), seanceEvidence({ drift: 0.9 })), provenance: live });
    expect(again.entries.get(keyFor(0))?.previousVerdict).toBe("alive");
  });

  it("follows the top row again when a recall changes a verdict", () => {
    let s = run(
      [
        { type: "finding", key: keyFor(0), finding: findingFor(0, "wanderer"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
        { type: "finding", key: keyFor(1), finding: findingFor(1, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
      ],
      ready(2),
    );
    expect(s.selected).toBe(keyFor(0));
    s = scanReducer(s, { type: "recall-done", key: keyFor(1), response: recallBoth(keyFor(1), seanceEvidence({ drift: 0.9 })), provenance: live });
    expect(s.entries.get(keyFor(1))?.finding.verdict).toBe("zombie");
    expect(s.selected).toBe(keyFor(1));
  });

  function risingScan(): ScanState {
    const hijackable = finding({
      canonicalUrl: urlFor(1),
      verdict: "zombie",
      reasonCode: "soft-404",
      confidence: 0.75,
      evidence: { httpStatus: 200 },
      reRegistrationSignal: true,
      candidates: [{ verdict: "zombie", reasonCode: "soft-404", confidence: 0.75 }],
    });
    return run(
      [
        { type: "finding", key: keyFor(0), finding: findingFor(0, "vampire", 0.95), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
        { type: "finding", key: keyFor(1), finding: hijackable, checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
      ],
      ready(2),
    );
  }
  const rise = (s: ScanState) =>
    scanReducer(s, { type: "recall-done", key: keyFor(1), response: recallBoth(keyFor(1), seanceEvidence({ drift: 0.9 })), provenance: live });

  it("shows a row whose verdict rose to vampire after a comparison, and keeps it while findings arrive", () => {
    let s = risingScan();
    expect(s.selected).toBe(keyFor(0));
    s = rise(s);
    expect(s.entries.get(keyFor(1))?.finding.verdict).toBe("vampire");
    expect(s.entries.get(keyFor(1))?.previousVerdict).toBe("zombie");
    expect(s.selected).toBe(keyFor(1));
    expect(s.selectedBy).toBe("auto");
    s = scanReducer(s, { type: "finding", key: keyFor(0), finding: findingFor(0, "vampire", 0.99), checkedAt: "2026-01-10T00:00:05.000Z", provenance: live });
    expect(s.selected).toBe(keyFor(1));
  });

  it("never takes away a row the user chose when a verdict rises to vampire", () => {
    let s = scanReducer(risingScan(), { type: "selected", key: keyFor(0) });
    s = rise(s);
    expect(s.entries.get(keyFor(1))?.finding.verdict).toBe("vampire");
    expect(s.selected).toBe(keyFor(0));
    expect(s.selectedBy).toBe("user");
  });

  it("counts the automatic recalls that went to ghosts", () => {
    let s = run(
      [
        { type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
        { type: "finding", key: keyFor(1), finding: findingFor(1, "zombie"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
        { type: "finding", key: keyFor(2), finding: findingFor(2, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
      ],
      ready(3),
    );
    expect(s.autoGhostRecalls).toBe(0);
    s = run(
      [
        { type: "recall-started", key: keyFor(0), auto: true },
        { type: "recall-started", key: keyFor(0), auto: true },
        { type: "recall-started", key: keyFor(1), auto: true },
        { type: "recall-started", key: keyFor(2) },
      ],
      s,
    );
    expect(s.autoRecalls).toBe(2);
    expect(s.autoGhostRecalls).toBe(1);
  });

  it("a recall that did not run leaves the finding unchanged", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "alive"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(1));
    const failed = run([{ type: "recall-started", key: keyFor(0) }, { type: "recall-failed", key: keyFor(0) }], s);
    expect(failed.entries.get(keyFor(0))?.recall.status).toBe("failed");
    expect(failed.entries.get(keyFor(0))?.finding.verdict).toBe("alive");
    s = scanReducer(s, { type: "recall-done", key: keyFor(0), response: recallBoth(keyFor(0), undefined), provenance: live });
    expect(s.entries.get(keyFor(0))?.finding.verdict).toBe("alive");
    expect(s.entries.get(keyFor(0))?.previousVerdict).toBeUndefined();
  });

  it("Try again queues a recall that failed or found the archive unavailable, never one that worked", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }], ready(1));
    const unavailable = { key: keyFor(0), want: "then" as const, then: { ran: false as const }, archive: { status: "unavailable" as const }, reason: "archive-unavailable" as const };
    s = scanReducer(s, { type: "recall-done", key: keyFor(0), response: unavailable, provenance: live });
    expect(scanReducer(s, { type: "recall-queued", keys: [keyFor(0)] }).entries.get(keyFor(0))?.recall.status).toBe("queued");
    s = scanReducer(s, { type: "recall-done", key: keyFor(0), response: recallBoth(keyFor(0), seanceEvidence()), provenance: live });
    expect(scanReducer(s, { type: "recall-queued", keys: [keyFor(0)] }).entries.get(keyFor(0))?.recall.status).toBe("done");
  });

  it("cancelling keeps decided findings and puts running recalls back in the queue", () => {
    let s = run([{ type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live }, { type: "recall-started", key: keyFor(0) }], ready(2));
    s = scanReducer(s, { type: "cancelled" });
    expect(s.phase).toBe("cancelled");
    expect(s.entries.size).toBe(1);
    expect(s.entries.get(keyFor(0))?.recall.status).toBe("queued");
  });

  it("records errors and rate limits", () => {
    expect(scanReducer(ready(1), { type: "failed", error: { code: "github-unavailable", message: "GitHub is down" } })).toMatchObject({ phase: "error", error: { code: "github-unavailable" } });
    expect(scanReducer(ready(1), { type: "rate-limited", error: { code: "rate-limited", message: "Slow down", retryAfterS: 30 } })).toMatchObject({ phase: "rate-limited", error: { retryAfterS: 30 } });
  });

  it("loads saved data as saved, with the banner, and live data replaces it", () => {
    const p = planFor(2);
    const { scanToken: _t, expiresAt: _e, ...savedPlan } = p;
    let s = scanReducer(initialScanState(), {
      type: "saved-loaded",
      saved: {
        savedAt: saved.savedAt,
        plan: savedPlan,
        findings: [{ finding: findingFor(0, "zombie"), checkedAt: "2026-01-09T00:00:00.000Z" }],
        recalls: {
          [keyFor(0)]: {
            key: keyFor(0),
            want: "then",
            then: { ran: true, snapshotTimestamp: "20190304120000", snapshotUrl: `https://web.archive.org/web/20190304120000id_/${urlFor(0)}`, archiveText: "Then text." },
            archive: { status: "ok" },
          },
        },
      },
    });
    expect(s.savedBanner).toEqual({ savedAt: saved.savedAt, commitSha: p.repo.commitSha });
    expect(s.entries.get(keyFor(0))?.provenance).toEqual(saved);
    expect(s.entries.get(keyFor(0))?.recall.status).toBe("done");
    expect(s.selected).toBe(keyFor(0));
    s = scanReducer(s, { type: "finding", key: keyFor(0), finding: findingFor(0, "ghost"), checkedAt: "2026-01-10T00:00:00.000Z", provenance: live });
    expect(s.entries.get(keyFor(0))?.provenance).toEqual(live);
    expect(s.entries.get(keyFor(0))?.recall.status).toBe("none");
  });
});
