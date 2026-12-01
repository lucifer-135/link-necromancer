/**
 * Mock DnsResolver factory for use in tests.
 */

import type { DnsResolver, DnsResult } from "../dns.js";

export function makeMockDnsResolver(
  result: DnsResult,
  nsRecords: string[] = [],
): DnsResolver {
  return {
    async resolve(_hostname: string): Promise<DnsResult> {
      return result;
    },
    async resolveNs(_domain: string): Promise<string[]> {
      return nsRecords;
    },
  };
}
