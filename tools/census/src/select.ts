/**
 * Builds `repos.json` from a fixed rule (R11.1): the most-starred public,
 * non-fork GitHub repositories, in the order the GitHub search API returns
 * them on the selection date. No repository is added or removed by hand, and
 * the rule looks at nothing related to link health.
 *
 * Fetching is injected; tests pass a fake. A real run calls the public search
 * API without a token.
 */

import { writeFile } from "node:fs/promises";
import { isValidDate, isValidSlug, type CensusInput } from "./input.js";

export const SEARCH_QUERY = "stars:>=1000 fork:false is:public";
export const DEFAULT_COUNT = 100;
const PER_PAGE = 100;
/** GitHub search returns at most 1000 results, so 10 pages of 100. */
const MAX_PAGES = 10;
const MAX_COUNT = PER_PAGE * MAX_PAGES;

export type FetchJson = (url: string) => Promise<unknown>;

export function searchUrl(page: number): string {
  const url = new URL("https://api.github.com/search/repositories");
  url.searchParams.set("q", SEARCH_QUERY);
  url.searchParams.set("sort", "stars");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", String(PER_PAGE));
  url.searchParams.set("page", String(page));
  return url.toString();
}

/** The `method` text stored in `repos.json`. It contains no slug. */
export function selectionMethod(count: number): string {
  return (
    `The ${count} public GitHub repositories with the most stars, in the order returned by the ` +
    `GitHub repository search API on the selection date (query "${SEARCH_QUERY}", sorted by stars, ` +
    `descending, ${PER_PAGE} per page). Forks are excluded and archived repositories are included. ` +
    "Repeats across pages and names that fail the census slug rules are skipped. " +
    "No repository was added or removed by hand."
  );
}

function itemsOf(body: unknown): unknown[] {
  if (typeof body !== "object" || body === null) throw new Error("search response is not an object");
  const items = (body as Record<string, unknown>)["items"];
  if (!Array.isArray(items)) throw new Error("search response has no items array");
  return items;
}

export async function buildRepoList(
  fetchJson: FetchJson,
  options: { date: string; count?: number },
): Promise<CensusInput> {
  const count = options.count ?? DEFAULT_COUNT;
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new RangeError(`count must be between 1 and ${MAX_COUNT}`);
  }
  if (!isValidDate(options.date)) throw new Error("date must be YYYY-MM-DD");

  const repos: string[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= MAX_PAGES && repos.length < count; page++) {
    const items = itemsOf(await fetchJson(searchUrl(page)));
    if (items.length === 0) break;
    for (const item of items) {
      if (repos.length >= count) break;
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const slug = record["full_name"];
      if (record["private"] === true || typeof slug !== "string" || !isValidSlug(slug)) continue;
      const key = slug.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      repos.push(slug);
    }
  }
  return { selectedAt: options.date, method: selectionMethod(count), repos };
}

/** `repos.json` bytes: fixed key order, 2-space indent, LF, final newline. */
export function serializeInput(input: CensusInput): string {
  const ordered = { selectedAt: input.selectedAt, method: input.method, repos: input.repos };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** Public, unauthenticated GitHub API fetch used by a real selection run. */
export const fetchGitHubJson: FetchJson = async (url) => {
  const res = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "link-necromancer-census",
      "x-github-api-version": "2022-11-28",
    },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub search returned HTTP ${res.status}`);
  return res.json();
};

/** Build the list with the live API and write it to `path`. Run by hand, never in CI. */
export async function writeRepoList(path: string, date: string, count = DEFAULT_COUNT): Promise<CensusInput> {
  const input = await buildRepoList(fetchGitHubJson, { date, count });
  await writeFile(path, serializeInput(input), "utf8");
  return input;
}
