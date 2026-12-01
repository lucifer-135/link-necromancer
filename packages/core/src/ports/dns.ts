/**
 * DnsResolver port interface.
 */

export type DnsResult =
  | { status: "ok"; addresses: string[] }
  | { status: "nxdomain" }
  | { status: "nodata" } // name exists but no A/AAAA records
  | { status: "error"; message: string };

export interface DnsResolver {
  /**
   * Resolves A and AAAA records for hostname.
   * Uses dns.promises.Resolver (c-ares), not dns.lookup, so NXDOMAIN
   * and NODATA are distinguishable on all platforms including Windows.
   */
  resolve(hostname: string): Promise<DnsResult>;
  /** Resolves NS records for the eTLD+1 (used by the parked check). */
  resolveNs(domain: string): Promise<string[]>;
}
