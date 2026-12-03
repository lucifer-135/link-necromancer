/**
 * The two sides of a comparison, set like the landing page. Then: the page as
 * it was, on white paper in the serif, with passages no longer on the page
 * faded and dashed; or what links.lock recorded; or why there is no then
 * text. Now: what is there today, in the dark in the sans, with new passages
 * cold and underlined, or the now statement. Page text is only ever text
 * nodes; each marked run starts with a visually hidden prefix so the change
 * is not carried by colour alone.
 */

import type { ReactNode } from "react";
import type { Alignment, Run } from "../lib/compare/align";
import type { MissingWhy, NowSide, Provenance, ThenSide } from "../lib/compare/comparison";
import { excerptRuns } from "../lib/compare/excerpt";
import { formatLongDate } from "../lib/compare/now-statement";
import type { LockView } from "../lib/compare/unbreakable";
import { LIMITS } from "../lib/config";
import { safeHref } from "../lib/ui/safe-href";
import { EXTERNAL_LINK, NowStatementView } from "./NowStatement";

export const TOO_DIFFERENT_NOTE = "The texts differ throughout; passages are not marked one by one.";
export const FETCHING_THEN = "Fetching the archived copy (archive requests are paced 2 s apart)";
export const NO_RECORD = "No record that this page ever existed.";

const MISSING_COPY: Readonly<Record<MissingWhy, { text: string; detail?: string }>> = {
  "no-date": { text: "The date this link was added is unknown, so no archived copy can be chosen." },
  "no-capture-near-date": {
    text: "No archived copy exists within 365 days of the date this link was added.",
    detail: "The Wayback Machine has captures of this address, but none close enough to show what it said then.",
  },
  "no-record": { text: NO_RECORD, detail: "The Wayback Machine has no capture of this address at any time." },
  "archive-unavailable": { text: "Not compared: the archive was slow or unavailable" },
  "over-budget": {
    text: "Not compared yet",
    detail: "A scan compares up to 25 links with the archive on its own. This one is compared when you open it.",
  },
  "not-yet": { text: "Not compared with the archive yet." },
};

function Marked({ run }: { run: Run }) {
  if (run.change === "removed")
    return (
      <del className="run-gone">
        <span className="sr-only">no longer on the page: </span>
        {run.text}
      </del>
    );
  if (run.change === "added")
    return (
      <ins className="run-new">
        <span className="sr-only">new: </span>
        {run.text}
      </ins>
    );
  return <>{run.text}</>;
}

/** Splits runs after `cap` characters, cutting a run in two where needed. */
export function splitRuns(runs: Run[], cap: number): [Run[], Run[]] {
  const head: Run[] = [];
  const tail: Run[] = [];
  let used = 0;
  for (const r of runs) {
    if (used >= cap) tail.push(r);
    else if (used + r.text.length <= cap) head.push(r);
    else {
      const keep = cap - used;
      head.push({ text: r.text.slice(0, keep), change: r.change });
      tail.push({ text: r.text.slice(keep), change: r.change });
    }
    used += r.text.length;
  }
  return [head, tail];
}

export interface PassageTextProps {
  side: "then" | "now";
  text?: string;
  runs?: Run[];
  cap?: number;
  /** Show only the first this many words, cut at a word with an ellipsis (the landing page). */
  excerptWords?: number;
}

/** Page text in the quote serif, first `cap` characters, the rest behind "Show all"; or a short excerpt. */
export function PassageText({ side, text = "", runs, cap = LIMITS.textCap, excerptWords }: PassageTextProps) {
  const all = runs ?? [{ text, change: "same" as const }];
  // The page as it was is set in the serif on paper; what is there now is the tool's sans on the dark.
  const tone = side === "then" ? "font-serif text-paper-ink" : "text-ink";
  const className = `max-w-quote whitespace-pre-line text-quote [overflow-wrap:anywhere] ${tone}`;
  if (excerptWords !== undefined) {
    const excerpt = excerptRuns(all, excerptWords);
    return (
      <div className={className}>
        {excerpt.runs.map((r, i) => (
          <Marked key={i} run={r} />
        ))}
        {excerpt.cut ? "…" : null}
      </div>
    );
  }
  const [head, tail] = splitRuns(all, cap);
  return (
    <div className={className}>
      {head.map((r, i) => (
        <Marked key={i} run={r} />
      ))}
      {tail.length > 0 ? (
        <details className="mt-4">
          <summary
            className={`inline-flex min-h-11 cursor-pointer items-center font-sans text-sm underline underline-offset-2 ${
              side === "then" ? "text-link decoration-link" : "text-ink decoration-rule"
            }`}
          >
            Show all
          </summary>
          {tail.map((r, i) => (
            <Marked key={i} run={r} />
          ))}
        </details>
      ) : null}
    </div>
  );
}

/** "Then" or "Now" as the heading, the date under it as plain text. */
function SideHeading({ name, detail, paper = false }: { name: "Then" | "Now"; detail?: string; paper?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className={`text-base font-semibold ${paper ? "text-paper-ink" : "text-ink"}`}>{name}</h3>
      {detail ? <p className={`text-sm ${paper ? "text-paper-muted" : "text-muted"}`}>{detail}</p> : null}
    </div>
  );
}

function day(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatLongDate(d);
}

/** A link to an archived copy, only for safe https URLs on web.archive.org. */
function archiveHref(url: string | undefined): string | null {
  if (!url) return null;
  const href = safeHref(url);
  if (href === null) return null;
  return new URL(href).hostname === "web.archive.org" ? href : null;
}

function LockFacts({ lock, estimate }: { lock: LockView; estimate?: number }) {
  const snapshot = archiveHref(lock.snapshotUrl);
  const facts: { label: string; value: ReactNode }[] = [];
  const recorded = day(lock.writtenAt);
  if (recorded) facts.push({ label: "Recorded", value: recorded });
  if (lock.title) facts.push({ label: "Page title", value: lock.title });
  if (lock.finalUrl) facts.push({ label: "Final address", value: <span className="font-mono">{lock.finalUrl}</span> });
  if (snapshot)
    facts.push({
      label: "Snapshot",
      value: (
        <a href={snapshot} {...EXTERNAL_LINK} className="font-mono text-link underline decoration-link underline-offset-2 hover:decoration-2">
          {snapshot}
        </a>
      ),
    });
  return (
    <div className="flex flex-col gap-4">
      {facts.length > 0 ? (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {facts.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-paper-muted">{f.label}</dt>
              <dd className="min-w-0 text-paper-ink [overflow-wrap:anywhere]">{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {lock.hasFingerprint ? <p className="text-sm text-paper-ink">links.lock kept a fingerprint of this page, not its text.</p> : null}
      {estimate !== undefined ? (
        <p className="text-sm text-paper-ink">About {Math.round(estimate * 100)}% of the text changed (estimate from the fingerprint)</p>
      ) : null}
    </div>
  );
}

function Missing({ why, onRetry }: { why: MissingWhy; onRetry?: () => void }) {
  const copy = MISSING_COPY[why];
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="max-w-quote text-lg text-paper-ink">{copy.text}</p>
      {copy.detail ? <p className="max-w-quote text-sm text-paper-muted">{copy.detail}</p> : null}
      {why === "archive-unavailable" && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 min-h-11 rounded-control border border-paper-muted px-4 text-sm text-paper-ink hover:bg-paper-gone-bg"
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

export interface ThenPanelProps {
  then: ThenSide;
  alignment?: Alignment;
  onRetry?: () => void;
  /** Landing page: a short excerpt of the text. */
  excerptWords?: number;
}

export function ThenPanel({ then, alignment, onRetry, excerptWords }: ThenPanelProps) {
  switch (then.kind) {
    case "text": {
      const snapshot = archiveHref(then.snapshotUrl);
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <SideHeading name="Then" detail={`archived ${day(then.capturedAt) ?? then.capturedAt}`} paper />
            {snapshot ? (
              <a
                href={snapshot}
                {...EXTERNAL_LINK}
                className="inline-flex min-h-11 items-center text-sm text-link underline decoration-link underline-offset-2 hover:decoration-2"
              >
                Archived copy<span className="sr-only"> (Wayback Machine, opens in a new tab)</span>
              </a>
            ) : null}
          </div>
          {alignment?.status === "too-different" ? <p className="text-sm text-paper-muted">{TOO_DIFFERENT_NOTE}</p> : null}
          <PassageText side="then" text={then.text} runs={alignment?.status === "aligned" ? alignment.then : undefined} excerptWords={excerptWords} />
        </div>
      );
    }
    case "lock":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Then" detail="recorded in links.lock" paper />
          <LockFacts lock={then.lock} estimate={then.estimate} />
        </div>
      );
    case "fetching":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Then" paper />
          <p className="text-sm text-paper-muted">{FETCHING_THEN}</p>
        </div>
      );
    case "missing":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Then" paper />
          <Missing why={then.why} onRetry={onRetry} />
        </div>
      );
  }
}

export interface NowPanelProps {
  now: NowSide;
  alignment?: Alignment;
  provenance: Provenance;
  /** Landing page: a short excerpt of the text. */
  excerptWords?: number;
}

function nowDetail(provenance: Provenance, checkedAt: string | undefined): string {
  if (provenance.source === "live") return "today";
  return `checked ${day(checkedAt || provenance.savedAt) ?? provenance.savedAt}`;
}

const HEADLINE = "max-w-quote text-base text-cold [overflow-wrap:anywhere]";

export function NowPanel({ now, alignment, provenance, excerptWords }: NowPanelProps) {
  switch (now.kind) {
    case "text":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Now" detail={nowDetail(provenance, now.checkedAt)} />
          <p className={HEADLINE}>{now.statement.headline}</p>
          <PassageText side="now" text={now.text} runs={alignment?.status === "aligned" ? alignment.now : undefined} excerptWords={excerptWords} />
        </div>
      );
    case "statement":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Now" detail={nowDetail(provenance, now.checkedAt)} />
          <NowStatementView statement={now.statement} />
        </div>
      );
    case "fetching":
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <SideHeading name="Now" />
          <p className={HEADLINE}>{now.statement.headline}</p>
          <p className="text-sm text-muted">Reading the page as it is now.</p>
        </div>
      );
  }
}
