/** Test helpers that build core findings and occurrences with sensible defaults. */

import type { Finding, Occurrence, ReasonCode, Verdict } from "@link-necromancer/core/pure";

export function occ(file: string, line: number, url: string, extra: Partial<Occurrence> = {}): Occurrence {
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file,
    line,
    col: 1,
    byteRange: { start: 0, end: 1 },
    nodeRange: { start: 0, end: 1 },
    kind: "inline-link",
    linkText: "",
    linkedAt: undefined,
    ...extra,
  };
}

export function finding(verdict: Verdict, reasonCode: ReasonCode, url: string, extra: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: url,
    fragment: undefined,
    occurrences: [occ("docs/a.md", 3, url)],
    verdict,
    reasonCode,
    confidence: 0.95,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...extra,
  };
}
