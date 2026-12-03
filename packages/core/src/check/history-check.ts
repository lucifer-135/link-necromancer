/**
 * History_Check (core change C6, unbreakable-links R10): for dead findings,
 * ask the Wayback Machine whether it ever captured the URL, at any time and
 * with any status.
 *
 * - One query per canonical URL, `cdxQuery(url, { limit: 1 })`, for at most
 *   `seance.maxLinks` URLs per call, in the order given (callers put
 *   code-running findings first). None when `seance.enabled` is false.
 * - Only a query that resolves with no capture gives `never-captured`; one
 *   capture gives `captured`. A throw (rate limit, 5xx, timeout, parse
 *   error, blocked URL) or an abort gives nothing (R10.3).
 *
 * The production Wayback client takes the web.archive.org slot itself, so
 * the queries are not wrapped in the scheduler (that would deadlock).
 */

import type { SeanceConfig } from "../config.js";
import type { WaybackClient } from "../ports/wayback.js";
import { DEFAULT_SEANCE_MAX_LINKS } from "../seance/budget.js";
import type { Finding } from "../types.js";
import type { Verdict } from "../verdicts.js";

export type ArchiveHistory = "captured" | "never-captured";

const DEAD: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie"]);

/** Vampire, ghost or zombie. */
export function isDead(finding: Pick<Finding, "verdict">): boolean {
  return DEAD.has(finding.verdict);
}

function budgetOf(config: SeanceConfig): number {
  const raw = config.maxLinks ?? DEFAULT_SEANCE_MAX_LINKS;
  return Number.isNaN(raw) ? DEFAULT_SEANCE_MAX_LINKS : Math.max(0, Math.floor(raw));
}

/** Resolves with undefined as soon as `signal` aborts or `work` rejects. */
function quietly<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve) => {
    let done = false;
    const finish = (value: T | undefined): void => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => finish(undefined);
    signal?.addEventListener("abort", onAbort, { once: true });
    work().then(
      (value) => finish(signal?.aborted ? undefined : value),
      () => finish(undefined),
    );
  });
}

/**
 * Runs the History_Check for the dead findings among `ordered` and returns
 * the answer per canonical URL; URLs whose check did not succeed are absent.
 */
export async function checkHistory(
  ordered: readonly Finding[],
  wayback: WaybackClient,
  seance: SeanceConfig,
  signal?: AbortSignal,
): Promise<Map<string, ArchiveHistory>> {
  const results = new Map<string, ArchiveHistory>();
  if (seance.enabled === false) return results;
  const urls: string[] = [];
  const seen = new Set<string>();
  const budget = budgetOf(seance);
  for (const f of ordered) {
    if (!isDead(f) || seen.has(f.canonicalUrl)) continue;
    if (urls.length >= budget) break;
    seen.add(f.canonicalUrl);
    urls.push(f.canonicalUrl);
  }
  await Promise.all(
    urls.map(async (url) => {
      const captures = await quietly(() => wayback.cdxQuery(url, { limit: 1 }), signal);
      if (!Array.isArray(captures)) return;
      results.set(url, captures.length === 0 ? "never-captured" : "captured");
    }),
  );
  return results;
}

/** The finding with `evidence.archiveHistory` set when its URL has an answer. */
export function withHistory(
  finding: Finding,
  results: ReadonlyMap<string, ArchiveHistory>,
): Finding {
  const history = isDead(finding) ? results.get(finding.canonicalUrl) : undefined;
  return history === undefined
    ? finding
    : { ...finding, evidence: { ...finding.evidence, archiveHistory: history } };
}
