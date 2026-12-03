/**
 * Types shared by the resurrection sources.
 *
 * The sources never classify a URL themselves. They call `VerifyTarget`,
 * which defaults to the full classifier (`createTargetVerifier` in
 * src/check/index.ts).
 */

import type { Verdict, ReasonCode } from "../verdicts.js";
import type { FixCandidate, Finding } from "../types.js";
import type { HttpResponse, Ports, TreeEntry } from "../ports/index.js";
import type { SchedulerLike } from "../check/ssrf.js";

/** Result of checking one proposed replacement URL. */
export interface TargetCheck {
  verdict: Verdict;
  reasonCode: ReasonCode;
  /** URL of the final response after any redirects. */
  finalUrl: string;
  /** Every redirect hop that was followed, in order. */
  redirectChain: Array<{ url: string; status: number }>;
  /** Final response; undefined when no response was received. */
  response?: HttpResponse;
}

/** Classifies a candidate URL. Must route all HTTP through `guardedFetch`. */
export type VerifyTarget = (url: string) => Promise<TargetCheck>;

/**
 * Lookups shared across findings so that many dead links on one site or in
 * one repository fetch each resource once. Entries are promises, so a lookup
 * still in progress is shared too, and a failed lookup stays cached (as an
 * empty result or a rejected promise) instead of being retried.
 */
export interface ResurrectCache {
  /** Same-host page URLs from robots.txt and sitemap discovery, by URL origin. */
  sitemapPages: Map<string, Promise<string[]>>;
  /** Current location of a GitHub repository, by lowercased `owner/repo`. */
  repoRenames: Map<string, Promise<{ owner: string; repo: string }>>;
  /** GitHub repository trees, by lowercased `owner/repo` and ref. */
  repoTrees: Map<string, Promise<TreeEntry[]>>;
}

/** Optional per-call dependencies for `resurrect()`. */
export interface ResurrectOptions {
  /** Defaults to the full classifier (`createTargetVerifier`). */
  verifyTarget?: VerifyTarget;
  /** Defaults to a new `Scheduler` built from `config.concurrency`. */
  scheduler?: SchedulerLike;
  signal?: AbortSignal;
  /**
   * Pass the same object to every `resurrect()` call of a scan to share
   * lookups across findings. Defaults to a new cache for this call.
   */
  cache?: ResurrectCache;
  /**
   * When the link was added, for a finding without occurrences (for example
   * one URL checked on its own). Used wherever a snapshot is chosen by date
   * and to decide whether an RDAP registration is a takeover. Occurrence
   * dates win when the finding has occurrences.
   */
  linkedAt?: Date;
}

/** Everything a source needs; built once per `resurrect()` call. */
export interface ResurrectContext {
  finding: Finding;
  ports: Ports;
  fix: { minConfidence: number; pinDrift: boolean };
  scheduler: SchedulerLike;
  signal?: AbortSignal;
  /** Lookups shared across findings when the caller passed a cache. */
  cache: ResurrectCache;
  /** `ResurrectOptions.linkedAt`, applied only when the finding has no occurrences. */
  linkedAt?: Date;
  /** Registrable domains that verified as `vampire` during this call. */
  vampireDomains: Set<string>;
  /** Verifies a URL (cached per call); returns null when verification threw. */
  verify(url: string): Promise<TargetCheck | null>;
}

/** One stage of the pipeline. Returns null when it has nothing verified to offer. */
export type FixSourceFn = (ctx: ResurrectContext) => Promise<FixCandidate | null>;
