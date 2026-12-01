/**
 * Re-exports all port interfaces and the Ports bundle.
 */

export type { HttpClient, HttpRequestOptions, HttpResponse } from "./http.js";
export type { DnsResolver, DnsResult } from "./dns.js";
export type { RdapClient, RdapResult } from "./rdap.js";
export type {
  WaybackClient,
  CdxQueryOptions,
  CdxCapture,
  CaptureResponse,
} from "./wayback.js";
export { RateLimitedError } from "./wayback.js";
export type { GitHubClient, BlameRange, TreeEntry } from "./github.js";
export type { BlameProvider } from "./blame.js";

import type { HttpClient } from "./http.js";
import type { DnsResolver } from "./dns.js";
import type { RdapClient } from "./rdap.js";
import type { WaybackClient } from "./wayback.js";
import type { GitHubClient } from "./github.js";
import type { BlameProvider } from "./blame.js";

/** Runtime dependencies bundle — one of these is passed to every public API call. */
export interface Ports {
  http: HttpClient;
  dns: DnsResolver;
  rdap: RdapClient;
  wayback: WaybackClient;
  github: GitHubClient;
  blame: BlameProvider;
}
