/**
 * Mock HttpClient factory for use in tests.
 *
 * Takes an ordered queue of canned responses. Each call to `fetch()` pops the
 * next entry. Throws if `approvedIps` is empty (enforcing the SSRF contract)
 * or if the queue is exhausted.
 */

import type { HttpClient, HttpRequestOptions, HttpResponse } from "../http.js";

export interface MockHttpEntry {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export function makeMockHttpClient(queue: MockHttpEntry[]): HttpClient {
  const remaining = [...queue];

  return {
    async fetch(url: string, options: HttpRequestOptions): Promise<HttpResponse> {
      if (!options.approvedIps || options.approvedIps.length === 0) {
        throw new Error(
          `MockHttpClient: approvedIps must be provided and non-empty (called with url=${url})`,
        );
      }

      if (remaining.length === 0) {
        throw new Error(
          `MockHttpClient: response queue exhausted (called with url=${url})`,
        );
      }

      const entry = remaining.shift()!;
      const headers: Record<string, string> = entry.headers ?? {};
      const bodyStr = entry.body ?? "";

      const response: HttpResponse = {
        status: entry.status,
        headers,
        async bodyText(): Promise<string> {
          return bodyStr;
        },
        async bodyBuffer(): Promise<Buffer> {
          return Buffer.from(bodyStr, "utf8");
        },
      };

      return response;
    },
  };
}
