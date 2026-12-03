/**
 * Source 3: GitHub repository rename or transfer.
 *
 * For `github.com/<owner>/<repo>/...` links, asks the GitHub API where the
 * repository lives now. If it moved and the rewritten URL verifies `alive`,
 * proposes it at 0.90.
 */

import type { FixSourceFn, ResurrectContext } from "./types.js";
import { cachedLookup } from "./cache.js";
import { isAcceptableTarget, parseHttpUrl, withFindingFragment } from "./url-utils.js";

export const GITHUB_RENAME_CONFIDENCE = 0.9;
export const GITHUB_API_HOST = "api.github.com";

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/** First path segments that are GitHub site pages, not repository owners. */
const RESERVED_OWNERS = new Set([
  "about", "apps", "collections", "customer-stories", "enterprise", "explore",
  "features", "login", "marketplace", "new", "notifications", "orgs",
  "organizations", "pricing", "pulls", "issues", "search", "settings",
  "site", "sponsors", "topics", "trending", "users",
]);

export interface GitHubRepoUrl {
  url: URL;
  owner: string;
  repo: string;
  /** Path segments after `<owner>/<repo>`. */
  rest: string[];
}

export function parseGitHubRepoUrl(raw: string): GitHubRepoUrl | null {
  const url = parseHttpUrl(raw);
  if (!url || !GITHUB_HOSTS.has(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split("/").filter((s) => s.length > 0);
  const [owner, repo, ...rest] = segments;
  if (!owner || !repo) return null;
  if (!NAME_RE.test(owner) || !NAME_RE.test(repo)) return null;
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  return { url, owner, repo, rest };
}

/** Builds `https://github.com/<owner>/<repo>/<rest>` keeping the original query. */
export function buildGitHubUrl(owner: string, repo: string, rest: string[], search = ""): string {
  const path = [owner, repo, ...rest].join("/");
  return `https://github.com/${path}${search}`;
}

/** Cache key for a repository; GitHub owner and repository names are case-insensitive. */
export function repoKey(owner: string, repo: string): string {
  return `${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

/** Where the repository lives now; shared across findings through `ctx.cache`. */
export function resolveRepo(
  ctx: ResurrectContext,
  owner: string,
  repo: string,
): Promise<{ owner: string; repo: string }> {
  return cachedLookup(ctx.cache.repoRenames, repoKey(owner, repo), () =>
    ctx.scheduler.run(GITHUB_API_HOST, () => ctx.ports.github.resolveRename(owner, repo)),
  );
}

export const githubRename: FixSourceFn = async (ctx) => {
  const parsed = parseGitHubRepoUrl(ctx.finding.canonicalUrl);
  if (!parsed) return null;

  const current = await resolveRepo(ctx, parsed.owner, parsed.repo);
  if (!NAME_RE.test(current.owner) || !NAME_RE.test(current.repo)) return null;
  const unchanged =
    current.owner.toLowerCase() === parsed.owner.toLowerCase() &&
    current.repo.toLowerCase() === parsed.repo.toLowerCase();
  if (unchanged) return null;

  const target = buildGitHubUrl(current.owner, current.repo, parsed.rest, parsed.url.search);
  if (!(await isAcceptableTarget(ctx, target))) return null;

  return {
    url: withFindingFragment(target, ctx.finding),
    confidence: GITHUB_RENAME_CONFIDENCE,
    source: "github-rename",
    autoApply: true,
  };
};
