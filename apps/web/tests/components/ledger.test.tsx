import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Finding } from "@link-necromancer/core/pure";
import { Ledger } from "../../components/Ledger";
import { LedgerRowView } from "../../components/LedgerRow";
import { ledgerRows, type LedgerRow } from "../../lib/scan/selectors";
import { initialScanState, scanReducer, type ScanEvent } from "../../lib/scan/state";
import { finding, occurrence, plan } from "../helpers/scan-data";

const live = { source: "live" } as const;
const URL_A = "https://old-docs.example.com/guide";

function rowsFor(f: Finding, extra: ScanEvent[] = [], occs = [occurrence()]): LedgerRow[] {
  const events: ScanEvent[] = [
    { type: "plan-ready", plan: plan({}, occs) },
    { type: "finding", key: `${f.canonicalUrl}#`, finding: f, checkedAt: "2026-01-10T00:00:00.000Z", provenance: live },
    ...extra,
  ];
  return ledgerRows(events.reduce(scanReducer, initialScanState()));
}

const row = (r: LedgerRow, selected = false) => renderToStaticMarkup(<ul><LedgerRowView row={r} selected={selected} tabIndex={selected ? 0 : -1} /></ul>);

describe("LedgerRow", () => {
  it("shows verdict, first file:line with +N more, the old link, the fix and the confidence", () => {
    const fix = { url: "https://web.archive.org/web/2019/https://old-docs.example.com/guide", confidence: 0.9, source: "snapshot-pin" as const, autoApply: true };
    const occs = [occurrence({ file: "README.md", line: 14 }), occurrence({ file: "docs/api.md", line: 3 }), occurrence({ file: "docs/api.md", line: 9 })];
    const [r] = rowsFor(finding({ confidence: 0.98 }), [{ type: "fixes", key: `${URL_A}#`, fixes: [fix] }], occs);
    const html = row(r);
    expect(html).toContain("Ghost");
    expect(html).toContain("README.md:14");
    expect(html).toContain("+2 more");
    expect(html).toContain(URL_A);
    expect(html).toContain(fix.url);
    expect(html).toContain("98%");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("text-ghost");
  });

  it.each<[string, ScanEvent[], string]>([
    ["pending", [], "Searching for a fix"],
    ["done", [{ type: "fixes", key: `${URL_A}#`, fixes: [] }], "No fix found"],
    ["timeout", [{ type: "fix-timeout", key: `${URL_A}#` }], "Fix search timed out"],
  ])("states the fix search when it is %s", (_s, extra, text) => {
    const [r] = rowsFor(finding(), extra);
    expect(row(r)).toContain(text);
  });

  it("marks the selected row with aria-current", () => {
    const [r] = rowsFor(finding());
    expect(row(r, true)).toContain('aria-current="true"');
    expect(row(r, false)).not.toContain("aria-current");
  });

  it("never renders an href in a row, so a vampire URL is text only", () => {
    const [r] = rowsFor(finding({ verdict: "vampire", reasonCode: "domain-available", fixes: [{ url: "https://web.archive.org/web/2019/x", confidence: 0.9, source: "snapshot-pin", autoApply: true }] }));
    const html = row(r);
    expect(html).toContain(URL_A);
    expect(html).not.toContain("href");
  });

  it("shows Runs code with its kind", () => {
    const [r] = rowsFor(finding(), [], [occurrence({ kind: "code-command", execution: "pipe-to-shell" })]);
    expect(row(r)).toContain("Runs code");
    expect(row(r)).toContain("curl | sh");
  });

  it("shows Unverified, Changed from and Saved labels", () => {
    const [u] = rowsFor(finding({ verdict: "vampire", reasonCode: "domain-reregistered", unverified: true, confidence: 0.6 }));
    expect(row(u)).toContain("Unverified: the page was not compared with its archived copy");
    const savedEvents: ScanEvent[] = [
      { type: "plan-ready", plan: plan() },
      { type: "finding", key: `${URL_A}#`, finding: finding(), checkedAt: "2026-01-09T00:00:00.000Z", provenance: { source: "saved", savedAt: "2026-01-10T08:00:00.000Z" } },
    ];
    const [s] = ledgerRows(savedEvents.reduce(scanReducer, initialScanState()));
    expect(row(s)).toContain("Saved 10 January 2026");
    const changed: LedgerRow = { ...u, entry: u.entry && { ...u.entry, previousVerdict: "alive" } };
    expect(row(changed)).toContain("Changed from Alive after comparing with the archive");
  });

  it("shows unchecked and pending rows without dead colours or icons", () => {
    const events: ScanEvent[] = [
      { type: "plan-ready", plan: plan({}, [occurrence(), occurrence({ url: "https://b.example/", canonicalUrl: "https://b.example/", line: 2 })]) },
      { type: "unchecked", key: `${URL_A}#`, reason: "time-limit" },
    ];
    const rows = ledgerRows(events.reduce(scanReducer, initialScanState()));
    const unchecked = row(rows[0]);
    expect(unchecked).toContain("Unchecked");
    expect(unchecked).toContain("Not checked: time limit");
    expect(unchecked).toContain("text-unknown");
    for (const dead of ["text-vampire", "text-ghost", "text-zombie"]) expect(unchecked).not.toContain(dead);
    const pending = row(rows[1]);
    expect(pending).toContain("Waiting to be checked");
    for (const dead of ["text-vampire", "text-ghost", "text-zombie"]) expect(pending).not.toContain(dead);
  });

  it("property 19: link text, URLs and paths render escaped", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const evil = `<img src=x onerror=alert(1)>${s}`;
        const url = `https://x.example/${evil}`;
        const [r] = rowsFor(
          finding({ canonicalUrl: url, fixes: [{ url: `https://fix.example/${evil}`, confidence: 0.9, source: "sitemap", autoApply: false }] }),
          [],
          [occurrence({ url, canonicalUrl: url, file: `${evil}.md`, linkText: evil })],
        );
        const html = row(r);
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      }),
      { numRuns: 50 },
    );
  });
});

describe("Ledger", () => {
  const rows = rowsFor(finding(), [], [occurrence(), occurrence({ url: "https://b.example/", canonicalUrl: "https://b.example/", line: 2 })]);

  it("is a list of row buttons with one tab stop (roving tabindex)", () => {
    const html = renderToStaticMarkup(<Ledger rows={rows} selected={rows[1].key} />);
    expect(html).toMatch(/^<section/);
    expect(html.match(/<li/g)?.length).toBe(2);
    expect(html.match(/tabindex="0"/g)?.length).toBe(1);
    expect(html.match(/tabindex="-1"/g)?.length).toBe(1);
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons[1]).toContain('tabindex="0"');
    expect(buttons[1]).toContain('aria-current="true"');
  });

  it("gives the first row the tab stop when nothing is selected", () => {
    const html = renderToStaticMarkup(<Ledger rows={rows} />);
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons[0]).toContain('tabindex="0"');
  });

  it("keeps the reading position when rows are inserted", () => {
    expect(renderToStaticMarkup(<Ledger rows={rows} />)).toContain("overflow-anchor:auto");
  });
});
