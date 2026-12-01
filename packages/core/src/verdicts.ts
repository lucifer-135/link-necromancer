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
