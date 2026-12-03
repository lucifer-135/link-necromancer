/**
 * Mock HttpClient whose answers are keyed by URL, for tests of scans over
 * many URLs where requests run concurrently and in no fixed order.
 *
 * Each URL maps to one answer, or to a list played in order whose last
 * answer repeats. A URL with no route gets `fallback`, or throws when there
 * is none, so a test cannot reach the network by accident. Like the queue
 * mock it throws when `approvedIps` is empty (the SSRF contract).
 */

import type { HttpClient, HttpRequestOptions, HttpResponse } from "../http.js";
import type { MockHttpEntry } from "./http.js";

export interface MockHttpRouterOptions {
  /** Answer for a URL with no route. Default: throw. */
  fallback?: MockHttpEntry;
}

export interface MockHttpRouter extends HttpClient {
  /** Every URL fetched, in call order. */
  readonly requests: string[];
}

export function makeMockHttpRouter(
  routes: Record<string, MockHttpEntry | readonly MockHttpEntry[]>,
  options: MockHttpRouterOptions = {},
): MockHttpRouter {
  const queues = new Map<string, MockHttpEntry[]>();
  for (const [url, value] of Object.entries(routes)) {
    queues.set(url, Array.isArray(value) ? [...value] : [value as MockHttpEntry]);
  }
  const requests: string[] = [];

  return {
    requests,
    async fetch(url: string, opts: HttpRequestOptions): Promise<HttpResponse> {
      if (!opts.approvedIps || opts.approvedIps.length === 0) {
        throw new Error(`MockHttpRouter: approvedIps must be provided and non-empty (called with url=${url})`);
      }
      requests.push(url);
      const queue = queues.get(url);
      const entry = queue && queue.length > 0 ? (queue.length > 1 ? queue.shift()! : queue[0]!) : options.fallback;
      if (entry === undefined) throw new Error(`MockHttpRouter: unrouted URL ${url}`);
      const body = entry.body ?? "";
      return {
        status: entry.status,
        headers: { ...(entry.headers ?? {}) },
        bodyText: async () => body,
        bodyBuffer: async () => Buffer.from(body, "utf8"),
      };
    },
  };
}
