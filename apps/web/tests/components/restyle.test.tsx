import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { REASON_CODE_VERDICT, type FixSource, type ReasonCode } from "@link-necromancer/core/pure";
import { ComparisonView } from "../../components/Comparison";
import { CounterBar } from "../../components/CounterBar";
import { FIX_SOURCE_LABELS } from "../../components/EvidenceList";
import { ExportMenuView } from "../../components/ExportMenu";
import { LedgerRowView } from "../../components/LedgerRow";
import { ScanScreenView, noticesFor, type ScanScreenViewProps } from "../../components/ScanScreen";
import { StateNotice, type Notice } from "../../components/StateNotice";
import { scanSteps } from "../../components/ScanSteps";
import { buildComparison, type ComparisonInput } from "../../lib/compare/comparison";
import { ledgerRows, type CounterKey, type LedgerRow } from "../../lib/scan/selectors";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { finding, keyOf, occurrence, plan, recallBoth, seanceEvidence } from "../helpers/scan-data";

const live = { source: "live" } as const;
const KEY = keyOf(finding());
const NOW = Date.parse("2026-01-10T08:00:00.000Z");

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const tokens = (cls: string) => cls.split(/\s+/);
function classOf(html: string, pattern: RegExp): string[] {
  const tag = pattern.exec(html)?.[0] ?? "";
  return tokens(/class="([^"]*)"/.exec(tag)?.[1] ?? "");
}

function comparison(over: Partial<ComparisonInput> = {}) {
  const input: ComparisonInput = {
    key: KEY,
    finding: finding({ verdict: "zombie", reasonCode: "content-drift", confidence: 0.82, evidence: { httpStatus: 200, seance: seanceEvidence() } }),
    checkedAt: "2026-01-09T08:00:00.000Z",
    provenance: live,
    recallStatus: "none",
    overBudget: false,
    ...over,
  };
  return renderToStaticMarkup(<ComparisonView comparison={buildComparison(input, plan())} />);
}

describe("comparison: then on white paper, now in the dark", () => {
  const html = comparison();
  const thenTag = /<div[^>]*aria-label="Then"[^>]*>/;
  const nowTag = /<div[^>]*aria-label="Now"[^>]*>/;

  it("sets the then side on paper, in near-black text, with the landing's padding", () => {
    const c = classOf(html, thenTag);
    for (const t of ["bg-paper", "text-paper-ink", "on-paper", "px-5", "py-5", "md:px-10", "md:py-9"]) expect(c, t).toContain(t);
  });

  it("sets the now side on the dark ground with the same padding", () => {
    const c = classOf(html, nowTag);
    for (const t of ["bg-ground", "text-ink", "px-5", "py-5", "md:px-10", "md:py-9"]) expect(c, t).toContain(t);
    expect(c).not.toContain("on-paper");
  });

  it("uses the serif for the archived words and the sans for everything on the now side", () => {
    const then = html.slice(html.indexOf('aria-label="Then"'), html.indexOf('aria-label="Now"'));
    const now = html.slice(html.indexOf('aria-label="Now"'), html.indexOf('<ol aria-label="Dates'));
    expect(then).toContain("font-serif");
    expect(now).not.toContain("font-serif");
  });

  it("keeps the dark text colours off the paper", () => {
    const then = html.slice(html.indexOf('aria-label="Then"'), html.indexOf('aria-label="Now"'));
    expect(then).not.toMatch(/\b(?:text|border|bg)-(?:ink|muted|then|gone|cold|rule|raised|panel|ground)\b/);
  });

  it("shows missing and recorded then sides on paper too, links in the browser blue", () => {
    const none = comparison({ finding: finding(), recallStatus: "done", recall: recallBoth(KEY, undefined) });
    const then = none.slice(none.indexOf('aria-label="Then"'), none.indexOf('aria-label="Now"'));
    expect(then).not.toMatch(/\b(?:text|border|bg)-(?:ink|muted|then|gone|cold|rule|raised|panel|ground)\b/);
    expect(html).toMatch(/<a [^>]*class="[^"]*text-link\b[^"]*"[^>]*>Archived copy/);
  });

  it("gives both sides the same height on a wide screen: one grid row they both fill, each scrolling inside", () => {
    const grid = classOf(html, /<div class="[^"]*md:grid-cols-2[^"]*"/);
    for (const t of ["grid", "md:grid-cols-2", "md:grid-rows-[minmax(0,1fr)]", "md:max-h-[70vh]"]) expect(grid, t).toContain(t);
    for (const tag of [thenTag, nowTag]) {
      const c = classOf(html, tag);
      expect(c).toContain("md:min-h-0");
      expect(c).toContain("md:overflow-y-auto");
      expect(c.some((t) => t.includes("max-h"))).toBe(false);
    }
  });

  it("puts no coloured or styled single word inside a heading", () => {
    for (const h of html.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/g)) expect(h[1], h[0]).not.toMatch(/<(span|em|i|mark|strong|b|a)\b/);
  });

  it("shows no raw reason or fix code in the visible text", () => {
    const codes = (Object.keys(REASON_CODE_VERDICT) as ReasonCode[]).filter((c) => c.includes("-"));
    const sources = Object.keys(FIX_SOURCE_LABELS) as FixSource[];
    for (const reasonCode of Object.keys(REASON_CODE_VERDICT) as ReasonCode[]) {
      const f = finding({
        verdict: REASON_CODE_VERDICT[reasonCode],
        reasonCode,
        fixes: sources.map((source, i) => ({ url: `https://web.archive.org/web/2019/${i}`, confidence: 0.9, source, autoApply: false })),
      });
      const text = words(comparison({ finding: f }));
      const events: ScanEvent[] = [
        { type: "plan-ready", plan: plan() },
        { type: "finding", key: KEY, finding: f, checkedAt: "x", provenance: live },
      ];
      const [row] = ledgerRows(events.reduce(scanReducer, initialScanState()));
      const rowText = words(renderToStaticMarkup(<ul><LedgerRowView row={row} selected={false} tabIndex={0} /></ul>));
      for (const code of [...codes, ...sources.filter((s) => s.includes("-"))]) {
        expect(text, `${reasonCode} comparison shows ${code}`).not.toContain(code);
        expect(rowText, `${reasonCode} row shows ${code}`).not.toContain(code);
      }
    }
  });
});

describe("ledger row", () => {
  function row(occs = [occurrence({ file: "docs/api.md", line: 3 })]): LedgerRow {
    const events: ScanEvent[] = [
      { type: "plan-ready", plan: plan({}, occs) },
      { type: "finding", key: KEY, finding: finding(), checkedAt: "x", provenance: live },
    ];
    return ledgerRows(events.reduce(scanReducer, initialScanState()))[0];
  }
  const render = (r: LedgerRow, selected: boolean) => renderToStaticMarkup(<ul><LedgerRowView row={r} selected={selected} tabIndex={0} /></ul>);

  it("fills the selected row with the raised surface and no other row", () => {
    const r = row();
    expect(classOf(render(r, true), /<button[^>]*>/)).toContain("bg-raised");
    expect(classOf(render(r, false), /<button[^>]*>/)).not.toContain("bg-raised");
  });

  it("puts air between rows", () => {
    const c = classOf(render(row(), false), /<button[^>]*>/);
    expect(c).toContain("py-5");
    expect(classOf(render(row(), false), /<li[^>]*>/)).not.toContain("border-b");
  });

  it("colours the verdict icon and word together", () => {
    const html = render(row(), false);
    expect(html).toMatch(/<span class="[^"]*\btext-ghost\b[^"]*"><svg[^>]*>.*?<\/svg>Ghost<\/span>/);
  });

  it("sets the address in the body size and the file and line in the muted colour", () => {
    const html = render(row(), false);
    const address = /<span class="([^"]*)">https:\/\/old-docs\.example\.com\/guide<\/span>/.exec(html);
    expect(tokens(address?.[1] ?? "")).toContain("text-base");
    expect(tokens(address?.[1] ?? "")).toContain("text-ink");
    const where = /<span class="([^"]*)">docs\/api\.md:3/.exec(html);
    expect(tokens(where?.[1] ?? "")).toContain("text-muted");
  });

  it("has no box inside the row, not even for Runs code, and no arrow", () => {
    const r = row([occurrence({ kind: "code-command", execution: "pipe-to-shell" })]);
    const html = render({ ...r, entry: r.entry && { ...r.entry, finding: { ...r.entry.finding, fixes: [{ url: "https://web.archive.org/web/2019/x", confidence: 0.9, source: "snapshot-pin", autoApply: false }] } } }, true);
    const inner = html.slice(html.indexOf(">", html.indexOf("<button")) + 1);
    expect(inner).not.toMatch(/\b(?:border|rounded)[\w-]*\b/);
    expect(inner).not.toMatch(/\bbg-[\w-]+/);
    expect(html).toContain("Runs code");
    expect(html).not.toMatch(/[→←↗▾]/);
  });
});

describe("counters", () => {
  const counts: Record<CounterKey, number> = { vampire: 2, ghost: 12, zombie: 4, wanderer: 3, unknown: 1, alive: 300, unchecked: 5, pending: 673 };
  const html = renderToStaticMarkup(<CounterBar counts={counts} active={["ghost"]} running />);
  const numberClass = (n: number) => tokens(new RegExp(`<span class="([^"]*)">${n}</span>`).exec(html)?.[1] ?? "");
  const buttons = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)];

  it("sets every verdict number in Jacquard 24 at 48 px, in the verdict colour", () => {
    for (const [n, tone] of [[2, "text-vampire"], [12, "text-ghost"], [4, "text-zombie"], [3, "text-wanderer"], [1, "text-unknown"], [300, "text-alive"]] as const) {
      expect(numberClass(n), String(n)).toEqual(expect.arrayContaining(["font-display", "text-px48", tone]));
    }
  });

  it("makes six equal counters: a 48 px icon, the number, the name under it", () => {
    const verdicts = buttons.slice(0, 6);
    expect(verdicts.map((b) => /<span class="[^"]*">([A-Z][a-z]+)<\/span>/.exec(b[1])?.[1])).toEqual(["Vampire", "Ghost", "Zombie", "Wanderer", "Unknown", "Alive"]);
    for (const [open, inner] of verdicts.map((b) => [b[0], b[1]] as const)) {
      expect(tokens(/class="([^"]*)"/.exec(open)?.[1] ?? "")).toEqual(expect.arrayContaining(["flex-1", "basis-0"]));
      expect(inner).toMatch(/<svg[^>]*width="48"[^>]*height="48"/);
      const icon = inner.indexOf("<svg");
      const number = inner.indexOf("text-px48");
      const name = inner.search(/>[A-Z][a-z]+<\/span>/);
      expect(icon).toBeLessThan(number);
      expect(number).toBeLessThan(name);
    }
  });

  it("sets unchecked and pending small", () => {
    for (const n of [5, 673]) {
      expect(numberClass(n), String(n)).toContain("tabular-nums");
      expect(numberClass(n), String(n)).not.toContain("text-px48");
    }
    expect(html).toMatch(/class="[^"]*\btext-sm\b[^"]*">Pending /);
  });

  it("stays a row of toggle buttons that Tab and Space reach", () => {
    const opens = buttons.map((m) => m[0]);
    expect(opens).toHaveLength(7);
    for (const b of opens) {
      expect(b).toContain('type="button"');
      expect(b).toMatch(/aria-pressed="(true|false)"/);
      expect(b).not.toContain('tabindex="-1"');
      expect(b).toContain("min-h-11");
    }
  });
});

describe("one strongest button per screen", () => {
  const filled = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]).filter((b) => /class="[^"]*\bbg-lamp\b/.test(b));

  it("is Export on the scan page, with no arrow in its text", () => {
    const menu = renderToStaticMarkup(<ExportMenuView open={false} unchecked={0} pending={0} />);
    expect(filled(menu)).toHaveLength(1);
    expect(menu).toMatch(/>Export<\/button>/);
    expect(menu).not.toMatch(/[▾▸→]/);
  });

  it("leaves every other button quiet, whatever notice is showing", () => {
    const notices: Notice[] = [
      { kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "7d41c9e", action: "try-live" },
      { kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "7d41c9e", action: "scan-another" },
      { kind: "cancelled", checked: 1, total: 2, canResume: true },
      { kind: "error", code: "x", message: "y", kept: 0, actions: ["retry", "edit-url", "show-saved"] },
      { kind: "rate-limited", limit: "scans", retryAfterS: 3, actions: ["show-saved"] },
      { kind: "expired" },
      { kind: "offer-saved" },
      { kind: "filtered-empty" },
    ];
    for (const n of notices) expect(filled(renderToStaticMarkup(<StateNotice notice={n} />)), n.kind).toHaveLength(0);
  });

  it("has exactly one filled button on a finished scan screen", () => {
    const events: ScanEvent[] = [
      { type: "plan-ready", plan: plan() },
      { type: "finding", key: KEY, finding: finding(), checkedAt: "x", provenance: live },
      { type: "cancelled" },
    ];
    const s: ScanState = events.reduce(scanReducer, initialScanState());
    const query = { verdicts: [] };
    const props: ScanScreenViewProps = {
      owner: "o",
      repo: "r",
      state: s,
      query,
      openCount: 0,
      notices: noticesFor({ state: s, owner: "o", repo: "r", now: NOW, scansEnabled: true, demo: false, offerSaved: false, offline: false, query }),
      scansEnabled: true,
      progressText: "",
      sheetOpen: false,
      shortcutsOpen: false,
    };
    expect(filled(renderToStaticMarkup(<ScanScreenView {...props} />))).toHaveLength(1);
  });
});

describe("steps while a scan starts", () => {
  const reduce = (events: ScanEvent[]) => events.reduce(scanReducer, initialScanState());
  const two = plan({}, [occurrence(), occurrence({ url: "https://b.example/", canonicalUrl: "https://b.example/", line: 2 })]);

  it("shows the three steps while the one plan request is open: reading and finding together, checking waits", () => {
    expect(scanSteps(reduce([{ type: "plan-started" }]))).toEqual([
      { id: "read", label: "Read the repository", state: "working" },
      { id: "find", label: "Find the links", state: "working" },
      { id: "check", label: "Check the links", state: "waiting" },
    ]);
  });

  it("reports what the plan found, and how many links are checked so far", () => {
    const planned = reduce([{ type: "plan-started" }, { type: "plan-ready", plan: two }]);
    expect(scanSteps(planned)).toEqual([
      { id: "read", label: "Read the repository", state: "done", detail: "1 file" },
      { id: "find", label: "Find the links", state: "done", detail: "2 links" },
      { id: "check", label: "Check the links", state: "working", detail: "0 of 2" },
    ]);
    const one = scanReducer(planned, { type: "finding", key: KEY, finding: finding(), checkedAt: "x", provenance: live });
    expect(scanSteps(one)[2]).toEqual({ id: "check", label: "Check the links", state: "working", detail: "1 of 2" });
  });

  it("marks checking done only when the check pass has ended", () => {
    const done = reduce([{ type: "plan-ready", plan: two }, { type: "phase", phase: "recalling" }]);
    expect(scanSteps(done)[2].state).toBe("done");
  });

  it("is a notice with the elapsed seconds while the scan plans or checks, and gone when it is done or stopped", () => {
    const base = { owner: "o", repo: "r", now: NOW, planStartedAt: NOW - 7_900, scansEnabled: true, demo: false, offerSaved: false, offline: false, query: { verdicts: [] } };
    const planning = reduce([{ type: "plan-started" }]);
    const n = noticesFor({ ...base, state: planning });
    expect(n).toEqual([{ kind: "steps", repo: "o/r", elapsedS: 7, steps: scanSteps(planning) }]);
    const checking = reduce([{ type: "plan-ready", plan: two }]);
    expect(noticesFor({ ...base, state: checking }).map((x) => x.kind)).toContain("steps");
    for (const phase of ["done", "recalling"] as const) {
      expect(noticesFor({ ...base, state: scanReducer(checking, { type: "phase", phase }) }).map((x) => x.kind)).not.toContain("steps");
    }
    expect(noticesFor({ ...base, state: scanReducer(checking, { type: "cancelled" }) }).map((x) => x.kind)).not.toContain("steps");
  });

  it("renders each step with its state in words, the seconds and the minute note, without a Cancel button", () => {
    const planned = reduce([{ type: "plan-started" }, { type: "plan-ready", plan: two }]);
    const html = renderToStaticMarkup(<StateNotice notice={{ kind: "steps", repo: "octocat/docs", elapsedS: 12, steps: scanSteps(planned) }} />);
    const text = words(html);
    for (const t of ["Read the repository", "Done", "1 file", "Find the links", "2 links", "Check the links", "Working", "0 of 2", "12 s", "Large repositories take up to a minute."])
      expect(text, t).toContain(t);
    expect(html).toMatch(/<ol/);
    expect(html).not.toContain("<button");
    expect(html).not.toMatch(/animate-|transition|spin/);
    const waiting = renderToStaticMarkup(<StateNotice notice={{ kind: "steps", repo: "o/r", elapsedS: 0, steps: scanSteps(reduce([{ type: "plan-started" }])) }} />);
    expect(words(waiting)).toContain("Waiting");
  });
});
