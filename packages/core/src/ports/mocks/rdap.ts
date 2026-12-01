/**
 * Mock RdapClient factory for use in tests.
 */

import type { RdapClient, RdapResult } from "../rdap.js";

export function makeMockRdapClient(result: RdapResult): RdapClient {
  return {
    async lookup(_domain: string): Promise<RdapResult> {
      return result;
    },
  };
}
