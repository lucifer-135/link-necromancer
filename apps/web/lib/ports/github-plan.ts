/**
 * The GitHub REST calls the plan route makes: repository, default branch
 * commit, recursive tree and the rate-limit budget. Every request goes
 * through the api.github.com-only `ApiFetch`; failures become `HttpError`s
 * that carry no upstream body and no token.
 */

import { HttpError } from "../http/errors";
import type { ApiFetch } from "./api-fetch";

const API = "https://api.github.com";
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGITS = /^\d{1,15}$/;
const MAX_BRANCH_CHARS = 255;

export interface PlanTreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  /** Git file mode: `100644`, `100755`, `120000` (symlink), `040000`, `160000` (submodule). */
  mode: string;
  /** Blob size in bytes; absent for trees, submodules and malformed values. */
  size?: number;
}

export interface PlanTree {
  entries: PlanTreeEntry[];
  truncated: boolean;
}

export interface GitHubPlanApi {
  /** `404 repo-not-found` for a missing or private repository. */
  getRepo(owner: string, repo: string, signal?: AbortSignal): Promise<{ defaultBranch: string }>;
  getBranchSha(owner: string, repo: string, branch: string, signal?: AbortSignal): Promise<string>;
  getTree(owner: string, repo: string, sha: string, signal?: AbortSignal): Promise<PlanTree>;
  /** `GET /rate_limit`, recorded in the ApiFetch budget (the call itself is free). */
  refreshRateLimit(signal?: AbortSignal): Promise<void>;
}

export interface GitHubPlanOptions {
  fetch: ApiFetch;
  token: string;
  /** Clock for Retry-After arithmetic, epoch ms. */
  now?: () => number;
}

export const REPO_NOT_FOUND_MESSAGE = "Repository not found or not public";

export function repoNotFound(): HttpError {
  return new HttpError(404, "repo-not-found", REPO_NOT_FOUND_MESSAGE);
}

export function githubUnavailable(): HttpError {
  return new HttpError(502, "github-unavailable", "GitHub did not answer as expected. Try again in a minute.");
}

export function githubBudget(retryAfterS: number): HttpError {
  return new HttpError(
    503,
    "github-budget",
    "This server has used up its GitHub API allowance for now. Try again later.",
    { "retry-after": String(Math.max(1, Math.ceil(retryAfterS))) },
  );
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/**
 * Seconds to wait when the response says the rate limit is spent: from
 * `x-ratelimit-reset` when remaining is 0, else from `Retry-After` on a 403
 * or 429. Undefined for any other failure.
 */
function exhaustedRetryAfter(response: Response, nowS: number): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (remaining === "0" && reset !== null && DIGITS.test(reset)) return Math.max(1, Number(reset) - nowS);
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null && DIGITS.test(retryAfter)) return Math.max(1, Number(retryAfter));
  return undefined;
}

export function createGitHubPlan(options: GitHubPlanOptions): GitHubPlanApi {
  const { fetch: apiFetch, token } = options;
  const now = options.now ?? Date.now;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "link-necromancer-web",
  };

  /**
   * GET a JSON body. 404 maps to `notFound` when given; an exhausted rate
   * limit to `github-budget`; anything else that is not 200 to `github-unavailable`.
   */
  async function getJson(path: string, signal: AbortSignal | undefined, notFound?: () => HttpError): Promise<unknown> {
    let response: Response;
    try {
      response = await apiFetch(`${API}${path}`, { method: "GET", headers, ...(signal ? { signal } : {}) });
    } catch {
      throw githubUnavailable();
    }
    if (response.status === 200) {
      try {
        return await response.json();
      } catch {
        throw githubUnavailable();
      }
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404 && notFound) throw notFound();
    const wait = exhaustedRetryAfter(response, Math.floor(now() / 1000));
    if (wait !== undefined) throw githubBudget(wait);
    throw githubUnavailable();
  }

  return {
    async getRepo(owner, repo, signal) {
      const body = await getJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, signal, repoNotFound);
      if (!isRecord(body) || typeof body.default_branch !== "string" || body.default_branch === "") {
        throw githubUnavailable();
      }
      if (body.private !== false) throw repoNotFound();
      return { defaultBranch: body.default_branch };
    },

    async getBranchSha(owner, repo, branch, signal) {
      if (branch === "" || branch.length > MAX_BRANCH_CHARS) throw githubUnavailable();
      const body = await getJson(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
        signal,
        repoNotFound,
      );
      const commit = isRecord(body) ? body.commit : undefined;
      const sha = isRecord(commit) ? commit.sha : undefined;
      if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) throw githubUnavailable();
      return sha;
    },

    async getTree(owner, repo, sha, signal) {
      if (!SHA_PATTERN.test(sha)) throw githubUnavailable();
      const body = await getJson(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${sha}?recursive=1`,
        signal,
        repoNotFound,
      );
      if (!isRecord(body) || !Array.isArray(body.tree)) throw githubUnavailable();
      const entries: PlanTreeEntry[] = [];
      for (const raw of body.tree) {
        if (!isRecord(raw)) continue;
        const { path, type, mode, size } = raw;
        if (typeof path !== "string" || path === "" || typeof mode !== "string") continue;
        if (type !== "blob" && type !== "tree" && type !== "commit") continue;
        const entry: PlanTreeEntry = { path, type, mode };
        if (typeof size === "number" && Number.isSafeInteger(size) && size >= 0) entry.size = size;
        entries.push(entry);
      }
      return { entries, truncated: body.truncated === true };
    },

    async refreshRateLimit(signal) {
      const body = await getJson("/rate_limit", signal);
      const resources = isRecord(body) ? body.resources : undefined;
      if (!isRecord(resources)) throw githubUnavailable();
      for (const name of ["core", "graphql"] as const) {
        const r = resources[name];
        if (!isRecord(r)) continue;
        const { remaining, reset } = r;
        if (typeof remaining === "number" && typeof reset === "number") {
          apiFetch.budget.record(name, remaining, reset);
        }
      }
    },
  };
}
