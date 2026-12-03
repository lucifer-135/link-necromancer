"use client";

/**
 * The thin progress bar in the header (share of targets decided, no motion)
 * and the page's one polite live region (Requirement 17.5). Progress is
 * announced at most every 5 s; completion, cancellation, errors and keyboard
 * selection changes are announced at once.
 */

import { useEffect, useState } from "react";
import type { CounterKey } from "../lib/scan/selectors";

export const PROGRESS_INTERVAL_MS = 5000;

export interface Announcement {
  text: string;
  at: number;
  /** A progress text held back until `dueAt`. */
  waiting?: string;
  dueAt?: number;
}

export function nextAnnouncement(
  prev: Announcement | undefined,
  next: { text: string; urgent: boolean },
  now: number,
): Announcement {
  if (!prev || next.urgent) return { text: next.text, at: now };
  if (next.text === prev.text) return prev;
  if (now - prev.at >= PROGRESS_INTERVAL_MS) return { text: next.text, at: now };
  return { text: prev.text, at: prev.at, waiting: next.text, dueAt: prev.at + PROGRESS_INTERVAL_MS };
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** "Checked 340 of 1,000 links. 2 vampires, 12 ghosts, 4 zombies." */
export function progressAnnouncement(counts: Record<CounterKey, number>, total: number): string {
  const decided = counts.vampire + counts.ghost + counts.zombie + counts.wanderer + counts.unknown + counts.alive;
  const dead = [
    counts.vampire > 0 ? plural(counts.vampire, "vampire", "vampires") : undefined,
    counts.ghost > 0 ? plural(counts.ghost, "ghost", "ghosts") : undefined,
    counts.zombie > 0 ? plural(counts.zombie, "zombie", "zombies") : undefined,
  ].filter((x): x is string => x !== undefined);
  const head = `Checked ${decided.toLocaleString("en-US")} of ${plural(total, "link", "links")}.`;
  return dead.length > 0 ? `${head} ${dead.join(", ")}.` : head;
}

export function ProgressBar({ decided, total }: { decided: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((decided / total) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label="Links checked"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={decided}
      className="h-1 w-full bg-raised"
    >
      <div className="h-full bg-ink" style={{ width: `${pct}%` }} />
    </div>
  );
}

export interface LiveRegionProps {
  /** The latest progress text; throttled. */
  progress: string;
  /** An announcement made at once; change `seq` to repeat the same text. */
  urgent?: { text: string; seq: number };
}

export function LiveRegion({ progress, urgent }: LiveRegionProps) {
  const [state, setState] = useState<Announcement>(() => nextAnnouncement(undefined, { text: progress, urgent: false }, 0));
  const urgentText = urgent?.text;
  const urgentSeq = urgent?.seq;

  useEffect(() => {
    setState((s) => nextAnnouncement(s, { text: progress, urgent: false }, Date.now()));
  }, [progress]);

  useEffect(() => {
    if (urgentText) setState((s) => nextAnnouncement(s, { text: urgentText, urgent: true }, Date.now()));
  }, [urgentText, urgentSeq]);

  useEffect(() => {
    if (state.waiting === undefined || state.dueAt === undefined) return;
    const timer = setTimeout(
      () => setState((s) => (s.waiting === undefined ? s : { text: s.waiting, at: Date.now() })),
      Math.max(0, state.dueAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <div aria-live="polite" aria-atomic="true" className="sr-only">
      {state.text}
    </div>
  );
}
