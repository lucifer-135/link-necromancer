/**
 * Types for `links.lock`, the committed record of external links.
 *
 * The lock never stores page text. The only page-derived strings are
 * `finalUrl` and `title`; the page content is kept only as a MinHash sketch.
 */

import type { ReasonCode, Verdict } from "../verdicts.js";

/** MinHash sketch of the 5-word shingles of a page's main text. */
export interface Fingerprint {
  algorithm: "minhash-v1";
  shingleSize: 5;
  hashes: 128;
  /** Number of distinct shingles; integer in 0..10_000_000. */
  shingleCount: number;
  /** Base64 of 128 big-endian uint32 (684 characters); '' iff shingleCount = 0. */
  sketch: string;
}

/** A Wayback capture; `timestamp` is a 14-digit CDX timestamp. */
export interface LockSnapshot {
  timestamp: string;
  url: string;
}

export interface LockEntry {
  /** ISO 8601 UTC with millisecond precision. */
  linkedAt: string | null;
  /** YYYY-MM-DD; null iff fingerprint is null. */
  recordedAt: string | null;
  finalUrl: string | null;
  title: string | null;
  fingerprint: Fingerprint | null;
  snapshot: LockSnapshot | null;
}

export interface LockFile {
  lockfileVersion: 1;
  links: Map<string, LockEntry>;
}

/** One fresh observation of a URL, produced by observePage. */
export interface LockObservation {
  canonicalUrl: string;
  linkedAt: Date | null;
  /**
   * Final 200, text/html or text/plain, and verified as the page the author
   * linked: verdict `alive` or `wanderer` (or, when the caller accepts it,
   * `zombie/content-drift`). Page fields are filled only when true.
   */
  ok: boolean;
  finalUrl: string | null;
  title: string | null;
  fingerprint: Fingerprint | null;
  snapshot: LockSnapshot | null | "not-queried";
  /** Verdict of the check behind this observation; absent when no check ran. */
  verdict?: Verdict;
  /** Reason code of that verdict. */
  reasonCode?: ReasonCode;
  /**
   * True when the page answered 200 with HTML or text but its verdict does
   * not show it is the page the author linked, so it was not recorded.
   */
  notVerified?: boolean;
}

export type LockProblem =
  | { kind: "missing"; canonicalUrl: string; occurrences: Array<{ file: string; line: number }> }
  | { kind: "unused"; canonicalUrl: string }
  | { kind: "not-canonical" };
