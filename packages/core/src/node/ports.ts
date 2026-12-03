/**
 * createNodePorts: the production Ports bundle for Node surfaces (CLI,
 * Action, MCP server).
 *
 * Every port is built from one HTTP client and one scheduler: RDAP and
 * Wayback requests go through the same HTTP client (and so the same
 * SSRF-approved connection callback), and RDAP requests take permits from the
 * scheduler the caller passes, which should be the one it also puts in the
 * scan's Runtime. Wayback requests use the process-wide Wayback slot, which
 * every Scheduler shares.
 *
 * The GitHub token comes only from `options.githubToken`; this module never
 * reads the environment.
 */

import type { SchedulerLike } from "../check/ssrf.js";
import type { Ports } from "../ports/index.js";
import { Scheduler } from "../scheduler/index.js";
import { createDnsResolver, type DnsResolverImplOptions } from "../ports/dns-impl.js";
import { createGitHubClient } from "../ports/github-impl.js";
import { createHttpClient, type HttpClientImplOptions } from "../ports/http-impl.js";
import { createRdapClient } from "../ports/rdap-impl.js";
import { createWaybackClient } from "../ports/wayback-impl.js";
import { createGitBlameProvider, nullBlameProvider } from "./blame.js";
import type { Git } from "./git.js";

export interface NodePortsOptions {
  /** Sent to the GitHub API only; an empty string means unauthenticated. */
  githubToken?: string;
  /** Blame source; without it every line's linkedAt is null. */
  git?: Git | null;
  /** Options for the production HttpClient (tests inject a MockAgent dispatcher). */
  http?: HttpClientImplOptions;
  /** Options for the production DnsResolver (tests inject a resolver). */
  dns?: DnsResolverImplOptions;
  /** fetch used by Octokit (tests inject one). */
  githubFetch?: typeof globalThis.fetch;
  /** GitHub API base URL. Default https://api.github.com. */
  githubBaseUrl?: string;
  /**
   * Scheduler for the ports' own requests; pass the one the scan uses.
   * Default: a new Scheduler with the default limits.
   */
  scheduler?: SchedulerLike;
}

export function createNodePorts(options: NodePortsOptions = {}): Ports {
  const http = createHttpClient(options.http ?? {});
  const dns = createDnsResolver(options.dns ?? {});
  const scheduler = options.scheduler ?? new Scheduler();
  const token = options.githubToken !== undefined && options.githubToken !== "" ? options.githubToken : undefined;
  return {
    http,
    dns,
    rdap: createRdapClient({ http, dns, scheduler }),
    wayback: createWaybackClient({ http, dns }),
    github: createGitHubClient({
      ...(token !== undefined ? { token } : {}),
      ...(options.githubFetch ? { fetch: options.githubFetch } : {}),
      ...(options.githubBaseUrl ? { baseUrl: options.githubBaseUrl } : {}),
    }),
    blame: options.git ? createGitBlameProvider(options.git) : nullBlameProvider,
  };
}
