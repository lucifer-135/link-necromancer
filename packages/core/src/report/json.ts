/**
 * JSON report formatter (R13.1).
 *
 * Emits an array with one entry per Finding, code-running findings first,
 * then by verdict precedence and canonical URL. Each entry carries the location
 * of the first occurrence (POSIX path, line, column), the original and
 * canonical URL, the fragment, verdict, reason code, confidence, the
 * `unverified` flag, the full evidence trail, fixes, verdict candidates and
 * every occurrence with POSIX paths.
 *
 * Absent optional values (`fragment`, `linkedAt`, location of a finding with
 * no occurrences) are written as `null` so every documented key is present.
 * Dates are written as ISO 8601 strings.
 */

import type { NecroConfig } from "../config.js";
import type { Evidence, Finding, FixCandidate, Occurrence, VerdictCandidate } from "../types.js";
import type { ReasonCode, Verdict } from "../verdicts.js";
import type { ExecutionKind } from "../exec/types.js";
import { findingUrl, toPosixPath } from "./paths.js";
import { runsCodeOf, sortFindings } from "./order.js";
import { driftSource } from "./summary.js";

export interface JsonOccurrence extends Omit<Occurrence, "fragment" | "linkedAt" | "file"> {
  file: string;
  fragment: string | null;
  linkedAt: string | null;
}

export interface JsonFinding {
  file: string | null;
  line: number | null;
  col: number | null;
  url: string;
  canonicalUrl: string;
  fragment: string | null;
  verdict: Verdict;
  reasonCode: ReasonCode;
  confidence: number;
  unverified: boolean;
  reRegistrationSignal: boolean;
  evidence: Evidence;
  fixes: FixCandidate[];
  candidates: VerdictCandidate[];
  occurrences: JsonOccurrence[];
  /** Execution kinds of the occurrences that run code; empty for an ordinary link. */
  runsCode: ExecutionKind[];
  /** Where the drift was measured, e.g. `drift 0.72 against links.lock (recorded 2025-06-01)`; null when not measured. */
  driftSource: string | null;
}

/** Plain-data view of one finding, as written by the JSON formatter. */
export function toJsonFinding(finding: Finding): JsonFinding {
  const first = finding.occurrences[0];
  return {
    file: first ? toPosixPath(first.file) : null,
    line: first ? first.line : null,
    col: first ? first.col : null,
    url: first ? first.url : findingUrl(finding.canonicalUrl, finding.fragment),
    canonicalUrl: finding.canonicalUrl,
    fragment: finding.fragment ?? null,
    verdict: finding.verdict,
    reasonCode: finding.reasonCode,
    confidence: finding.confidence,
    unverified: finding.unverified,
    reRegistrationSignal: finding.reRegistrationSignal,
    evidence: finding.evidence,
    fixes: finding.fixes,
    candidates: finding.candidates,
    occurrences: finding.occurrences.map(toJsonOccurrence),
    runsCode: runsCodeOf(finding),
    driftSource: driftSource(finding) ?? null,
  };
}

export function formatJson(findings: Finding[], _config?: NecroConfig): string {
  return `${JSON.stringify(sortFindings(findings).map(toJsonFinding), null, 2)}\n`;
}

function toJsonOccurrence(o: Occurrence): JsonOccurrence {
  return {
    ...o,
    file: toPosixPath(o.file),
    fragment: o.fragment ?? null,
    linkedAt: o.linkedAt ? o.linkedAt.toISOString() : null,
  };
}
