/**
 * Batched blame over the GitHub GraphQL API for the plan route. One aliased
 * query covers 5 files, at most 6 queries run at a time (never more than 30
 * files in flight, the same as 10 × 3 before), each has 20 s and all of them
 * 60 s. Blame is most of the planning time, and GitHub appears to answer the
 * aliased fields of one query one after another, so smaller queries side by
 * side finish sooner and stay further from the 20 s cut-off. A file whose
 * query fails, times out or comes back null has no blame: its lines get no
 * `linkedAt` and no commit.
 *
 * Core's `BlameRange` has no commit oid, so this module asks for `oid` itself
 * and keeps it beside the date for the "linked on ... (commit abc1234)" sentence.
 */

import type { BlameProvider } from "@link-necromancer/core/pure";

export const BLAME_BATCH_SIZE = 5;
export const BLAME_CONCURRENCY = 6;
export const BLAME_QUERY_TIMEOUT_MS = 20_000;
export const BLAME_OVERALL_MS = 60_000;

const GRAPHQL_URL = "https://api.github.com/graphql";

export interface BlameRef {
  owner: string;
  repo: string;
  /** Full commit SHA the plan is pinned to. */
  sha: string;
}

export interface BlameDeps {
  /** The api.github.com-only fetch (lib/ports/api-fetch.ts). */
  fetch: typeof globalThis.fetch;
  token: string;
}

export interface BlameOptions {
  signal?: AbortSignal;
  batchSize?: number;
  concurrency?: number;
  queryTimeoutMs?: number;
  overallMs?: number;
}

/** A `BlameProvider` over prefetched ranges, plus the commit oid per line. */
export interface PrefetchedBlame extends BlameProvider {
  commitFor(file: string, line: number): string | undefined;
  /** Files that were asked for and got no blame. */
  readonly failedFiles: ReadonlySet<string>;
}

interface Range {
  start: number;
  end: number;
  oid: string;
  date: Date;
}

/** `f<i>: blame(path: $p<i>)` per file; paths travel as variables, never inside the query text. */
export function buildBlameQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `, $p${i}: String!`).join("");
  const fields = Array.from(
    { length: count },
    (_, i) => `        f${i}: blame(path: $p${i}) { ranges { startingLine endingLine commit { oid authoredDate } } }`,
  ).join("\n");
  return [
    `query ($owner: String!, $repo: String!, $sha: GitObjectID!${vars}) {`,
    "  repository(owner: $owner, name: $repo) {",
    "    object(oid: $sha) {",
    "      ... on Commit {",
    fields,
    "      }",
    "    }",
    "  }",
    "}",
  ].join("\n");
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parseRanges(value: unknown): Range[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.ranges)) return undefined;
  const out: Range[] = [];
  for (const r of value.ranges) {
    if (!isRecord(r) || !isRecord(r.commit)) continue;
    const { startingLine, endingLine } = r;
    const { oid, authoredDate } = r.commit;
    if (!Number.isSafeInteger(startingLine) || !Number.isSafeInteger(endingLine)) continue;
    if (typeof oid !== "string" || typeof authoredDate !== "string") continue;
    const date = new Date(authoredDate);
    if (Number.isNaN(date.getTime())) continue;
    out.push({ start: startingLine as number, end: endingLine as number, oid, date });
  }
  return out;
}

/** A controller that aborts after `ms`, or when any parent aborts; `clear()` drops the timer. */
function deadline(ms: number, parents: AbortSignal[]): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Blame deadline passed.")), ms);
  const signal = AbortSignal.any([controller.signal, ...parents]);
  return { signal, clear: () => clearTimeout(timer) };
}

async function queryBatch(
  deps: BlameDeps,
  ref: BlameRef,
  files: string[],
  signal: AbortSignal,
): Promise<Map<string, Range[]>> {
  const variables: Record<string, string> = { owner: ref.owner, repo: ref.repo, sha: ref.sha };
  files.forEach((f, i) => {
    variables[`p${i}`] = f;
  });
  const response = await deps.fetch(GRAPHQL_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${deps.token}`,
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": "link-necromancer-web",
    },
    body: JSON.stringify({ query: buildBlameQuery(files.length), variables }),
    signal,
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`GraphQL blame answered ${response.status}.`);
  }
  const body: unknown = await response.json();
  const data = isRecord(body) ? body.data : undefined;
  const repository = isRecord(data) ? data.repository : undefined;
  const object = isRecord(repository) ? repository.object : undefined;
  const found = new Map<string, Range[]>();
  if (!isRecord(object)) return found;
  files.forEach((f, i) => {
    const ranges = parseRanges(object[`f${i}`]);
    if (ranges !== undefined) found.set(f, ranges);
  });
  return found;
}

/** Blame for `paths` at `ref.sha`; never throws. */
export async function prefetchBlame(
  deps: BlameDeps,
  ref: BlameRef,
  paths: readonly string[],
  options: BlameOptions = {},
): Promise<PrefetchedBlame> {
  const batchSize = options.batchSize ?? BLAME_BATCH_SIZE;
  const concurrency = options.concurrency ?? BLAME_CONCURRENCY;
  const queryTimeoutMs = options.queryTimeoutMs ?? BLAME_QUERY_TIMEOUT_MS;
  const unique = [...new Set(paths)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += batchSize) batches.push(unique.slice(i, i + batchSize));

  const byFile = new Map<string, Range[]>();
  const overall = deadline(options.overallMs ?? BLAME_OVERALL_MS, options.signal ? [options.signal] : []);
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < batches.length && !overall.signal.aborted) {
      const files = batches[next++];
      const perQuery = deadline(queryTimeoutMs, [overall.signal]);
      try {
        const found = await queryBatch(deps, ref, files, perQuery.signal);
        if (perQuery.signal.aborted) continue;
        for (const [f, r] of found) byFile.set(f, r);
      } catch {
        // The batch's files stay without blame.
      } finally {
        perQuery.clear();
      }
    }
  };

  try {
    if (batches.length > 0) {
      await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
    }
  } finally {
    overall.clear();
  }

  const failedFiles = new Set(unique.filter((f) => !byFile.has(f)));
  const rangeAt = (file: string, line: number): Range | undefined =>
    byFile.get(file)?.find((r) => r.start <= line && line <= r.end);

  return {
    failedFiles,
    async getLinkedAt(file, line) {
      const r = rangeAt(file, line);
      return r === undefined ? null : new Date(r.date.getTime());
    },
    commitFor(file, line) {
      return rangeAt(file, line)?.oid;
    },
  };
}
