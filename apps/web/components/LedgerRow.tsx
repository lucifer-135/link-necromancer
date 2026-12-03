/**
 * One ledger row: a button that selects the finding. The verdict icon and word
 * in the verdict colour, the confidence, the old link as text in the body
 * size, its first file:line in the muted colour, the proposed fix or the
 * state of the fix search, and the Runs code, Unverified, Changed from and
 * Saved labels. Rows never contain links, so no URL here is clickable, and
 * nothing inside a row has a box of its own: the selected row is filled with
 * the raised surface and rows are told apart by the space between them.
 */

import type { KeyboardEvent, MouseEvent } from "react";
import type { Verdict } from "@link-necromancer/core/pure";
import { formatLongDate } from "../lib/compare/now-statement";
import type { Provenance } from "../lib/compare/comparison";
import type { LedgerRow } from "../lib/scan/selectors";
import { RunsCodeIcon, VERDICT_WORDS, VerdictIcon } from "./icons/VerdictIcon";

/** Each verdict colour is used only for its own verdict; unchecked rows use `unknown`. */
export const VERDICT_TEXT: Readonly<Record<Verdict, string>> = {
  vampire: "text-vampire",
  ghost: "text-ghost",
  zombie: "text-zombie",
  wanderer: "text-wanderer",
  alive: "text-alive",
  unknown: "text-unknown",
};

export const VERDICT_BAR: Readonly<Record<Verdict, string>> = {
  vampire: "border-l-vampire",
  ghost: "border-l-ghost",
  zombie: "border-l-zombie",
  wanderer: "border-l-wanderer",
  alive: "border-l-alive",
  unknown: "border-l-unknown",
};

const FIXABLE: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie", "wanderer"]);

export const UNVERIFIED_TEXT = "Unverified: the page was not compared with its archived copy";

export function percent(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

export function savedLabel(p: Provenance): string | undefined {
  return p.source === "saved" ? `Saved ${formatLongDate(new Date(p.savedAt))}` : undefined;
}

export function changedFromText(v: Verdict): string {
  return `Changed from ${VERDICT_WORDS[v]} after comparing with the archive`;
}

/** Icon and word for a verdict; the icon is hidden because the word names it. */
export function VerdictWord({ verdict, word, className = "" }: { verdict: Verdict; word?: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold ${VERDICT_TEXT[verdict]} ${className}`}>
      <VerdictIcon verdict={verdict} />
      {word ?? VERDICT_WORDS[verdict]}
    </span>
  );
}

function FixLine({ row }: { row: LedgerRow }) {
  const e = row.entry;
  if (!e || !FIXABLE.has(e.finding.verdict)) return null;
  const top = [...e.finding.fixes].sort((a, b) => b.confidence - a.confidence)[0];
  if (top)
    return (
      <span className="mt-3 flex flex-col gap-0.5 text-sm text-muted">
        <span>Proposed fix</span>
        {top.source === "unlink" ? (
          <span>Remove the link, keep its text</span>
        ) : (
          <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{top.url}</span>
        )}
      </span>
    );
  const state = e.fixes === "pending" ? "Searching for a fix" : e.fixes === "timeout" ? "Fix search timed out" : "No fix found";
  return <span className="mt-3 block text-sm text-muted">{state}</span>;
}

function StatusWord({ row }: { row: LedgerRow }) {
  if (row.status === "decided") return <VerdictWord verdict={row.verdict} className="text-base" />;
  if (row.status === "unchecked") return <VerdictWord verdict="unknown" word="Unchecked" className="text-base" />;
  return (
    <span className="inline-flex items-center gap-2 text-base text-muted">
      <span className="inline-block size-6" aria-hidden="true" />
      Pending
    </span>
  );
}

function Notes({ row }: { row: LedgerRow }) {
  const notes: string[] = [];
  if (row.status === "unchecked") notes.push(`Not checked: ${row.uncheckedReason === "request-failed" ? "request failed" : "time limit"}`);
  if (row.status === "pending") notes.push("Waiting to be checked");
  const e = row.entry;
  if (e?.finding.unverified) notes.push(UNVERIFIED_TEXT);
  if (e?.previousVerdict !== undefined && e.previousVerdict !== e.finding.verdict) notes.push(changedFromText(e.previousVerdict));
  const saved = row.provenance && savedLabel(row.provenance);
  if (saved) notes.push(saved);
  if (notes.length === 0) return null;
  return (
    <span className="mt-3 flex flex-col gap-0.5 text-xs text-muted">
      {notes.map((n) => (
        <span key={n}>{n}</span>
      ))}
    </span>
  );
}

export interface LedgerRowViewProps {
  row: LedgerRow;
  selected: boolean;
  tabIndex: 0 | -1;
  onSelect?: (key: string, event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => void;
}

export function LedgerRowView({ row, selected, tabIndex, onSelect }: LedgerRowViewProps) {
  const bar = selected ? `bg-raised ${VERDICT_BAR[row.status === "decided" ? row.verdict : "unknown"]}` : "border-l-transparent hover:bg-panel";
  return (
    <li>
      <button
        type="button"
        data-row-key={row.key}
        tabIndex={tabIndex}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect ? (e) => onSelect(row.key, e) : undefined}
        className={`block min-h-11 w-full border-l-3 px-4 py-5 text-left focus-visible:-outline-offset-2 ${bar}`}
      >
        <span className="flex items-center gap-4">
          <StatusWord row={row} />
          {row.runsCode !== undefined ? (
            <span className="inline-flex items-center gap-2 text-sm text-ink">
              <RunsCodeIcon />
              Runs code <span className="font-mono">{row.runsCode}</span>
            </span>
          ) : null}
          {row.confidence !== undefined && row.status === "decided" ? (
            <span className="ml-auto text-sm text-muted tabular-nums">{percent(row.confidence)}</span>
          ) : null}
        </span>
        <span className="mt-2 block font-mono text-base text-ink [overflow-wrap:anywhere]">{row.url}</span>
        {row.location ? (
          <span className="mt-1 block font-mono text-sm text-muted [overflow-wrap:anywhere]">
            {row.location.file}:{row.location.line}
            {row.more > 0 ? <span className="font-sans"> +{row.more} more</span> : null}
          </span>
        ) : null}
        <FixLine row={row} />
        <Notes row={row} />
      </button>
    </li>
  );
}
