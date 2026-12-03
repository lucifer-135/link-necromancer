/**
 * Reserved host names (RFC 2606 / RFC 6761) and placeholder GitHub owners
 * that are never resolved or fetched. Browser-safe: no Node built-ins.
 */

/**
 * Returns `true` when the hostname is a reserved name that must never be
 * resolved or connected to:
 *   - `localhost` and `*.localhost`
 *   - `*.test`, `*.invalid`
 *   - `example.<tld>` and every subdomain of it (`www.example.com`,
 *     `docs.example.org`, ...)
 * A trailing dot is ignored and case does not matter.
 */
export function isReservedName(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return true;
  if (h.endsWith(".localhost")) return true;
  if (h.endsWith(".test")) return true;
  if (h.endsWith(".invalid")) return true;
  // example.<tld>, with or without subdomains: example.com, www.example.com, ...
  return /(?:^|\.)example\.[a-z]{2,}$/.test(h);
}

/** Hosts whose first path segment is a GitHub owner. */
const GITHUB_OWNER_HOSTS: ReadonlySet<string> = new Set(["github.com", "www.github.com", "raw.githubusercontent.com"]);

/**
 * Placeholder GitHub owners from setup instructions (`YOUR_USERNAME`,
 * `yourusername`, `your-username`, `your-org`, `username`), lower case with
 * hyphens and underscores removed.
 */
export const PLACEHOLDER_GITHUB_OWNERS: ReadonlySet<string> = new Set(["yourusername", "yourorg", "username"]);

/** Placeholder `owner/repo` pairs, lower case, compared without a trailing `.git`. */
export const PLACEHOLDER_GITHUB_REPOS: ReadonlySet<string> = new Set(["user/repo", "owner/repo"]);

/**
 * Returns `true` for a GitHub address whose owner is an obvious placeholder:
 * an owner in `PLACEHOLDER_GITHUB_OWNERS` or an owner and repository in
 * `PLACEHOLDER_GITHUB_REPOS`. Such a link is never fetched and never
 * becomes a namespace-available warning.
 */
export function isPlaceholderUrl(url: URL): boolean {
  if (!GITHUB_OWNER_HOSTS.has(url.hostname.toLowerCase().replace(/\.$/, ""))) return false;
  const [owner = "", repo = ""] = url.pathname.split("/").slice(1);
  if (PLACEHOLDER_GITHUB_OWNERS.has(owner.toLowerCase().replace(/[-_]/g, ""))) return true;
  return PLACEHOLDER_GITHUB_REPOS.has(`${owner}/${repo.replace(/\.git$/i, "")}`.toLowerCase());
}
