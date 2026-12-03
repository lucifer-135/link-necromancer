/**
 * The census run (R11.3–R11.8).
 *
 * Each repository is cloned, its files are listed by a plain directory walk
 * (git is never run inside the clone), at most `maxFiles` files of at most
 * 1 MiB are read, and up to 100 unique canonical URLs, picked by the hash
 * rule, are checked with core `checkUrls`. The clone is then deleted and the
 * result is written atomically to `.census/results/`.
 *
 * A few repositories are worked on at once. They all share one Scheduler, so
 * the global and per-host limits hold across repositories; Wayback requests
 * also go through the process-wide Wayback slot that every Scheduler shares.
 *
 * Stopping: when `signal` aborts, running clones are killed, nothing is
 * stored for repositories that were not finished, and their clones are
 * removed. A later run with the same input digest and engine version skips
 * every repository already stored.
 *
 * The repository's own `necromancer.config.json` is never read: the config
 * is fixed here. Shallow clones have no history, so every `linkedAt` is null
 * and neither séance drift nor re-registration runs; `seance.enabled` stays
 * true only for the History_Check of dead links.
 *
 * Nothing in this module prints. Progress is reported as counts only.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  checkUrls,
  extractUrlsWithSkipped,
  githubOwnerOf,
  isNeverChecked,
  type BlameProvider,
  type ExecutionKind,
  type Finding,
  type NecroConfig,
  type Ports,
  type SchedulerLike,
} from "@link-necromancer/core";
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE, MAX_FILE_BYTES, readContained, selectFiles } from "@link-necromancer/core/node";
import { OWNER_LOOKUP_REASONS, type RepoResult } from "./aggregate.js";
import { CloneError, cloneRepo, type ExecFileFn } from "./clone.js";
import { inputDigest, type CensusInput } from "./input.js";
import { MAX_URLS_PER_REPO, sampleUrls } from "./sample.js";
import { loadResults, removeTemporaryFiles, saveResult } from "./state.js";

/** Files read per repository (R11.7). */
export const MAX_FILES_PER_REPO = 2000;
/** Repositories worked on at the same time. */
export const DEFAULT_REPO_CONCURRENCY = 3;
/** Most repositories `concurrency` may ask for. */
export const MAX_REPO_CONCURRENCY = 8;

/** The fixed census config. No repository config is read (R11.3). */
export const CENSUS_CONFIG: Readonly<NecroConfig> = Object.freeze({
  ignoreUrls: [],
  seance: { enabled: true, maxLinks: MAX_URLS_PER_REPO },
  timeoutMs: 10_000,
});

const NO_BLAME: BlameProvider = { getLinkedAt: async () => null };

export interface CensusProgress {
  /** Repositories with a stored result, including ones from earlier runs. */
  done: number;
  total: number;
  failed: number;
  /** Links checked across every stored result. */
  linksChecked: number;
}

export interface CensusRunSummary extends CensusProgress {
  /** True when the signal stopped the run before every repository was done. */
  stopped: boolean;
}

export interface CensusRunOptions {
  input: CensusInput;
  engine: string;
  /** The `.census/` folder: results and clones. */
  stateDir: string;
  ports: Ports;
  /** Shared by every repository in the run. */
  scheduler: SchedulerLike;
  /** Repositories at once; default 3. */
  concurrency?: number;
  signal?: AbortSignal;
  /** Called once after each repository is stored. */
  onProgress?: (progress: CensusProgress) => void;
  /** Clone base; tests pass a `file://` URL. */
  base?: string;
  execFile?: ExecFileFn;
  gitPath?: string | null;
  cloneTimeoutMs?: number;
  maxFiles?: number;
}

/** One progress line: counts only, never a repository or link name. */
export function formatProgress(p: CensusProgress): string {
  const links = `${p.linksChecked} ${p.linksChecked === 1 ? "link" : "links"} checked`;
  return `${p.done}/${p.total} done, ${links}${p.failed > 0 ? `, ${p.failed} failed` : ""}`;
}

/** Runs-code kinds per canonical URL, over the occurrences found. */
type UrlTable = Map<string, Set<ExecutionKind>>;

async function collectUrls(root: string, maxFiles: number): Promise<UrlTable> {
  const files = await selectFiles(root, [], { include: DEFAULT_INCLUDE, exclude: DEFAULT_EXCLUDE }, null, {
    maxBytes: MAX_FILE_BYTES,
  });
  const table: UrlTable = new Map();
  for (const file of files.slice(0, maxFiles)) {
    const read = await readContained(root, file, { maxBytes: MAX_FILE_BYTES });
    if (read.status !== "ok") continue;
    const { occurrences } = await extractUrlsWithSkipped(read.content, file, NO_BLAME, CENSUS_CONFIG);
    for (const o of occurrences) {
      if (isNeverChecked(o.canonicalUrl)) continue;
      let kinds = table.get(o.canonicalUrl);
      if (!kinds) {
        kinds = new Set();
        table.set(o.canonicalUrl, kinds);
      }
      if (o.execution !== undefined) kinds.add(o.execution);
    }
  }
  return table;
}

/** Thrown when the signal stopped a repository before it was finished. */
class Stopped extends Error {
  constructor() {
    super("census stopped");
    this.name = "Stopped";
  }
}

/**
 * The repository's ports with the GitHub owner lookup watched: every owner
 * whose lookup did not answer `exists` or `missing` (rate limit, 5xx,
 * network failure, or a throw) is added to `failed`, lower-cased. Core gives
 * such a link no mark of its own, so this is how the census tells it apart
 * from a link whose owner still exists. The client's own methods are copied
 * (core's clients are plain objects); only `ownerStatus` is replaced.
 */
function watchOwnerLookups(ports: Ports, failed: Set<string>): Ports {
  const github = ports.github;
  return {
    ...ports,
    github: {
      ...github,
      ownerStatus: async (owner) => {
        try {
          const status = await github.ownerStatus(owner);
          if (status !== "exists" && status !== "missing") failed.add(owner.toLowerCase());
          return status;
        } catch (err) {
          failed.add(owner.toLowerCase());
          throw err;
        }
      },
    },
  };
}

/** True when a failed owner lookup left this finding without a `namespace-available` decision. */
function ownerLookupFailed(f: Finding, failedOwners: ReadonlySet<string>): boolean {
  if (!OWNER_LOOKUP_REASONS.has(f.reasonCode)) return false;
  if (f.evidence.httpStatus !== 404 && f.evidence.httpStatus !== 410) return false;
  const owner = githubOwnerOf(f.canonicalUrl)?.toLowerCase();
  return owner !== undefined && failedOwners.has(owner);
}

/** Checks the links of one cloned repository. Throws `Stopped` when aborted. */
async function scanClone(slug: string, root: string, opts: CensusRunOptions): Promise<RepoResult> {
  const table = await collectUrls(root, opts.maxFiles ?? MAX_FILES_PER_REPO);
  if (opts.signal?.aborted) throw new Stopped();
  const sample = sampleUrls(slug, [...table.keys()], MAX_URLS_PER_REPO);
  const failedOwners = new Set<string>();
  const findings = await checkUrls(
    sample.map((url) => ({ url })),
    { seance: CENSUS_CONFIG.seance!, timeoutMs: CENSUS_CONFIG.timeoutMs!, ignoreUrls: [] },
    watchOwnerLookups(opts.ports, failedOwners),
    { scheduler: opts.scheduler, ...(opts.signal ? { signal: opts.signal } : {}) },
  );
  // Findings decided after an abort say "timeout"; they are not results.
  if (opts.signal?.aborted) throw new Stopped();
  return {
    slug,
    status: "ok",
    uniqueUrls: table.size,
    checked: findings.length,
    findings: findings.map((f, i) => {
      const url = sample[i]!;
      const history = f.evidence.archiveHistory;
      return {
        verdict: f.verdict,
        reasonCode: f.reasonCode,
        runsCode: [...(table.get(url) ?? [])].sort(),
        ...(history !== undefined ? { archiveHistory: history } : {}),
        ...(ownerLookupFailed(f, failedOwners) ? { ownerLookupFailed: true as const } : {}),
        canonicalUrl: url,
      };
    }),
  };
}

function failedResult(slug: string, failure: "clone" | "timeout" | "scan"): RepoResult {
  return { slug, status: "failed", failure, uniqueUrls: 0, checked: 0, findings: [] };
}

function cloneDirName(slug: string): string {
  return createHash("sha256").update(slug, "utf8").digest("hex").slice(0, 16);
}

/** Clone, scan, delete. Returns the result to store, or throws `Stopped`. */
async function censusOne(slug: string, clones: string, opts: CensusRunOptions): Promise<RepoResult> {
  const dest = join(clones, cloneDirName(slug));
  await rm(dest, { recursive: true, force: true });
  try {
    try {
      await cloneRepo(slug, dest, {
        ...(opts.base !== undefined ? { base: opts.base } : {}),
        ...(opts.execFile ? { execFile: opts.execFile } : {}),
        ...(opts.gitPath !== undefined ? { gitPath: opts.gitPath } : {}),
        ...(opts.cloneTimeoutMs !== undefined ? { timeoutMs: opts.cloneTimeoutMs } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (err) {
      if (opts.signal?.aborted) throw new Stopped();
      if (err instanceof CloneError) {
        // A missing git is not the repository's fault; stop the run.
        if (err.kind === "no-git") throw err;
        return failedResult(slug, err.failure);
      }
      return failedResult(slug, "clone");
    }
    try {
      return await scanClone(slug, dest, opts);
    } catch (err) {
      if (err instanceof Stopped || opts.signal?.aborted) throw new Stopped();
      return failedResult(slug, "scan");
    }
  } finally {
    await rm(dest, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Removes clone folders left by a run that was killed outright. */
async function removeStaleClones(clones: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(clones);
  } catch {
    return;
  }
  await Promise.all(names.map((n) => rm(join(clones, n), { recursive: true, force: true, maxRetries: 3 })));
}

export async function runCensus(opts: CensusRunOptions): Promise<CensusRunSummary> {
  const { input, engine, stateDir, signal } = opts;
  const digest = inputDigest(input);
  const clones = join(stateDir, "clones");
  await mkdir(stateDir, { recursive: true });
  await removeTemporaryFiles(stateDir);
  await removeStaleClones(clones);

  const stored = loadResults(stateDir, digest, engine, input.repos);
  const doneSet = new Set(stored.map((r) => r.slug));
  const progress: CensusProgress = {
    done: stored.length,
    total: input.repos.length,
    failed: stored.filter((r) => r.status === "failed").length,
    linksChecked: stored.reduce((n, r) => n + r.checked, 0),
  };
  const queue = input.repos.filter((s) => !doneSet.has(s));
  const width = Math.min(
    MAX_REPO_CONCURRENCY,
    Math.max(1, Math.floor(opts.concurrency ?? DEFAULT_REPO_CONCURRENCY)),
  );

  let fatal: unknown;
  const worker = async (): Promise<void> => {
    while (queue.length > 0 && !signal?.aborted && fatal === undefined) {
      const slug = queue.shift()!;
      let result: RepoResult;
      try {
        result = await censusOne(slug, clones, opts);
      } catch (err) {
        if (err instanceof Stopped) return;
        fatal ??= err;
        return;
      }
      if (signal?.aborted) return;
      await saveResult(stateDir, digest, engine, result);
      progress.done++;
      progress.linksChecked += result.checked;
      if (result.status === "failed") progress.failed++;
      try {
        opts.onProgress?.({ ...progress });
      } catch {
        // A failing callback must not stop the run.
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  await removeStaleClones(clones);
  if (fatal !== undefined) throw fatal;
  return { ...progress, stopped: progress.done < progress.total };
}
