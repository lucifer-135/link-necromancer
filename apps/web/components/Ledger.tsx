"use client";

/**
 * The ledger: every finding and unchecked or pending target, worst first.
 * One tab stop (roving tabindex): Up and Down move focus between rows, Home
 * and End jump to the ends, Enter or Space selects. `overflow-anchor: auto`
 * keeps the reading position when rows are inserted above the viewport.
 */

import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { LedgerRow } from "../lib/scan/selectors";
import { nextRowIndex } from "../lib/ui/focus";
import { LedgerRowView } from "./LedgerRow";

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);

export interface LedgerProps {
  rows: LedgerRow[];
  selected?: string;
  onSelect?: (key: string) => void;
  /** Shown instead of the list when there are no rows (filtered-empty, empty). */
  empty?: ReactNode;
  headingId?: string;
}

export function Ledger({ rows, selected, onSelect, empty, headingId = "ledger-heading" }: LedgerProps) {
  const [focused, setFocused] = useState<string | undefined>(undefined);
  const keys = rows.map((r) => r.key);
  const stop = [focused, selected].find((k) => k !== undefined && keys.includes(k)) ?? keys[0];

  function onKeyDown(event: KeyboardEvent<HTMLOListElement>) {
    if (!NAV_KEYS.has(event.key)) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const current = keys.indexOf(target.dataset.rowKey ?? "");
    const next = nextRowIndex(current, event.key, keys.length);
    if (next < 0) return;
    event.preventDefault();
    const key = keys[next];
    setFocused(key);
    const button = event.currentTarget.querySelector<HTMLButtonElement>(`button[data-row-key="${CSS.escape(key)}"]`);
    button?.focus();
  }

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h2 id={headingId} className="sr-only">
        All links
      </h2>
      {rows.length === 0 && empty ? (
        empty
      ) : (
        <ol onKeyDown={onKeyDown} className="[overflow-anchor:auto]">
          {rows.map((r) => (
            <LedgerRowView
              key={r.key}
              row={r}
              selected={r.key === selected}
              tabIndex={r.key === stop ? 0 : -1}
              onSelect={
                onSelect
                  ? (key) => {
                      setFocused(key);
                      onSelect(key);
                    }
                  : undefined
              }
            />
          ))}
        </ol>
      )}
    </section>
  );
}
