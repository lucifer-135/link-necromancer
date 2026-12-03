/**
 * Parses a GitHub repository URL into owner and repo. Used by the repository
 * form (browser) and by POST /api/plan; the submitted string is never fetched.
 */

import { isOwnerName } from "@link-necromancer/core/pure";
import { HttpError } from "./http/errors";

export interface RepoRef {
  owner: string;
  repo: string;
}

// Both patterns are anchored character classes with bounded or single
// quantifiers, so they run in linear time.
export const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

const HOSTS = new Set(["github.com", "www.github.com"]);
const MAX_INPUT_CHARS = 2048;

function invalid(): HttpError {
  return new HttpError(
    400,
    "invalid-repo-url",
    "Enter a GitHub repository URL like https://github.com/octocat/Hello-World.",
  );
}

/**
 * Accepts `http(s)://(www.)github.com/<owner>/<repo>` with an optional trailing
 * `/`, `.git` or `/tree/...` suffix. Throws `HttpError(400, 'invalid-repo-url')` otherwise.
 */
export function parseRepoUrl(input: string): RepoRef {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_CHARS) throw invalid();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalid();
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid();
  if (url.username !== "" || url.password !== "" || url.port !== "") throw invalid();
  if (!HOSTS.has(url.hostname)) throw invalid();

  const segments = url.pathname.split("/").slice(1);
  if (segments.length > 0 && segments[segments.length - 1] === "") segments.pop();
  if (segments.length < 2 || segments.some((s) => s === "")) throw invalid();

  const [owner, rawRepo, ...rest] = segments;
  if (rest.length > 0 && rest[0] !== "tree") throw invalid();
  if (rest.length === 1) throw invalid();

  let repo = rawRepo;
  if (rest.length === 0 && repo.length > 4 && repo.toLowerCase().endsWith(".git"))
    repo = repo.slice(0, -4);

  if (!OWNER_PATTERN.test(owner)) throw invalid();
  if (!REPO_PATTERN.test(repo) || repo === "." || repo === "..") throw invalid();
  // GitHub does not allow repository names ending in ".git".
  if (repo.toLowerCase().endsWith(".git")) throw invalid();
  return { owner, repo };
}

/** The canonical URL for a repository. `parseRepoUrl(formatRepoUrl(r))` returns `r`. */
export function formatRepoUrl(ref: RepoRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}`;
}

/**
 * `owner/repo` when the value follows GitHub's owner rules (core
 * `isOwnerName`: 1–39 letters, digits and single inner hyphens, not a site
 * route) and repository rules; otherwise undefined. For names the pages show
 * from configuration, such as NEXT_PUBLIC_ACTION_REPO.
 */
export function parseRepoName(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.length > 140) return undefined;
  const parts = trimmed.split("/");
  if (parts.length !== 2) return undefined;
  const [owner, repo] = parts;
  if (!isOwnerName(owner)) return undefined;
  if (!REPO_PATTERN.test(repo) || repo === "." || repo === ".." || repo.toLowerCase().endsWith(".git")) return undefined;
  return trimmed;
}
