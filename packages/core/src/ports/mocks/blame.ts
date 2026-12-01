/**
 * Mock BlameProvider factory for use in tests.
 */

import type { BlameProvider } from "../blame.js";

export function makeMockBlameProvider(date: Date | null): BlameProvider {
  return {
    async getLinkedAt(_file: string, _line: number): Promise<Date | null> {
      return date;
    },
  };
}
