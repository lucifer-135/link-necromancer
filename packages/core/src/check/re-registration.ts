/**
 * Re-registration check (Step 8), the Phase C resolution table, and
 * `applySeance`.
 *
 * Step 8 only records a signal (`Finding.reRegistrationSignal`): RDAP says
 * the ICANN eTLD+1 (private suffixes off) was registered after the link was
 * first committed. The verdict
 * is decided once séance evidence is known:
 *
 *   signal | séance drift   | result
 *   -------+----------------+-------------------------------------------------
 *   yes    | >= 0.8         | vampire/domain-reregistered 0.9 (verified)
 *   yes    | < 0.8          | no vampire candidate (content-drift still possible)
 *   yes    | not run        | vampire/domain-reregistered 0.6, unverified
 *
 * A parked candidate always wins over domain-reregistered via precedence.
 */

import { icannRegistrableDomain } from "../domain.js";
import type { Ports } from "../ports/index.js";
import type { RdapResult } from "../ports/rdap.js";
import type { Evidence, SeanceResult, VerdictCandidate } from "../types.js";
import { reRegistrationRow } from "../seance/apply.js";

// One copy of each lives in src/seance (browser-safe); re-exported for existing importers.
export {
  REREGISTRATION_UNVERIFIED_CONFIDENCE,
  REREGISTRATION_VERIFIED_CONFIDENCE,
  REREGISTRATION_VERIFIED_DRIFT,
  earliestLinkedAt,
} from "../seance/apply.js";
export { parseCdxTimestamp, seanceConfidence } from "../seance/cdx.js";

export interface ReRegistrationCheck {
  /** True when RDAP registrationDate is strictly after linkedAt. */
  signal: boolean;
  /** Carries `rdapRegistrationDate` when RDAP returned a non-null date. */
  evidence: Evidence;
}

/** Pure comparison of an RDAP result against linkedAt. */
export function compareRegistration(
  linkedAt: Date | undefined,
  rdap: RdapResult,
): ReRegistrationCheck {
  if (rdap.status !== "registered" || rdap.registrationDate === null) {
    return { signal: false, evidence: {} };
  }
  const evidence: Evidence = { rdapRegistrationDate: rdap.registrationDate };
  if (linkedAt === undefined) return { signal: false, evidence };
  return { signal: rdap.registrationDate.getTime() > linkedAt.getTime(), evidence };
}

/**
 * Step 8 for one hostname. Skips the RDAP lookup when linkedAt is unknown.
 * Never throws.
 */
export async function checkReRegistration(
  hostname: string,
  linkedAt: Date | undefined,
  ports: Pick<Ports, "rdap">,
): Promise<ReRegistrationCheck> {
  if (linkedAt === undefined) return { signal: false, evidence: {} };
  try {
    const rdap = await ports.rdap.lookup(icannRegistrableDomain(hostname));
    return compareRegistration(linkedAt, rdap);
  } catch {
    return { signal: false, evidence: {} };
  }
}

/**
 * The domain-reregistered candidate for a finding that carries the
 * re-registration signal, or undefined when séance drift clears it.
 * A séance with `ran: true` but no evidence counts as not run.
 */
export function reRegistrationCandidate(
  seance: SeanceResult,
): { candidate: VerdictCandidate; unverified: boolean } | undefined {
  return reRegistrationRow(seance.ran ? seance.evidence : undefined);
}

/** The one applySeance lives in src/seance/apply.ts (browser-safe). */
export { applySeance } from "../seance/apply.js";
