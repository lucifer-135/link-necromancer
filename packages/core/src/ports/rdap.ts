/**
 * RdapClient port interface.
 */

export type RdapResult =
  | {
      status: "registered";
      registrationDate: Date | null;
      expirationDate: Date | null;
      nameservers: string[];
    }
  | { status: "notFound" } // authoritative RDAP 404
  | { status: "unsupportedTld" } // RDAP has no server for this TLD
  | { status: "error"; message: string }; // 429 / 5xx / timeout

export interface RdapClient {
  /**
   * Looks up registration data for an eTLD+1 domain name.
   * Returns `notFound` for authoritative RDAP 404 (domain available).
   * Returns `unsupportedTld` when no RDAP server covers this TLD.
   * Returns `error` on 429, 5xx, or timeout.
   */
  lookup(domain: string): Promise<RdapResult>;
}
