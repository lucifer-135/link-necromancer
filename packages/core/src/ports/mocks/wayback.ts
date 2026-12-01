/**
 * Mock WaybackClient factory for use in tests.
 */

import type {
  WaybackClient,
  CdxQueryOptions,
  CdxCapture,
  CaptureResponse,
} from "../wayback.js";

export interface MockWaybackOptions {
  captures: CdxCapture[];
  captureBody: string;
  captureStatus?: number;
  captureHeaders?: Record<string, string>;
}

export function makeMockWaybackClient(opts: MockWaybackOptions): WaybackClient {
  return {
    async cdxQuery(
      _url: string,
      _options: CdxQueryOptions,
    ): Promise<CdxCapture[]> {
      return opts.captures;
    },

    async fetchCapture(
      _timestamp: string,
      _url: string,
    ): Promise<CaptureResponse> {
      return {
        status: opts.captureStatus ?? 200,
        headers: opts.captureHeaders ?? {},
        body: opts.captureBody,
      };
    },
  };
}
