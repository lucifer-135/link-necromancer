/**
 * Plain-language reason labels for the comparison header and the ledger.
 * `Record<ReasonCode, string>` makes a missing code a compile error.
 */

import type { ReasonCode } from "@link-necromancer/core/pure";

export const REASON_LABELS: Record<ReasonCode, string> = {
  "domain-available": "domain can be bought",
  "domain-reregistered": "domain changed hands",
  parked: "domain parked",
  "hostile-redirect": "sends visitors to another site",
  "page-hijacked": "page taken over by spam",
  "namespace-available": "GitHub owner name is free",
  "http-404": "page gone",
  "http-410": "page removed on purpose",
  "dns-nxdomain": "name no longer in DNS",
  "connection-refused": "server refuses connections",
  "soft-404": "error page that answers 200",
  "redirect-to-root": "now lands on the home page",
  "content-drift": "text has changed",
  "fragment-missing": "section missing",
  "permanent-redirect": "moved permanently",
  "https-upgrade": "moved to https",
  ok: "still answers",
  "http-403": "refused the check (403)",
  "http-429": "rate limited the check (429)",
  "http-999": "blocked automated checks (999)",
  "http-5xx": "server error (5xx)",
  timeout: "timed out",
  "tls-error": "secure connection failed",
  skipped: "not checked",
};

export function reasonLabel(code: ReasonCode): string {
  return REASON_LABELS[code];
}
