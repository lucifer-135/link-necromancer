/**
 * Below the date line: every evidence field present on the finding, and every
 * fix candidate with its source, confidence and whether it may be applied
 * without review (Requirement 5.8).
 */

import type { FixCandidate, FixSource } from "@link-necromancer/core/pure";
import type { EvidenceLine } from "../lib/compare/now-statement";
import type { FixesState } from "../lib/scan/state";
import { safeHref } from "../lib/ui/safe-href";
import { percent } from "./LedgerRow";
import { EXTERNAL_LINK, EvidenceRows } from "./NowStatement";
import { CopyButton } from "./ActionInstall";

export const FIX_SOURCE_LABELS: Readonly<Record<FixSource, string>> = {
  "live-redirect": "Live redirect",
  "archived-redirect": "Archived redirect",
  "github-rename": "GitHub rename",
  "github-move": "GitHub file move",
  sitemap: "Sitemap match",
  "snapshot-pin": "Wayback snapshot",
  unlink: "Remove the link, keep its text",
};

function FixItem({ fix }: { fix: FixCandidate }) {
  const href = fix.source === "unlink" ? null : safeHref(fix.url);
  return (
    <li className="flex flex-col gap-1 border-t border-rule py-3 first:border-t-0 first:pt-0">
      {fix.source === "unlink" ? null : href ? (
        <a href={href} {...EXTERNAL_LINK} className="font-mono text-sm text-ink underline decoration-rule underline-offset-2 [overflow-wrap:anywhere] hover:decoration-ink">
          {fix.url}
        </a>
      ) : (
        <span className="flex items-start gap-2">
          <span className="min-w-0 flex-1 font-mono text-sm text-ink [overflow-wrap:anywhere]">{fix.url}</span>
          <CopyButton text={fix.url} label="the address" />
        </span>
      )}
      <span className="text-xs text-muted">
        {FIX_SOURCE_LABELS[fix.source]} · <span className="tabular-nums">{percent(fix.confidence)}</span> confidence ·{" "}
        {fix.autoApply ? "Safe to apply automatically" : "Needs review"}
      </span>
    </li>
  );
}

export interface EvidenceListProps {
  lines: EvidenceLine[];
  fixes: FixCandidate[];
  /** State of the fix search; shown when there are no fixes. */
  fixState?: FixesState;
}

export function EvidenceList({ lines, fixes, fixState }: EvidenceListProps) {
  const sorted = [...fixes].sort((a, b) => b.confidence - a.confidence);
  const fixNote = fixState === "pending" ? "Searching for a fix" : fixState === "timeout" ? "Fix search timed out" : fixState === "done" ? "No fix found" : undefined;
  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
      <section className="min-w-0">
        <h3 className="mb-3 text-sm font-semibold text-ink">Evidence</h3>
        {lines.length > 0 ? <EvidenceRows lines={lines} /> : <p className="text-sm text-muted">No evidence fields were recorded.</p>}
      </section>
      <section className="min-w-0">
        <h3 className="mb-3 text-sm font-semibold text-ink">Fixes</h3>
        {sorted.length > 0 ? (
          <ol>
            {sorted.map((f) => (
              <FixItem key={`${f.source}:${f.url}`} fix={f} />
            ))}
          </ol>
        ) : fixNote ? (
          <p className="text-sm text-muted">{fixNote}</p>
        ) : (
          <p className="text-sm text-muted">No fix is needed.</p>
        )}
      </section>
    </div>
  );
}
