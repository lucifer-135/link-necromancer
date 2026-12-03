/**
 * The date line (Requirement 6): proven moments in the link's life as an
 * ordered list of <time> elements. From 768 px the moments sit on one rule
 * (a CSS border) with gaps proportional to the time between them; narrower,
 * they stack along a vertical rule. Moments on one day share an item.
 */

import type { CSSProperties } from "react";
import { formatLongDate } from "../lib/compare/now-statement";
import type { MomentGroup } from "../lib/compare/timeline";

/** Column template: each gap in proportion to time, never narrower than its labels. */
export function dateColumns(groups: MomentGroup[]): string {
  return groups
    .map((g, i) => {
      const next = groups[i + 1];
      if (!next) return "max-content";
      const gap = Math.max(next.offsetPct - g.offsetPct, 1);
      return `minmax(max-content,${gap.toFixed(2)}fr)`;
    })
    .join(" ");
}

function longDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? date : formatLongDate(d);
}

export function DateLine({ groups, label = "Dates in this link's life" }: { groups: MomentGroup[]; label?: string }) {
  if (groups.length === 0) return null;
  const style = { "--date-cols": dateColumns(groups) } as CSSProperties;
  return (
    <ol
      aria-label={label}
      style={style}
      className="flex flex-col gap-4 border-l border-rule pl-4 md:grid md:grid-cols-(--date-cols) md:gap-4 md:border-t md:border-l-0 md:pl-0"
    >
      {groups.map((g, i) => {
        const last = i === groups.length - 1 && groups.length > 1;
        return (
          <li key={g.date} className={`flex min-w-0 flex-col gap-1 ${last ? "md:items-end md:text-right" : ""}`}>
            <span aria-hidden="true" className="hidden h-2 w-px bg-ink md:block" />
            <time dateTime={g.date} className="text-sm text-muted tabular-nums">
              {longDay(g.date)}
            </time>
            {g.moments.map((m) => (
              <span key={m.kind} className="flex flex-col">
                <span className="text-sm font-semibold text-ink">{m.label}</span>
                <span className="text-xs text-muted">{m.source}</span>
              </span>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
