/**
 * DNS resolution (Step 3) and the NXDOMAIN → RDAP branch (Step 4).
 *
 *   - IP literal: no DNS; the literal goes straight through `checkIp`.
 *   - DNS `ok`: every address must pass `checkIp`, otherwise unknown/skipped
 *     with `ssrfRejected`.
 *   - DNS `error` / `nodata` (or a throwing resolver): unknown/skipped; RDAP
 *     is never consulted.
 *   - DNS `nxdomain`: RDAP lookup on the ICANN eTLD+1 (private suffixes off,
 *     so `foo.herokuapp.com` asks about `herokuapp.com`):
 *       notFound            → vampire/domain-available (0.95)
 *       registered          → ghost/dns-nxdomain (0.95)
 *       unsupportedTld/error → unknown/skipped
 */

import { isIPv4, isIPv6 } from "node:net";
import { checkIp } from "./ssrf.js";
import { bareHostname, icannRegistrableDomain } from "../domain.js";
import type { Ports } from "../ports/index.js";
import type { DnsResult } from "../ports/dns.js";
import type { RdapClient, RdapResult } from "../ports/rdap.js";
import type { Evidence, VerdictCandidate } from "../types.js";

// The registrable-domain helpers live in src/domain.ts; re-exported for callers of this module.
export { registrableDomain, icannRegistrableDomain } from "../domain.js";

export type DnsStepOutcome =
  /** Host resolved to public addresses only; continue to the HTTP step. */
  | { kind: "resolved"; addresses: string[]; evidence: Evidence }
  /** The pipeline stops here with this candidate. */
  | { kind: "final"; candidate: VerdictCandidate; evidence: Evidence };

const SKIPPED: VerdictCandidate = { verdict: "unknown", reasonCode: "skipped", confidence: 0 };

function skipped(evidence: Evidence): DnsStepOutcome {
  return { kind: "final", candidate: { ...SKIPPED }, evidence };
}

/**
 * Step 4: called after DNS returned NXDOMAIN. Never throws.
 */
export async function rdapBranch(
  hostname: string,
  rdap: RdapClient,
): Promise<{ candidate: VerdictCandidate; evidence: Evidence; rdap: RdapResult }> {
  const evidence: Evidence = { dnsResult: "nxdomain" };
  let result: RdapResult;
  try {
    result = await rdap.lookup(icannRegistrableDomain(hostname));
  } catch (err) {
    result = { status: "error", message: err instanceof Error ? err.message : String(err) };
  }

  switch (result.status) {
    case "notFound":
      return {
        candidate: { verdict: "vampire", reasonCode: "domain-available", confidence: 0.95 },
        evidence,
        rdap: result,
      };
    case "registered":
      if (result.registrationDate) evidence.rdapRegistrationDate = result.registrationDate;
      return {
        candidate: { verdict: "ghost", reasonCode: "dns-nxdomain", confidence: 0.95 },
        evidence,
        rdap: result,
      };
    case "unsupportedTld":
    case "error":
      return { candidate: { ...SKIPPED }, evidence, rdap: result };
  }
}

/**
 * Steps 3–4 for one hostname. Never throws.
 */
export async function checkDns(
  hostname: string,
  ports: Pick<Ports, "dns" | "rdap">,
): Promise<DnsStepOutcome> {
  const host = bareHostname(hostname);

  if (isIPv4(host) || isIPv6(host)) {
    if (!checkIp(host)) return skipped({ ssrfRejected: true });
    return { kind: "resolved", addresses: [host], evidence: {} };
  }

  let result: DnsResult;
  try {
    result = await ports.dns.resolve(host);
  } catch (err) {
    result = { status: "error", message: err instanceof Error ? err.message : String(err) };
  }

  switch (result.status) {
    case "ok": {
      const evidence: Evidence = { dnsResult: "resolved" };
      if (result.addresses.length === 0) return skipped(evidence);
      if (result.addresses.some((a) => !checkIp(a))) {
        return skipped({ ...evidence, ssrfRejected: true });
      }
      return { kind: "resolved", addresses: [...result.addresses], evidence };
    }
    case "nxdomain": {
      const { candidate, evidence } = await rdapBranch(host, ports.rdap);
      return { kind: "final", candidate, evidence };
    }
    case "nodata":
    case "error":
      return skipped({});
  }
}
