/**
 * Fix search for `pr` mode: runs core `resurrect` for the visible findings
 * that can have a fix, so the Summary_Comment, the annotations and the SARIF
 * show real suggestions.
 *
 * The search is bounded: at most 25 findings (code-running and `vampire`
 * findings first, in the comment's order) and 90 seconds in total. Searches
 * run in parallel through one shared scheduler and one resurrection cache.
 * A search that fails, or that the time limit cuts off before it finds
 * anything, counts as not searched, never as "none found", and never fails
 * the run.
 */

import {
  createResurrectCache,
  resurrect,
  type Finding,
  type FixCandidate,
  type NecroConfig,
  type Ports,
  type ResurrectOptions,
  type SchedulerLike,
  type Verdict,
} from "@link-necromancer/core";
import { compareFindings } from "../render/pr-comment.js";
import { schedulerFor } from "./shared.js";

export const MAX_FIX_SEARCHES = 25;
export const FIX_SEARCH_TIME_LIMIT_MS = 90_000;

export const SEARCHABLE: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie", "wanderer"]);

export type SearchFn = (finding: Finding, ports: Ports, config: NecroConfig, options: ResurrectOptions) => Promise<FixCandidate[]>;

export interface FixSearchOptions {
  /** Shared with the scan when the caller has one; default: one scheduler for every search here. */
  scheduler?: SchedulerLike;
  limit?: number;
  timeLimitMs?: number;
  /** Default: core `resurrect`. */
  search?: SearchFn;
}

export interface FixSearchResult {
  /** The input findings in the same order, with `fixes` filled where a search finished. */
  findings: Finding[];
  /** Findings whose fixes are the result of a finished search (or were already filled). */
  searched: Set<Finding>;
  /** Searchable findings without fixes that were not searched or whose search did not finish. */
  notSearched: number;
  /** Searches that threw. */
  failed: number;
  stoppedByTimeLimit: boolean;
}

type Outcome = { kind: "done"; fixes: FixCandidate[] } | { kind: "unfinished" } | { kind: "failed" };

export async function searchFixes(
  findings: readonly Finding[],
  ports: Ports,
  config: NecroConfig,
  opts: FixSearchOptions = {},
): Promise<FixSearchResult> {
  const limit = opts.limit ?? MAX_FIX_SEARCHES;
  const search = opts.search ?? resurrect;
  const scheduler = opts.scheduler ?? schedulerFor(config);
  const cache = createResurrectCache();

  const wanted = findings.filter((f) => SEARCHABLE.has(f.verdict) && f.fixes.length === 0);
  const chosen = new Set([...wanted].sort(compareFindings).slice(0, limit));

  const controller = new AbortController();
  const stopped = new Promise<"stopped">((resolve) => {
    controller.signal.addEventListener("abort", () => resolve("stopped"), { once: true });
  });
  const timer = setTimeout(() => controller.abort(new Error("fix search time limit reached")), opts.timeLimitMs ?? FIX_SEARCH_TIME_LIMIT_MS);

  const outcomes = new Map<Finding, Outcome>();
  try {
    await Promise.all(
      [...chosen].map(async (f) => {
        let outcome: Outcome;
        try {
          const r = await Promise.race([search(f, ports, config, { scheduler, cache, signal: controller.signal }), stopped]);
          // Sources cut off by the signal resolve with nothing, which is not "none found".
          outcome = r === "stopped" || (controller.signal.aborted && r.length === 0) ? { kind: "unfinished" } : { kind: "done", fixes: r };
        } catch {
          outcome = { kind: "failed" };
        }
        outcomes.set(f, outcome);
      }),
    );
  } finally {
    clearTimeout(timer);
  }

  const searched = new Set<Finding>();
  let notSearched = 0;
  let failed = 0;
  const out = findings.map((f) => {
    if (!SEARCHABLE.has(f.verdict)) return f;
    if (f.fixes.length > 0) {
      searched.add(f);
      return f;
    }
    const o = outcomes.get(f);
    if (o?.kind === "done") {
      const next = { ...f, fixes: o.fixes };
      searched.add(next);
      return next;
    }
    if (o?.kind === "failed") failed++;
    notSearched++;
    return f;
  });
  return { findings: out, searched, notSearched, failed, stoppedByTimeLimit: controller.signal.aborted };
}
