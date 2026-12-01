/**
 * Shared data model interfaces for Link Necromancer core.
 * These types are consumed by all surfaces (CLI, Action, web, MCP).
 */

import type { Verdict, ReasonCode } from "./verdicts.js";

// ── Byte-range helper ─────────────────────────────────────────────────────────

export interface PatchRange {
  /** Byte offset of the first character of the URL. */
  start: number;
  /** Byte offset one past the last character of the URL. */
  end: number;
}

// ── Occurrence kind ───────────────────────────────────────────────────────────

export type OccurrenceKind =
  | "inline-link" // Markdown [text](url)
  | "image" // Markdown ![alt](url)
  | "autolink" // Markdown <url>
  | "bare-url" // regex match in any text file
  | "html-href" // <a href>, <link href>
  | "html-src" // <img src>, <script src>, <source src>
  | "pkg-field"; // package.json homepage / repository.url / bugs.url / funding

// ── Occurrence ────────────────────────────────────────────────────────────────

export interface Occurrence {
  /** Parsed, percent-decoded URL (may differ from rawUrl for escaped/entity-encoded forms). */
  url: string;
  /** URL exactly as written in the source file. */
  rawUrl: string;
  /** Normalized, fragment-stripped form. */
  canonicalUrl: string;
  /** Fragment identifier, if present (without the leading `#`). */
  fragment: string | undefined;
  /** POSIX-relative path from scan root (forward slashes, no leading `./`). */
  file: string;
  line: number;
  col: number;
  /** Byte range of the URL itself. */
  byteRange: PatchRange;
  /**
   * Byte range of the full enclosing syntax node: whole [text](url) for Markdown;
   * full <a ...>...</a> for HTML <a> elements.
   */
  nodeRange: PatchRange;
  /**
   * For HTML <a> elements only: byte offset of the closing `>` of the opening tag.
   * Used by robust-links.ts to inject attributes inside the opening tag.
   * Undefined for all other node kinds.
   */
  openTagEnd?: number;
  kind: OccurrenceKind;
  linkText: string;
  /** From BlameProvider; undefined when unavailable. */
  linkedAt: Date | undefined;
}

// ── Evidence ──────────────────────────────────────────────────────────────────

export interface SeanceEvidence {
  /** CDX timestamp (YYYYMMDDHHmmss). */
  snapshotTimestamp: string;
  /** Full web.archive.org id_ URL. */
  snapshotUrl: string;
  /** 1 − Jaccard; 0 = identical, 1 = totally different. */
  drift: number;
  /** Main text extracted from the live page. */
  liveText: string;
  /** Main text extracted from the archived capture. */
  archiveText: string;
  /** Unified diff produced by the `diff` package. */
  wordDiff: string;
}

export interface Evidence {
  httpStatus?: number;
  redirectChain?: Array<{ url: string; status: number }>;
  dnsResult?: "resolved" | "nxdomain";
  rdapRegistrationDate?: Date;
  ssrfRejected?: boolean;
  seance?: SeanceEvidence;
  /** True when NS matched a known parking provider. */
  parkingNs?: boolean;
  /** True when body contained a parking signature. */
  pageSignatureMatch?: boolean;
  /** HTTP status of the soft-404 probe request. */
  softProbeStatus?: number;
  /** Jaccard similarity between page and probe. */
  softProbeSimilarity?: number;
}

// ── Verdict candidate ─────────────────────────────────────────────────────────

export interface VerdictCandidate {
  verdict: Verdict;
  reasonCode: ReasonCode;
  confidence: number;
}

// ── Fix types ─────────────────────────────────────────────────────────────────

export type FixSource =
  | "live-redirect" // 301/308 on same registrable domain — confidence 0.98
  | "archived-redirect" // CDX 3xx inspection — confidence 0.90
  | "github-rename" // repo rename/transfer — confidence 0.90
  | "github-move" // file moved to new path — confidence 0.75
  | "sitemap" // sitemap slug match — confidence 0.60–0.85
  | "snapshot-pin" // Wayback nearest 200 capture — confidence 0.90
  | "unlink"; // remove URL, keep link text (vampire fallback)

export interface FixCandidate {
  url: string;
  confidence: number;
  source: FixSource;
  autoApply: boolean;
  style?: "replace" | "annotate";
}

// ── Finding ───────────────────────────────────────────────────────────────────

export interface Finding {
  canonicalUrl: string;
  /** Key field: each distinct fragment gets its own Finding. */
  fragment: string | undefined;
  occurrences: Occurrence[];
  verdict: Verdict;
  reasonCode: ReasonCode;
  /** Confidence score in [0, 1]. */
  confidence: number;
  /** True for domain-reregistered with confidence 0.6. */
  unverified: boolean;
  evidence: Evidence;
  fixes: FixCandidate[];
  /**
   * All verdict candidates collected before precedence resolution (Step 10).
   * applySeance re-runs Step 10 over these when séance evidence updates the picture.
   */
  candidates: VerdictCandidate[];
  /**
   * True when the re-registration check fired (RDAP registrationDate > linkedAt).
   * Carried forward so applySeance can re-resolve domain-reregistered after drift is known.
   */
  reRegistrationSignal: boolean;
}

// ── Scan result ───────────────────────────────────────────────────────────────

export interface ScanResult {
  findings: Finding[];
  /** Links over seance.maxLinks budget. */
  skippedSeanceCount: number;
  durationMs: number;
}

// ── Séance result ─────────────────────────────────────────────────────────────

export interface SeanceResult {
  /** False when CDX returned no suitable capture. */
  ran: boolean;
  evidence?: SeanceEvidence;
}

// ── Patch summary ─────────────────────────────────────────────────────────────

export interface PatchSummary {
  /** Files that were actually modified. */
  patchedFiles: string[];
  /** Fixes below minConfidence or pointing at vampire domains. */
  skippedFixes: number;
}
