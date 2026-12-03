/**
 * Production GitHubClient over @octokit/rest and @octokit/graphql.
 *
 * The token is optional and supplied at construction; it is sent only to
 * the GitHub API and never logged.
 */

import { graphql } from "@octokit/graphql";
import { Octokit } from "@octokit/rest";
import type { BlameRange, GitHubClient, GitHubOwnerStatus, TreeEntry } from "./github.js";

export interface GitHubClientImplOptions {
  /** GITHUB_TOKEN; unauthenticated when omitted (GraphQL blame requires one). */
  token?: string;
  /** fetch implementation for Octokit; tests inject one backed by MockAgent. */
  fetch?: typeof globalThis.fetch;
  /** API base URL. Default https://api.github.com. */
  baseUrl?: string;
}

const BLAME_QUERY = `
  query ($owner: String!, $repo: String!, $ref: String!, $path: String!) {
    repository(owner: $owner, name: $repo) {
      object(expression: $ref) {
        ... on Commit {
          blame(path: $path) {
            ranges {
              startingLine
              endingLine
              commit { authoredDate }
            }
          }
        }
      }
    }
  }
`;

interface BlameQueryResult {
  repository: {
    object: {
      blame?: {
        ranges: Array<{
          startingLine: number;
          endingLine: number;
          commit: { authoredDate: string };
        }>;
      };
    } | null;
  } | null;
}

const SILENT_LOG = {
  debug: (): void => undefined,
  info: (): void => undefined,
  warn: (): void => undefined,
  error: (): void => undefined,
};

export function createGitHubClient(opts: GitHubClientImplOptions = {}): GitHubClient {
  const baseUrl = opts.baseUrl ?? "https://api.github.com";
  const request = opts.fetch ? { fetch: opts.fetch } : {};

  const octokit = new Octokit({
    ...(opts.token ? { auth: opts.token } : {}),
    baseUrl,
    request,
    // Octokit logs every failed request (`GET /users/x - 404 ...`) to the
    // console. Every answer is handled here, so nothing is logged.
    log: SILENT_LOG,
  });

  const gql = graphql.defaults({
    baseUrl,
    request,
    ...(opts.token ? { headers: { authorization: `token ${opts.token}` } } : {}),
  });

  return {
    async graphqlBlame(owner, repo, path, ref): Promise<BlameRange[]> {
      const result = await gql<BlameQueryResult>(BLAME_QUERY, { owner, repo, path, ref });
      const ranges = result.repository?.object?.blame?.ranges ?? [];
      return ranges.map((r) => ({
        startLine: r.startingLine,
        endLine: r.endingLine,
        commit: { authoredDate: new Date(r.commit.authoredDate) },
      }));
    },

    async repoTree(owner, repo, ref): Promise<TreeEntry[]> {
      const { data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: ref, recursive: "1" });
      const out: TreeEntry[] = [];
      for (const e of data.tree) {
        if ((e.type === "blob" || e.type === "tree") && typeof e.path === "string") {
          out.push({ path: e.path, type: e.type, url: e.url ?? "" });
        }
      }
      return out;
    },

    async resolveRename(owner, repo): Promise<{ owner: string; repo: string }> {
      // For a renamed or transferred repo GitHub answers 301 to
      // /repositories/<id>; fetch follows it. That URL carries only the
      // numeric id, so the current names come from the response body.
      const { data } = await octokit.rest.repos.get({ owner, repo });
      return { owner: data.owner.login, repo: data.name };
    },

    async ownerStatus(owner): Promise<GitHubOwnerStatus> {
      // A name GitHub cannot register is never sent; it cannot be "missing" either.
      if (!GITHUB_OWNER_NAME.test(owner)) return "unknown";
      try {
        await octokit.rest.users.getByUsername({ username: owner });
        return "exists";
      } catch (err) {
        return statusOf(err) === 404 ? "missing" : "unknown";
      }
    },
  };
}

/**
 * GitHub user and organisation names: 1–39 ASCII letters, digits or single
 * hyphens, not starting or ending with a hyphen.
 */
const GITHUB_OWNER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** HTTP status carried by an Octokit RequestError, if any. */
function statusOf(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
    return err.status;
  }
  return undefined;
}
