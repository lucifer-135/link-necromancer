/**
 * Phase B: séance budget allocation (R8.9, R8.10).
 *
 * Eligible links (final status 200, linkedAt known, séance enabled) are
 * ordered with re-registration signals first, then oldest linkedAt, and the
 * first `seance.maxLinks` get a séance. The rest are reported as skipped.
 * Ties keep input order. Invalid dates sort last.
 *
 * Pure and browser-safe.
 */

import type { SeanceConfig } from "../config.js";

export const DEFAULT_SEANCE_MAX_LINKS = 100;

export interface SeanceBudgetItem {
  reRegistrationSignal: boolean;
  linkedAt: Date;
}

export interface SeanceAllocation<T> {
  /** Links that get a séance, in priority order. */
  selected: T[];
  /** Links left out by the budget, in priority order. */
  skipped: T[];
  /** `skipped.length`; goes to `ScanResult.skippedSeanceCount`. */
  skippedCount: number;
}

function budgetOf(config: SeanceConfig): number {
  const raw = config.maxLinks ?? DEFAULT_SEANCE_MAX_LINKS;
  if (Number.isNaN(raw)) return DEFAULT_SEANCE_MAX_LINKS;
  return Math.max(0, Math.floor(raw));
}

function timeOf(item: SeanceBudgetItem): number {
  const t = item.linkedAt.getTime();
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}

/**
 * Splits eligible links into those that get a séance and those over budget.
 * With `enabled: false` nothing is selected and nothing counts as skipped,
 * because no link was eligible. Does not mutate the input.
 */
export function allocateSeanceBudget<T extends SeanceBudgetItem>(
  eligible: readonly T[],
  config: SeanceConfig,
): SeanceAllocation<T> {
  if (config.enabled === false) return { selected: [], skipped: [], skippedCount: 0 };

  const ordered = eligible
    .map((item, index) => ({ item, index, time: timeOf(item) }))
    .sort((a, b) => {
      if (a.item.reRegistrationSignal !== b.item.reRegistrationSignal) {
        return a.item.reRegistrationSignal ? -1 : 1;
      }
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.item);

  const budget = budgetOf(config);
  const selected = ordered.slice(0, budget);
  const skipped = ordered.slice(budget);
  return { selected, skipped, skippedCount: skipped.length };
}
