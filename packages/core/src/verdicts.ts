/**
 * Verdict and ReasonCode union types, SARIF level mapping, and precedence helpers.
 */

export type Verdict =
  | "vampire"
  | "ghost"
  | "zombie"
  | "wanderer"
  | "alive"
  | "unknown";

export type ReasonCode =
  // vampire
  | "domain-available"
  | "domain-reregistered"
  | "parked"
  | "hostile-redirect"
  /** The live page is spam (gambling, adult, pharmacy, payday loans) that its archived copy was not; confidence 0.9. */
  | "page-hijacked"
  /** GitHub owner name no longer exists; always unverified, confidence 0.6. */
  | "namespace-available"
  // ghost
  | "http-404"
  | "http-410"
  | "dns-nxdomain"
  | "connection-refused"
  // zombie
  | "soft-404"
  | "redirect-to-root"
  | "content-drift"
  | "fragment-missing"
  // wanderer
  | "permanent-redirect"
  | "https-upgrade"
  // alive
  | "ok"
  // unknown
  | "http-403"
  | "http-429"
  | "http-999"
  | "http-5xx"
  | "timeout"
  | "tls-error"
  | "skipped";

export type SarifLevel = "error" | "warning" | "note" | "none";

export const VERDICT_SARIF_LEVEL: Record<Verdict, SarifLevel> = {
  vampire: "error",
  ghost: "warning",
  zombie: "warning",
  wanderer: "note",
  alive: "none",
  unknown: "none",
};

/**
 * Ordered from highest precedence (index 0) to lowest (index 5).
 * vampire > ghost > zombie > wanderer > alive > unknown
 */
export const VERDICT_PRECEDENCE: readonly Verdict[] = [
  "vampire",
  "ghost",
  "zombie",
  "wanderer",
  "alive",
  "unknown",
] as const;

/**
 * Compare two verdicts by precedence.
 * Returns a negative number when `a` has higher precedence than `b`,
 * positive when `a` has lower precedence, and 0 when equal.
 *
 * Suitable as a comparator for Array.sort().
 */
export function compareVerdicts(a: Verdict, b: Verdict): number {
  return VERDICT_PRECEDENCE.indexOf(a) - VERDICT_PRECEDENCE.indexOf(b);
}

/** The verdict each reason code belongs to (verdict table in verdict-rules.md). */
export const REASON_CODE_VERDICT: Readonly<Record<ReasonCode, Verdict>> = Object.freeze({
  "domain-available": "vampire",
  "domain-reregistered": "vampire",
  parked: "vampire",
  "hostile-redirect": "vampire",
  "page-hijacked": "vampire",
  "namespace-available": "vampire",
  "http-404": "ghost",
  "http-410": "ghost",
  "dns-nxdomain": "ghost",
  "connection-refused": "ghost",
  "soft-404": "zombie",
  "redirect-to-root": "zombie",
  "content-drift": "zombie",
  "fragment-missing": "zombie",
  "permanent-redirect": "wanderer",
  "https-upgrade": "wanderer",
  ok: "alive",
  "http-403": "unknown",
  "http-429": "unknown",
  "http-999": "unknown",
  "http-5xx": "unknown",
  timeout: "unknown",
  "tls-error": "unknown",
  skipped: "unknown",
});

/**
 * Reason-code priority inside the vampire verdict, highest first.
 * namespace-available is the weakest signal and always comes last.
 */
export const VAMPIRE_REASON_ORDER: readonly ReasonCode[] = Object.freeze([
  "domain-available",
  "parked",
  "hostile-redirect",
  "page-hijacked",
  "domain-reregistered",
  "namespace-available",
] as const);

/** Fixed confidence of vampire/namespace-available; such findings are always unverified. */
export const NAMESPACE_AVAILABLE_CONFIDENCE = 0.6;
