/**
 * The then-and-now comparison for one finding: the header (verdict, reason,
 * confidence, labels) and the sentence as the section heading, then the two
 * sides, the date line and the evidence. Hook-free, so it renders in server
 * components (the landing page) and inside the scan screen alike. The scan
 * screen keys it by `key + ':' + openCount` so the fade plays once per opening.
 */

import type { Comparison } from "../lib/compare/comparison";
import type { FixesState } from "../lib/scan/state";
import { inscriptionFor } from "../lib/ui/inscription";
import { CopyButton } from "./ActionInstall";
import { DateLine } from "./DateLine";
import { EvidenceList } from "./EvidenceList";
import { STANDALONE_LINK } from "./buttons";
import { RunsCodeIcon } from "./icons/VerdictIcon";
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

// Both sides use the landing page's padding. On a wide screen they fill one grid row, so they are
// as high as the taller of the two; a side taller than 70vh scrolls inside that row.
const SIDE = "min-w-0 px-5 py-5 md:min-h-0 md:overflow-y-auto md:px-10 md:py-9";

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
  const inscription = inscriptionFor(h.verdict, c.timeline);

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col bg-ground">
      <header className="flex flex-col gap-3 px-4 pt-6 md:px-8">
        <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-base">
          <VerdictWord verdict={h.verdict} />
          <span className="text-ink">{h.reason}</span>
          <span className="text-muted tabular-nums">
            {percent(h.confidence)}
            <span className="sr-only"> confidence</span>
          </span>
          {h.runsCode !== undefined ? (
            <span className="inline-flex items-center gap-2 text-ink">
              <RunsCodeIcon />
              Runs code <span className="font-mono">{h.runsCode}</span>
            </span>
          ) : null}
        </p>
        {inscription !== undefined ? (
          <p className="flex flex-wrap gap-x-6 font-fell text-lg text-then" data-inscription="">
            {inscription.linked !== undefined ? <span>Linked {inscription.linked}</span> : null}
            {inscription.end !== undefined ? (
              <span>
                {inscription.end.word} {inscription.end.year}
              </span>
            ) : null}
          </p>
        ) : null}
        <h2 id={headingId} tabIndex={-1} className="max-w-quote text-lg text-ink">
          {heading ?? h.sentence}
        </h2>
        <p className="flex items-start gap-2 text-sm">
          {h.href !== null ? (
            <a
              href={h.href}
              {...EXTERNAL_LINK}
              className={`${STANDALONE_LINK} min-w-0 font-mono text-link-night underline decoration-link-night underline-offset-2 [overflow-wrap:anywhere] hover:decoration-2`}
            >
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

      <div className="flex flex-col gap-3 px-4 py-6 md:px-8">
        {marked ? <p className="text-xs text-muted">{LEGEND}</p> : null}
        <div className="grid grid-cols-1 border border-rule md:max-h-[70vh] md:grid-cols-2 md:grid-rows-[minmax(0,1fr)]">
          <div role="region" aria-label="Then" {...side} className={`${SIDE} on-paper bg-paper text-paper-ink`}>
            <ThenPanel then={c.then} alignment={c.alignment} onRetry={onRetry} excerptWords={excerptWords} />
          </div>
          <div role="region" aria-label="Now" {...side} className={`${SIDE} bg-ground text-ink`}>
            <NowPanel now={c.now} alignment={c.alignment} provenance={h.provenance} excerptWords={excerptWords} />
          </div>
        </div>
      </div>

      {c.timeline.length > 0 ? (
        <div className="border-b border-rule px-4 pb-6 md:px-8">
          <DateLine groups={c.timeline} />
        </div>
      ) : null}

      <div className="px-4 py-6 md:px-8">
        <EvidenceList lines={c.evidence} fixes={c.fixes} fixState={fixState} />
      </div>
    </section>
  );
}
