/**
 * applySeance: re-applies séance evidence to a finding and re-runs Step 10
 * (precedence resolution) over `Finding.candidates`.
 *
 * Séance-derived candidates (`content-drift`, `page-hijacked`, `domain-reregistered`) are
 * rebuilt on every call from the séance evidence in force:
 *
 * - content-drift when the live page answered 200 and
 *   drift >= `seance.driftThreshold` (R8.6), confidence
 *   `0.5 + 0.5 * drift * closeness` (R8.7) from the earliest linkedAt.
 * - page-hijacked (vampire, 0.9) when the live page answered 200, the
 *   séance compared an archived and a live text, drift >= 0.8, and the live
 *   page is spam its archived copy was not (see hijack.ts). The category
 *   and matched terms go to `evidence.hijack`.
 * - Phase C re-registration table, when `reRegistrationSignal` is set:
 *
 *     séance drift   | result
 *     ---------------+-----------------------------------------------
 *     >= 0.8         | vampire/domain-reregistered 0.9 (verified)
 *     < 0.8          | no vampire candidate (content-drift still possible)
 *     not run        | vampire/domain-reregistered 0.6, unverified
 *
 *   A parked candidate already in the list wins through precedence.
 *
 * A séance that did not run (`ran: false`, no evidence, or drift outside
 * [0, 1]) brings no new information: evidence from an earlier séance on the
 * finding stays in force. A failed archive request therefore never makes a
 * link dead and never makes it alive.
 *
 * Pure and browser-safe: no Node built-ins, directly or through imports. The
 * then-and-now web app runs it in the browser to update the selected finding.
 *
 * `vampire/namespace-available` is always unverified (C1).
 */

import { resolveCandidates } from "../check/precedence.js";
import type { NecroConfig } from "../config.js";
import type { Evidence, Finding, Occurrence, SeanceEvidence, SeanceResult, VerdictCandidate } from "../types.js";
import { seanceConfidence } from "./cdx.js";
import { PAGE_HIJACKED_CONFIDENCE, detectHijack } from "./hijack.js";

export { detectHijack, hijackSentence, type HijackCategory, type HijackEvidence } from "./hijack.js";

export const DEFAULT_DRIFT_THRESHOLD = 0.6;
export const REREGISTRATION_VERIFIED_DRIFT = 0.8;
export const REREGISTRATION_VERIFIED_CONFIDENCE = 0.9;
export const REREGISTRATION_UNVERIFIED_CONFIDENCE = 0.6;

function isSeanceDerived(c: VerdictCandidate): boolean {
  return c.reasonCode === "content-drift" || c.reasonCode === "domain-reregistered" || c.reasonCode === "page-hijacked";
}

function usable(evidence: SeanceEvidence | undefined): SeanceEvidence | undefined {
  if (evidence === undefined) return undefined;
  const { drift } = evidence;
  return typeof drift === "number" && drift >= 0 && drift <= 1 ? evidence : undefined;
}

function driftThreshold(config: NecroConfig): number {
  const t = config.seance?.driftThreshold;
  return typeof t === "number" && !Number.isNaN(t) ? t : DEFAULT_DRIFT_THRESHOLD;
}

/** Earliest valid linkedAt across occurrences (when the link first appeared). */
export function earliestLinkedAt(occurrences: ReadonlyArray<Pick<Occurrence, "linkedAt">>): Date | undefined {
  let earliest: Date | undefined;
  for (const { linkedAt } of occurrences) {
    if (!linkedAt || !Number.isFinite(linkedAt.getTime())) continue;
    if (earliest === undefined || linkedAt.getTime() < earliest.getTime()) earliest = linkedAt;
  }
  return earliest;
}

/**
 * Phase C row for a finding with the re-registration signal, from the séance
 * evidence in force (undefined when no séance ran).
 */
export function reRegistrationRow(
  seance: SeanceEvidence | undefined,
): { candidate: VerdictCandidate; unverified: boolean } | undefined {
  if (seance === undefined) {
    return {
      candidate: { verdict: "vampire", reasonCode: "domain-reregistered", confidence: REREGISTRATION_UNVERIFIED_CONFIDENCE },
      unverified: true,
    };
  }
  if (seance.drift >= REREGISTRATION_VERIFIED_DRIFT) {
    return {
      candidate: { verdict: "vampire", reasonCode: "domain-reregistered", confidence: REREGISTRATION_VERIFIED_CONFIDENCE },
      unverified: false,
    };
  }
  return undefined;
}

/**
 * Returns a new Finding with séance evidence applied and the verdict
 * re-resolved. The inputs are not modified.
 */
export function applySeance(finding: Finding, seanceResult: SeanceResult, config: NecroConfig): Finding {
  const fresh = seanceResult.ran ? usable(seanceResult.evidence) : undefined;
  const seance = fresh ?? usable(finding.evidence.seance);

  const candidates = finding.candidates.filter((c) => !isSeanceDerived(c)).map((c) => ({ ...c }));
  const evidence: Evidence = { ...finding.evidence };
  if (seance) {
    evidence.seance = { ...seance };
  } else {
    delete evidence.seance;
  }

  if (seance && evidence.httpStatus === 200 && seance.drift >= driftThreshold(config)) {
    candidates.push({
      verdict: "zombie",
      reasonCode: "content-drift",
      confidence: seanceConfidence(seance.drift, earliestLinkedAt(finding.occurrences), seance.snapshotTimestamp),
    });
  }

  // A page that became spam its archived copy did not have was taken over.
  const hijack = seance && evidence.httpStatus === 200 ? detectHijack(seance) : undefined;
  if (hijack) {
    candidates.push({ verdict: "vampire", reasonCode: "page-hijacked", confidence: PAGE_HIJACKED_CONFIDENCE });
    evidence.hijack = { category: hijack.category, terms: [...hijack.terms] };
  } else {
    delete evidence.hijack;
  }

  let reregUnverified = false;
  if (finding.reRegistrationSignal) {
    const row = reRegistrationRow(seance);
    if (row) {
      candidates.push(row.candidate);
      reregUnverified = row.unverified;
    }
  }

  const winner = resolveCandidates(candidates);
  return {
    ...finding,
    verdict: winner.verdict,
    reasonCode: winner.reasonCode,
    confidence: winner.confidence,
    unverified:
      (winner.reasonCode === "domain-reregistered" && reregUnverified) || winner.reasonCode === "namespace-available",
    evidence,
    candidates,
  };
}
