/**
 * The then-and-now comparison for one finding: the header (verdict, reason,
 * confidence, labels) and the sentence as the section heading, then the two
 * sides, the date line and the evidence. Hook-free, so it renders in server
 * components (the landing page) and inside the scan screen alike. The scan
 * screen keys it by `key + ':' + openCount` so the fade plays once per opening.
 */

import type { Comparison } from "../lib/compare/comparison";
import type { FixesState } from "../lib/scan/state";
import { CopyButton } from "./ActionInstall";
import { DateLine } from "./DateLine";
import { EvidenceList } from "./EvidenceList";
import { UNVERIFIED_TEXT, VerdictWord, changedFromText, percent, savedLabel } from "./LedgerRow";
import { EXTERNAL_LINK } from "./NowStatement";
import { NowPanel, ThenPanel } from "./TextSide";

export const LEGEND = "dashed underline: no longer on the page · solid underline: new";

export interface ComparisonViewProps {
  comparison: Comparison;
  headingId?: string;
  /** "Try again" for a recall that found the archive unavailable. */
  onRetry?: () => void;
  fixState?: FixesState;
  /** Replaces the comparison sentence as the heading (the landing page names no repository). */
  heading?: string;
  /** Landing page: each side shows a short excerpt of this many words and does not scroll on its own. */
  excerptWords?: number;
}

function Dot() {
  return (
    <span aria-hidden="true" className="text-muted">
      ·
    </span>
  );
}

const SIDE_SCROLL = "lg:max-h-[70vh] lg:overflow-y-auto";

export function ComparisonView({ comparison: c, headingId = "comparison-heading", onRetry, fixState, heading, excerptWords }: ComparisonViewProps) {
  const h = c.header;
  const marked = c.alignment?.status === "aligned" && [...c.alignment.then, ...c.alignment.now].some((r) => r.change !== "same");
  const saved = savedLabel(h.provenance);
  const notes = [h.unverified ? UNVERIFIED_TEXT : undefined, h.changedFrom ? changedFromText(h.changedFrom) : undefined, saved].filter(
    (n): n is string => n !== undefined,
  );
  // A side that scrolls on its own needs a tab stop for keyboard scrolling; an excerpt does not scroll.
  const scrolls = excerptWords === undefined;
  const side = scrolls ? { tabIndex: 0 } : {};

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col bg-panel">
      <header className="flex flex-col gap-3 border-b border-rule px-4 py-6 md:px-8">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <VerdictWord verdict={h.verdict} />
          <Dot />
          <span className="text-ink">{h.reason}</span>
          <Dot />
          <span className="text-ink tabular-nums">
            {percent(h.confidence)}
            <span className="sr-only"> confidence</span>
          </span>
          {h.runsCode !== undefined ? (
            <>
              <Dot />
              <span className="rounded-control border border-rule px-1 text-xs text-ink">
                Runs code <span className="font-mono">{h.runsCode}</span>
              </span>
            </>
          ) : null}
        </p>
        <h2 id={headingId} tabIndex={-1} className="max-w-quote font-serif text-lg text-ink">
          {heading ?? h.sentence}
        </h2>
        <p className="flex items-start gap-2 text-sm">
          {h.href !== null ? (
            <a href={h.href} {...EXTERNAL_LINK} className="min-w-0 font-mono text-ink underline decoration-rule underline-offset-2 [overflow-wrap:anywhere] hover:decoration-ink">
              {h.url}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : (
            <>
              <span className="min-w-0 flex-1 font-mono text-ink [overflow-wrap:anywhere]">{h.url}</span>
              <CopyButton text={h.url} label="the link" />
            </>
          )}
        </p>
        {notes.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm text-muted">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </header>

      {marked ? <p className="px-4 pt-4 text-xs text-muted md:px-8">{LEGEND}</p> : null}

      <div className="grid grid-cols-1 border-b border-rule md:grid-cols-2">
        <div
          role="region"
          aria-label="Then"
          {...side}
          className={`min-w-0 border-b border-rule px-4 py-6 md:border-r md:border-b-0 md:px-8 ${scrolls ? SIDE_SCROLL : ""}`}
        >
          <ThenPanel then={c.then} alignment={c.alignment} onRetry={onRetry} excerptWords={excerptWords} />
        </div>
        <div role="region" aria-label="Now" {...side} className={`min-w-0 px-4 py-6 md:px-8 ${scrolls ? SIDE_SCROLL : ""}`}>
          <NowPanel now={c.now} alignment={c.alignment} provenance={h.provenance} excerptWords={excerptWords} />
        </div>
      </div>

      {c.timeline.length > 0 ? (
        <div className="border-b border-rule px-4 py-6 md:px-8">
          <DateLine groups={c.timeline} />
        </div>
      ) : null}

      <div className="px-4 py-6 md:px-8">
        <EvidenceList lines={c.evidence} fixes={c.fixes} fixState={fixState} />
      </div>
    </section>
  );
}
