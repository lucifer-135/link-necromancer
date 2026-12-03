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
import type { Evidence, Occurrence, SeanceResult, VerdictCandidate } from "../types.js";

export const REREGISTRATION_VERIFIED_DRIFT = 0.8;
export const REREGISTRATION_VERIFIED_CONFIDENCE = 0.9;
export const REREGISTRATION_UNVERIFIED_CONFIDENCE = 0.6;
const SEANCE_WINDOW_DAYS = 365;
const DAY_MS = 86_400_000;

// ── Step 8: signal detection ──────────────────────────────────────────────────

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

/** Earliest known linkedAt across occurrences (when the link first appeared). */
export function earliestLinkedAt(
  occurrences: ReadonlyArray<Pick<Occurrence, "linkedAt">>,
): Date | undefined {
  let earliest: Date | undefined;
  for (const { linkedAt } of occurrences) {
    if (linkedAt && (earliest === undefined || linkedAt.getTime() < earliest.getTime())) {
      earliest = linkedAt;
    }
  }
  return earliest;
}

// ── Phase C resolution ────────────────────────────────────────────────────────

/**
 * The domain-reregistered candidate for a finding that carries the
 * re-registration signal, or undefined when séance drift clears it.
 * A séance with `ran: true` but no evidence counts as not run.
 */
export function reRegistrationCandidate(
  seance: SeanceResult,
): { candidate: VerdictCandidate; unverified: boolean } | undefined {
  const evidence = seance.ran ? seance.evidence : undefined;
  if (evidence === undefined) {
    return {
      candidate: {
        verdict: "vampire",
        reasonCode: "domain-reregistered",
        confidence: REREGISTRATION_UNVERIFIED_CONFIDENCE,
      },
      unverified: true,
    };
  }
  if (evidence.drift >= REREGISTRATION_VERIFIED_DRIFT) {
    return {
      candidate: {
        verdict: "vampire",
        reasonCode: "domain-reregistered",
        confidence: REREGISTRATION_VERIFIED_CONFIDENCE,
      },
      unverified: false,
    };
  }
  return undefined;
}

// ── Séance confidence ─────────────────────────────────────────────────────────

/** Parses a CDX timestamp (YYYYMMDDHHmmss, UTC). */
export function parseCdxTimestamp(ts: string): Date | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(ts);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const valid =
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi &&
    date.getUTCSeconds() === s;
  return valid ? date : undefined;
}

/**
 * `0.5 + 0.5 * drift * closeness`, with
 * `closeness = 1 - min(daysDiff, 365) / 365`. Closeness is 0 when either
 * date is unknown.
 */
export function seanceConfidence(
  drift: number,
  linkedAt: Date | undefined,
  snapshotTimestamp: string,
): number {
  const snapshot = parseCdxTimestamp(snapshotTimestamp);
  let closeness = 0;
  if (linkedAt && snapshot) {
    const days = Math.abs(snapshot.getTime() - linkedAt.getTime()) / DAY_MS;
    closeness = 1 - Math.min(days, SEANCE_WINDOW_DAYS) / SEANCE_WINDOW_DAYS;
  }
  const d = Math.min(1, Math.max(0, drift));
  return 0.5 + 0.5 * d * closeness;
}

// ── applySeance ───────────────────────────────────────────────────────────────

/** The one applySeance lives in src/seance/apply.ts (browser-safe). */
export { applySeance } from "../seance/apply.js";
