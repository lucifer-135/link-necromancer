/**
 * Header counters (Requirement 4.5): six equal counters in one row, one per
 * verdict, each a 48 px icon, the number in Jacquard 24 at 48 px in the
 * verdict colour and the name under it. Each toggles a ledger filter;
 * `aria-pressed` and a border carry the state, not colour alone. Unchecked
 * follows as a small toggle while it has links or its filter is on; pending
 * is plain small text at the end of the row, only while a scan runs.
 * Counters are not live regions. Below 640 px the row scrolls sideways with
 * snap points.
 */

import type { CounterKey } from "../lib/scan/selectors";
import { LEDGER_ORDER } from "../lib/scan/selectors";
import { VERDICT_TEXT } from "./LedgerRow";
import { VERDICT_WORDS, VerdictIcon } from "./icons/VerdictIcon";

function n(count: number): string {
  return count.toLocaleString("en-US");
}

const STATE = (pressed: boolean) => (pressed ? "border-ink bg-raised" : "border-rule hover:bg-raised");

export interface CounterBarProps {
  counts: Record<CounterKey, number>;
  active: CounterKey[];
  onToggle?: (key: CounterKey) => void;
  label?: string;
  /** A scan is running: the pending count shows at the end of the row. */
  running?: boolean;
}

export function CounterBar({ counts, active, onToggle, label = "Show only", running = false }: CounterBarProps) {
  const toggle = (k: CounterKey) => (onToggle ? () => onToggle(k) : undefined);
  // Unchecked only appears once a target is unchecked (or while its filter is on), so the row fits at 1280 px.
  const unchecked = counts.unchecked > 0 || active.includes("unchecked");
  // Below 640 px the chips run to the screen's left edge but stop at the right edge of their own box, so the Filters button beside them never covers one.
  return (
    <div
      role="group"
      aria-label={label}
      className="-ml-4 flex snap-x snap-mandatory scroll-pl-4 items-center gap-2 overflow-x-auto scrollbar-none pl-4 sm:ml-0 sm:overflow-visible sm:pl-0"
    >
      {LEDGER_ORDER.map((v) => {
        const pressed = active.includes(v);
        return (
          <button
            key={v}
            type="button"
            aria-pressed={pressed}
            onClick={toggle(v)}
            className={`flex min-h-11 min-w-28 flex-1 basis-0 snap-start flex-col items-start gap-1 rounded-control border px-3 py-2 text-sm ${STATE(pressed)}`}
          >
            <span className="flex items-center gap-3">
              <VerdictIcon verdict={v} size={48} />
              <span className={`font-display text-px48 tabular-nums ${VERDICT_TEXT[v]}`}>{n(counts[v])}</span>
            </span>
            <span className={`${pressed ? "font-semibold" : ""} ${VERDICT_TEXT[v]}`}>{VERDICT_WORDS[v]}</span>
          </button>
        );
      })}
      {unchecked ? (
        <button
          type="button"
          aria-pressed={active.includes("unchecked")}
          onClick={toggle("unchecked")}
          className={`inline-flex min-h-11 shrink-0 snap-start items-center gap-1.5 rounded-control border px-2.5 text-sm ${STATE(active.includes("unchecked"))}`}
        >
          <span className={VERDICT_TEXT.unknown}>Unchecked</span>
          <span className="tabular-nums text-ink">{n(counts.unchecked)}</span>
        </button>
      ) : null}
      {running ? (
        <span className="shrink-0 px-1 text-sm text-muted">
          Pending <span className="tabular-nums">{n(counts.pending)}</span>
        </span>
      ) : null}
    </div>
  );
}
