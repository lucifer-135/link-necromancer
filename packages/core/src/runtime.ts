/**
 * Per-call runtime dependencies and the check-call input types.
 *
 * Type-only module: it has no runtime code and no Node imports, so the
 * browser-safe entry can re-export it.
 */

import type { Cache } from "./cache/index.js";
import type { SchedulerLike } from "./check/ssrf.js";
import type { NecroConfig, SeanceConfig } from "./config.js";
import type { LockEntry } from "./lock/types.js";
import type { Finding } from "./types.js";

/** Read-only lookup into a parsed `links.lock`. Scans never iterate over it. */
export interface LockReference {
  get(canonicalUrl: string): LockEntry | undefined;
}

/** Runtime dependencies that can be overridden per call. Every field is optional. */
export interface Runtime {
  /** Defaults to a new InMemoryCache per call. */
  cache?: Cache;
  /**
   * Defaults to a new Scheduler built from the config's concurrency.
   * Any object with Scheduler's `run(host, fn)` works.
   */
  scheduler?: SchedulerLike;
  /** Propagated to every fetch; aborting it stops the call. */
  signal?: AbortSignal;
  /**
   * Absolute directory that `Occurrence.file` and line-filter keys are
   * relative to, and that the patcher may write inside. Default `process.cwd()`.
   */
  rootDir?: string;
  /**
   * Reads a file to scan. Surfaces that verify containment themselves pass
   * this so the check and the read use the same open. Default: `fs.readFile`.
   */
  readFile?(path: string): Promise<Buffer>;
  /** Called once for each finding as soon as it is decided. */
  onFinding?(finding: Finding): void;
  /** Maximum unique URLs a scan checks; URLs past the cap are not fetched. */
  maxUrls?: number;
  /** Fingerprints from `links.lock`, used for drift instead of a Wayback séance. */
  lockReference?: LockReference;
}

/** One URL to check, with the date it was first linked when known. */
export interface CheckTarget {
  /** May include a `#fragment`; the fragment check then runs. */
  url: string;
  linkedAt?: Date;
}

/** Options for checkUrl / checkUrls; the config keys that apply to a check. */
export interface CheckOptions {
  seance?: SeanceConfig;
  /** Per-request timeout in ms (never more than 10 000 at the HTTP client). */
  timeoutMs?: number;
  /** Wildcard patterns (`*` matches any run of characters); matching URLs are recorded as unknown/skipped. */
  ignoreUrls?: string[];
  /** Used when no `runtime.scheduler` is given. */
  concurrency?: NecroConfig["concurrency"];
}
