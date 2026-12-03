/**
 * Header counters: one toggle per verdict plus unchecked and pending
 * (Requirement 4.5). Each toggles a ledger filter; `aria-pressed` and a
 * border carry the state, not colour alone. Counters are not live regions.
 * Below 640 px the chips scroll sideways with snap points.
 */

import type { CounterKey } from "../lib/scan/selectors";
import { COUNTER_KEYS } from "../lib/scan/selectors";
import { VERDICT_TEXT } from "./LedgerRow";
import { VERDICT_WORDS, VerdictIcon } from "./icons/VerdictIcon";

const WORDS: Readonly<Record<CounterKey, string>> = { ...VERDICT_WORDS, unchecked: "Unchecked", pending: "Pending" };

function Mark({ k }: { k: CounterKey }) {
  if (k === "pending") return <span className="text-muted">{WORDS[k]}</span>;
  const verdict = k === "unchecked" ? "unknown" : k;
  return (
    <span className={`inline-flex items-center gap-1.5 ${VERDICT_TEXT[verdict]}`}>
      <VerdictIcon verdict={verdict} />
      {WORDS[k]}
    </span>
  );
}

export interface CounterBarProps {
  counts: Record<CounterKey, number>;
  active: CounterKey[];
  onToggle?: (key: CounterKey) => void;
  label?: string;
}

export function CounterBar({ counts, active, onToggle, label = "Show only" }: CounterBarProps) {
  // Unchecked only appears once a target is unchecked (or while its filter is on), so the row fits at 1280 px.
  const keys = COUNTER_KEYS.filter((k) => k !== "unchecked" || counts.unchecked > 0 || active.includes(k));
  // Below 640 px the chips run to the screen's left edge but stop at the right edge of their own box, so the Filters button beside them never covers one.
  return (
    <div
      role="group"
      aria-label={label}
      className="-ml-4 flex snap-x snap-mandatory scroll-pl-4 gap-2 overflow-x-auto scrollbar-none pl-4 sm:ml-0 sm:flex-wrap sm:overflow-visible sm:pl-0"
    >
      {keys.map((k) => {
        const pressed = active.includes(k);
        return (
          <button
            key={k}
            type="button"
            aria-pressed={pressed}
            onClick={onToggle ? () => onToggle(k) : undefined}
            className={`inline-flex min-h-11 shrink-0 snap-start items-center gap-1.5 rounded-control border px-2.5 text-sm ${
              pressed ? "border-ink bg-raised font-semibold" : "border-rule hover:bg-raised"
            }`}
          >
            <Mark k={k} />
            <span className="text-ink tabular-nums">{counts[k].toLocaleString("en-US")}</span>
          </button>
        );
      })}
    </div>
  );
}
