/**
 * Report order (unbreakable-links R9.1): findings whose links run code come
 * first, then verdict precedence, then canonical URL and fragment.
 *
 * Browser-safe: no Node built-ins.
 */

import type { ExecutionKind } from "../exec/types.js";
import type { Finding } from "../types.js";
import { compareVerdicts } from "../verdicts.js";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sorted, unique execution kinds of a finding: `Finding.runsCode` together
 * with the kinds on its occurrences, so a finding built without `runsCode`
 * is still recognised.
 */
export function runsCodeOf(finding: Pick<Finding, "runsCode" | "occurrences">): ExecutionKind[] {
  const kinds = new Set<ExecutionKind>(finding.runsCode ?? []);
  for (const o of finding.occurrences) if (o.execution !== undefined) kinds.add(o.execution);
  return [...kinds].sort(compareText);
}

/** True when any occurrence of the finding runs or installs what the URL points at. */
export function runsCode(finding: Pick<Finding, "runsCode" | "occurrences">): boolean {
  return runsCodeOf(finding).length > 0;
}

/** Comparator: code-running findings first, then verdict precedence, then URL. */
export function byRunsCodeThenPrecedence(a: Finding, b: Finding): number {
  const ra = runsCode(a);
  const rb = runsCode(b);
  if (ra !== rb) return ra ? -1 : 1;
  return (
    compareVerdicts(a.verdict, b.verdict) ||
    compareText(a.canonicalUrl, b.canonicalUrl) ||
    compareText(a.fragment ?? "", b.fragment ?? "")
  );
}

/** A sorted copy; the input is not changed. Equal findings keep their order. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(byRunsCodeThenPrecedence);
}
