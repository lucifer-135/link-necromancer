import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Verdict } from "@link-necromancer/core/pure";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import {
  LEDGER_ORDER,
  comparisonFor,
  counters,
  filesWithFindings,
  filtersFromQuery,
  filtersToQuery,
  ledgerRows,
  partialCauses,
  isPartial,
  progress,
  toggleCounter,
  type LedgerRow,
} from "../../lib/scan/selectors";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { finding, occurrence, plan } from "../helpers/scan-data";

const live = { source: "live" } as const;
const DEAD: Verdict[] = ["vampire", "ghost", "zombie"];
const REASON_BY_VERDICT = new Map<Verdict, ReasonCode>();
for (const [code, verdict] of Object.entries(REASON_CODE_VERDICT) as [ReasonCode, Verdict][])
  if (!REASON_BY_VERDICT.has(verdict)) REASON_BY_VERDICT.set(verdict, code);

const urlFor = (i: number) => `https://h${i % 4}.example/p/${i}`;
const keyFor = (i: number) => `${urlFor(i)}#`;

type Spec = { state: "decided" | "unchecked" | "pending"; verdict: Verdict; confidence: number; runsCode: boolean; file: number };

function build(specs: Spec[]): ScanState {
  const occs = specs.map((s, i) =>
    occurrence({
      url: urlFor(i),
      canonicalUrl: urlFor(i),
      file: `docs/f${s.file}.md`,
      line: i + 1,
      ...(s.runsCode ? { kind: "code-command" as const, execution: "pipe-to-shell" as const } : {}),
    }),
  );
  const events: ScanEvent[] = [{ type: "plan-started" }, { type: "plan-ready", plan: plan({}, occs) }];
  specs.forEach((s, i) => {
    if (s.state === "decided")
      events.push({
        type: "finding",
        key: keyFor(i),
        finding: finding({ canonicalUrl: urlFor(i), verdict: s.verdict, reasonCode: REASON_BY_VERDICT.get(s.verdict) ?? "ok", confidence: s.confidence }),
        checkedAt: "2026-01-10T00:00:00.000Z",
        provenance: live,
      });
    if (s.state === "unchecked") events.push({ type: "unchecked", key: keyFor(i), reason: "time-limit" });
  });
  return events.reduce(scanReducer, initialScanState());
}

const specArb = fc.record({
  state: fc.constantFrom("decided" as const, "unchecked" as const, "pending" as const),
  verdict: fc.constantFrom<Verdict>(...LEDGER_ORDER),
  confidence: fc.double({ min: 0, max: 1, noNaN: true }),
  runsCode: fc.boolean(),
  file: fc.integer({ min: 0, max: 3 }),
});

const rank = (r: LedgerRow) => (r.status === "pending" ? LEDGER_ORDER.length : LEDGER_ORDER.indexOf(r.verdict));

describe("ledgerRows", () => {
  it("property 5: order, one row per target, counters match", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 25 }), (specs) => {
        const s = build(specs);
        const rows = ledgerRows(s);
        expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
        expect(rows.length).toBe(specs.length);
        for (let k = 1; k < rows.length; k++) {
          const [a, b] = [rows[k - 1], rows[k]];
          const pendingA = a.status === "pending";
          const pendingB = b.status === "pending";
          if (pendingA !== pendingB) {
            expect(pendingA).toBe(false);
            continue;
          }
          if (pendingA) continue;
          expect(rank(a)).toBeLessThanOrEqual(rank(b));
          if (rank(a) !== rank(b)) continue;
          if (a.runsCode !== undefined && b.runsCode === undefined) continue;
          expect(a.runsCode === undefined && b.runsCode !== undefined).toBe(false);
          expect(a.confidence ?? -1).toBeGreaterThanOrEqual(b.confidence ?? -1);
        }
        const c = counters(s);
        for (const v of LEDGER_ORDER) expect(c[v]).toBe(rows.filter((r) => r.status === "decided" && r.verdict === v).length);
        expect(c.unchecked).toBe(rows.filter((r) => r.status === "unchecked").length);
        expect(c.pending).toBe(rows.filter((r) => r.status === "pending").length);
        const p = progress(s);
        expect(p.decided + p.unchecked + p.pending).toBe(p.total);
        expect(p.total).toBe(specs.length);
      }),
    );
  });

  it("property 6: unknown and unchecked are never counted, coloured or drawn as dead", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 20 }), (specs) => {
        const s = build(specs);
        const rows = ledgerRows(s);
        for (const r of rows) {
          if (r.status !== "decided") {
            expect(DEAD).not.toContain(r.verdict);
            expect(r.verdict).toBe("unknown");
          }
        }
        const c = counters(s);
        const deadDecided = specs.filter((x) => x.state === "decided" && DEAD.includes(x.verdict)).length;
        expect(c.vampire + c.ghost + c.zombie).toBe(deadDecided);
      }),
    );
  });

  it("starts with what needs action: the verdict order first, links that run code first within a verdict", () => {
    const s = build([
      { state: "decided", verdict: "vampire", confidence: 0.9, runsCode: false, file: 0 },
      { state: "decided", verdict: "alive", confidence: 1, runsCode: true, file: 0 },
      { state: "unchecked", verdict: "alive", confidence: 0, runsCode: false, file: 0 },
      { state: "decided", verdict: "unknown", confidence: 0.5, runsCode: false, file: 0 },
      { state: "pending", verdict: "alive", confidence: 0, runsCode: false, file: 0 },
      { state: "decided", verdict: "ghost", confidence: 0.5, runsCode: true, file: 0 },
      { state: "decided", verdict: "ghost", confidence: 1, runsCode: false, file: 0 },
      { state: "decided", verdict: "alive", confidence: 1, runsCode: false, file: 0 },
    ]);
    expect(ledgerRows(s).map((r) => [r.key, r.status])).toEqual([
      [keyFor(0), "decided"],
      [keyFor(5), "decided"],
      [keyFor(6), "decided"],
      [keyFor(3), "decided"],
      [keyFor(2), "unchecked"],
      [keyFor(1), "decided"],
      [keyFor(7), "decided"],
      [keyFor(4), "pending"],
    ]);
    expect(ledgerRows(s)[1].runsCode).toBe("curl | sh");
    expect(ledgerRows(s)[5].runsCode).toBe("curl | sh");
  });

  it("shows the first file:line, the number of other places and the URL", () => {
    const occs = [
      occurrence({ file: "README.md", line: 14 }),
      occurrence({ file: "docs/api.md", line: 3 }),
      occurrence({ file: "docs/api.md", line: 9 }),
    ];
    const s = [{ type: "plan-ready", plan: plan({}, occs) } as ScanEvent].reduce(scanReducer, initialScanState());
    const [row] = ledgerRows(s);
    expect(row).toMatchObject({ location: { file: "README.md", line: 14 }, more: 2, url: occs[0].url, status: "pending" });
  });

  it("filters by verdict and file", () => {
    const s = build([
      { state: "decided", verdict: "ghost", confidence: 0.9, runsCode: false, file: 0 },
      { state: "decided", verdict: "alive", confidence: 0.9, runsCode: false, file: 1 },
      { state: "unchecked", verdict: "alive", confidence: 0, runsCode: false, file: 1 },
    ]);
    expect(ledgerRows(s, { verdicts: ["ghost"] }).map((r) => r.key)).toEqual([keyFor(0)]);
    expect(ledgerRows(s, { verdicts: ["unchecked", "alive"] }).map((r) => r.key)).toEqual([keyFor(2), keyFor(1)]);
    expect(ledgerRows(s, { verdicts: [], file: "docs/f1.md" }).map((r) => r.key)).toEqual([keyFor(2), keyFor(1)]);
    expect(filesWithFindings(s)).toEqual(["docs/f0.md", "docs/f1.md"]);
  });
});

describe("query string", () => {
  it("round-trips filters and the selected link", () => {
    const q = { verdicts: ["vampire", "unchecked"] as const, file: "docs/a b.md", link: "https://x.example/#top" };
    const text = filtersToQuery({ ...q, verdicts: [...q.verdicts] });
    expect(filtersFromQuery(text)).toEqual({ ...q, verdicts: [...q.verdicts] });
    expect(filtersFromQuery(`?${text}`)).toEqual({ ...q, verdicts: [...q.verdicts] });
  });

  it("drops unknown verdict names and empty values", () => {
    expect(filtersFromQuery("v=vampire,bogus,,ghost&file=&link=")).toEqual({ verdicts: ["vampire", "ghost"] });
    expect(filtersToQuery({ verdicts: [] })).toBe("");
  });

  it("toggles a counter filter", () => {
    expect(toggleCounter({ verdicts: [] }, "ghost")).toEqual({ verdicts: ["ghost"] });
    expect(toggleCounter({ verdicts: ["ghost", "zombie"] }, "ghost")).toEqual({ verdicts: ["zombie"] });
  });
});

describe("partialCauses and comparisonFor", () => {
  it("lists each cause with its count", () => {
    let s = build([
      { state: "unchecked", verdict: "alive", confidence: 0, runsCode: false, file: 0 },
      { state: "decided", verdict: "ghost", confidence: 1, runsCode: false, file: 0 },
    ]);
    s = scanReducer(s, { type: "unchecked", key: keyFor(5), reason: "request-failed" });
    const p = s.plan;
    if (!p) throw new Error("no plan");
    s = { ...s, plan: { ...p, lock: "invalid", limits: { ...p.limits, filesOverCap: 4, filesWithoutBlame: 2, treeTruncated: true } } };
    s = scanReducer(s, { type: "cancelled" });
    expect(partialCauses(s)).toEqual([
      { cause: "files-over-cap", count: 4 },
      { cause: "files-without-blame", count: 2 },
      { cause: "tree-truncated", count: 1 },
      { cause: "lock-invalid", count: 1 },
      { cause: "unchecked-time-limit", count: 1 },
      { cause: "unchecked-request-failed", count: 1 },
      { cause: "cancelled", count: 1 },
    ]);
  });

  it("builds the comparison of an entry, marking recall budget overflow", () => {
    let s = build(
      Array.from({ length: 2 }, () => ({ state: "decided" as const, verdict: "ghost" as Verdict, confidence: 1, runsCode: false, file: 0 })),
    );
    expect(comparisonFor(s, keyFor(0))?.then).toEqual({ kind: "missing", why: "not-yet" });
    s = scanReducer(s, { type: "recall-queued", keys: [keyFor(1)] });
    expect(comparisonFor(s, keyFor(0))?.then).toEqual({ kind: "missing", why: "over-budget" });
    expect(partialCauses(s)).toContainEqual({ cause: "recall-over-budget", count: 1 });
    expect(comparisonFor(s, "missing")).toBeUndefined();
  });

  it("does not call a scan partial when the only open point is links not compared with the archive", () => {
    let s = build(
      Array.from({ length: 2 }, () => ({ state: "decided" as const, verdict: "ghost" as Verdict, confidence: 1, runsCode: false, file: 0 })),
    );
    s = scanReducer(s, { type: "recall-queued", keys: [keyFor(1)] });
    s = scanReducer(s, { type: "phase", phase: "done" });
    expect(partialCauses(s).map((c) => c.cause)).toEqual(["recall-over-budget"]);
    expect(isPartial(s)).toBe(false);
    s = scanReducer(s, { type: "cancelled" });
    expect(isPartial(s)).toBe(true);
  });
});
