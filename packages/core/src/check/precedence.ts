/**
 * Step 10: precedence resolution over a Finding's verdict candidates.
 *
 * Used by the per-URL classifier (Task 14) and by applySeance after séance
 * evidence changes the candidate set.
 *
 * Order of comparison:
 *   1. Verdict precedence: vampire > ghost > zombie > wanderer > alive > unknown.
 *   2. Reason-code priority within a verdict (REASON_PRIORITY). The vampire
 *      order is fixed by the spec: domain-available > parked >
 *      hostile-redirect > page-hijacked > domain-reregistered >
 *      namespace-available.
 *   3. Higher confidence.
 */

import { VERDICT_PRECEDENCE } from "../verdicts.js";
import type { ReasonCode } from "../verdicts.js";
import type { VerdictCandidate } from "../types.js";

/**
 * Every reason code, grouped by verdict in precedence order, highest
 * priority first within each verdict.
 *
 * Only the vampire order is mandated (R1.9). The other groups put the most
 * specific or most authoritative signal first.
 */
export const REASON_PRIORITY: readonly ReasonCode[] = [
  // vampire (R1.9)
  "domain-available",
  "parked",
  "hostile-redirect",
  "page-hijacked",
  "domain-reregistered",
  "namespace-available",
  // ghost
  "http-410",
  "http-404",
  "dns-nxdomain",
  "connection-refused",
  // zombie
  "soft-404",
  "redirect-to-root",
  "fragment-missing",
  "content-drift",
  // wanderer
  "https-upgrade",
  "permanent-redirect",
  // alive
  "ok",
  // unknown
  "tls-error",
  "timeout",
  "http-5xx",
  "http-999",
  "http-429",
  "http-403",
  "skipped",
] as const;

/** Result when no candidate verdict was set (Step 10). */
export const ALIVE_OK: Readonly<VerdictCandidate> = Object.freeze({
  verdict: "alive",
  reasonCode: "ok",
  confidence: 1,
});

/**
 * Comparator: negative when `a` wins over `b`. Suitable for Array.sort().
 */
export function compareCandidates(a: VerdictCandidate, b: VerdictCandidate): number {
  const byVerdict = VERDICT_PRECEDENCE.indexOf(a.verdict) - VERDICT_PRECEDENCE.indexOf(b.verdict);
  if (byVerdict !== 0) return byVerdict;
  const byReason = REASON_PRIORITY.indexOf(a.reasonCode) - REASON_PRIORITY.indexOf(b.reasonCode);
  if (byReason !== 0) return byReason;
  return b.confidence - a.confidence;
}

/**
 * Returns the winning candidate, or alive/ok (confidence 1.0) when the list
 * is empty. Does not mutate the input.
 */
export function resolveCandidates(candidates: readonly VerdictCandidate[]): VerdictCandidate {
  let best: VerdictCandidate | undefined;
  for (const candidate of candidates) {
    if (best === undefined || compareCandidates(candidate, best) < 0) best = candidate;
  }
  return best === undefined ? { ...ALIVE_OK } : { ...best };
}
