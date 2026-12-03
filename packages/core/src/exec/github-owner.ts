/**
 * GitHub owner names in URLs (unbreakable-links R8.4). Route names and
 * strings that cannot be GitHub logins are never treated as owners.
 */

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** True when `name` is a syntactically valid GitHub user or organisation login. */
export function isValidOwner(name: string): boolean {
  // The length check keeps the regex on a bounded piece of input.
  return name.length >= 1 && name.length <= 39 && OWNER_RE.test(name);
}

/**
 * Top-level `github.com` paths that are site routes, not owners. Lower case;
 * compare with `name.toLowerCase()`.
 */
export const GITHUB_ROUTE_NAMES: ReadonlySet<string> = new Set([
  "about",
  "account",
  "apps",
  "articles",
  "blog",
  "business",
  "codespaces",
  "collections",
  "contact",
  "copilot",
  "customer-stories",
  "dashboard",
  "discussions",
  "education",
  "enterprise",
  "events",
  "explore",
  "features",
  "gist",
  "github",
  "home",
  "issues",
  "join",
  "login",
  "logout",
  "marketplace",
  "mobile",
  "models",
  "new",
  "nonprofit",
  "notifications",
  "open-source",
  "organizations",
  "orgs",
  "partners",
  "premium-support",
  "pricing",
  "pulls",
  "readme",
  "repositories",
  "resources",
  "search",
  "security",
  "sessions",
  "settings",
  "showcases",
  "signup",
  "site",
  "solutions",
  "sponsors",
  "stars",
  "status",
  "support",
  "team",
  "teams",
  "topics",
  "trending",
  "users",
  "watching",
  "wiki",
]);

const OWNER_HOSTS = new Set(["github.com", "www.github.com", "raw.githubusercontent.com"]);

/** True when `name` can be a GitHub owner: a valid login that is not a route name. */
export function isOwnerName(name: string): boolean {
  return isValidOwner(name) && !GITHUB_ROUTE_NAMES.has(name.toLowerCase());
}

/**
 * The owner named by an http(s) URL on `github.com`, `www.github.com` or
 * `raw.githubusercontent.com`, as written in the path. GitHub logins are
 * case-insensitive, so callers that memoise per owner should lower-case it.
 */
export function githubOwnerOf(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  if (!OWNER_HOSTS.has(parsed.hostname)) return undefined;
  const path = parsed.pathname;
  const slash = path.indexOf("/", 1);
  const first = slash === -1 ? path.slice(1) : path.slice(1, slash);
  return isOwnerName(first) ? first : undefined;
}
