/**
 * One core `Ports` bundle per request, built from the core production
 * factories. Link fetches, RDAP and Wayback go through core `guardedFetch`;
 * GitHub calls go through the api.github.com-only fetch with the server token.
 *
 * Wayback calls are never wrapped in `scheduler.run('web.archive.org')`: the
 * production client already takes the process-wide Wayback slot.
 */

import {
  createDnsResolver,
  createGitHubClient,
  createHttpClient,
  createRdapClient,
  createWaybackClient,
  type SchedulerLike,
} from "@link-necromancer/core";
import type {
  BlameProvider,
  DnsResolver,
  GitHubClient,
  HttpClient,
  Ports,
  RdapClient,
  WaybackClient,
} from "@link-necromancer/core/pure";

export interface WebPortsOptions {
  githubToken: string;
  /** The api.github.com-only fetch from `createApiFetch`. */
  apiFetch: typeof globalThis.fetch;
  /** The request's scheduler; RDAP lookups take their permits from it. */
  scheduler: SchedulerLike;
  /** The plan's prefetched blame; `nullBlame` for check and séance. */
  blame?: BlameProvider;
  /** Overrides for tests; production uses the core factories. */
  http?: HttpClient;
  dns?: DnsResolver;
  rdap?: RdapClient;
  wayback?: WaybackClient;
}

/** Blame for routes that never extract: every line is undated. */
export const nullBlame: BlameProvider = {
  getLinkedAt: async () => null,
};

/** An error from the GitHub port, with the token removed from the message. */
export class GitHubPortError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "GitHubPortError";
    if (status !== undefined) this.status = status;
  }
}

function statusOf(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
    return err.status;
  }
  return undefined;
}

function redacted(err: unknown, token: string): GitHubPortError {
  const message = err instanceof Error ? err.message : "GitHub request failed.";
  const clean = token === "" ? message : message.split(token).join("[redacted]");
  return new GitHubPortError(clean, statusOf(err));
}

/**
 * Wraps every GitHubClient method so a rejection is replaced by an error that
 * carries only a token-free message and the HTTP status: Octokit errors keep
 * the request (headers included) on the object.
 */
function redactingGitHub(inner: GitHubClient, token: string): GitHubClient {
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (err) {
      throw redacted(err, token);
    }
  };
  return {
    graphqlBlame: (owner, repo, path, ref) => guard(() => inner.graphqlBlame(owner, repo, path, ref)),
    repoTree: (owner, repo, ref) => guard(() => inner.repoTree(owner, repo, ref)),
    resolveRename: (owner, repo) => guard(() => inner.resolveRename(owner, repo)),
    ownerStatus: (owner) => guard(() => inner.ownerStatus(owner)),
  };
}

export function createWebPorts(options: WebPortsOptions): Ports {
  const http = options.http ?? createHttpClient();
  const dns = options.dns ?? createDnsResolver();
  const rdap = options.rdap ?? createRdapClient({ http, dns, scheduler: options.scheduler });
  const wayback = options.wayback ?? createWaybackClient({ http, dns });
  const github = redactingGitHub(
    createGitHubClient({ token: options.githubToken, fetch: options.apiFetch }),
    options.githubToken,
  );
  return { http, dns, rdap, wayback, github, blame: options.blame ?? nullBlame };
}
