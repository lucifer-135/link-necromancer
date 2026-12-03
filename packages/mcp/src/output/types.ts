/**
 * Tool result payloads. Each type has a matching output schema in
 * `tools/schemas.ts`.
 */
import type { Evidence, ExecutionKind, FixSource, ReasonCode, Verdict } from "@link-necromancer/core/pure";
import type { UntrustedText } from "./untrusted.js";

export type { UntrustedText };

export type ArchiveHistory = "captured" | "never-captured";

/** The spam category of vampire/page-hijacked. */
export type HijackCategory = NonNullable<Evidence["hijack"]>["category"];

export interface EvidenceSummary {
  /** Fixed template per reason code (R2.4). */
  summary: string;
  httpStatus?: number;
  /** At most 10 hops. */
  redirectChain?: Array<{ url: string; status: number }>;
  dnsResult?: "resolved" | "nxdomain";
  /** ISO 8601. */
  rdapRegistrationDate?: string;
  ssrfRejected?: boolean;
  parkingNs?: boolean;
  pageSignatureMatch?: boolean;
  softProbeStatus?: number;
  softProbeSimilarity?: number;
  seance?: { drift: number; snapshotTimestamp: string; snapshotUrl: string };
  /** Set with page-hijacked: the spam category and up to five matched terms from core's fixed lists. */
  hijack?: { category: HijackCategory; terms: string[] };
}

export interface LinkReport {
  /** The caller's URL, re-serialized. */
  url: string;
  canonicalUrl: string;
  fragment?: string;
  verdict: Verdict;
  reasonCode: ReasonCode;
  /** Unchanged from core. */
  confidence: number;
  unverified: boolean;
  /** True for vampire, ghost and zombie. */
  dead: boolean;
  /** Set when the Wayback history check succeeded for a dead link. */
  archiveHistory?: ArchiveHistory;
  evidence: EvidenceSummary;
}

export interface FixReport {
  /** `unlink` when the source is `unlink`; `url` is then omitted. */
  action: "replace" | "unlink";
  url?: string;
  source: FixSource;
  confidence: number;
  autoApply: boolean;
  /** True for `snapshot-pin`. */
  archived: boolean;
  /** ISO 8601, from the 14-digit Wayback timestamp. */
  snapshotDate?: string;
}

export interface CheckLinkOutput {
  link: LinkReport;
  droppedUrls: number;
  truncated?: boolean;
}

export interface ResurrectLinkOutput {
  link: LinkReport;
  best: FixReport | null;
  alternatives: FixReport[];
  droppedUrls: number;
  truncated?: boolean;
}

export interface SeanceOutput {
  link: LinkReport;
  ran: boolean;
  reason?: "live-not-ok" | "no-capture";
  drift?: number;
  driftThreshold: number;
  drifted?: boolean;
  snapshotTimestamp?: string;
  snapshotUrl?: string;
  diff?: UntrustedText;
  truncated: boolean;
  droppedUrls: number;
}

export type SkipReason =
  | "outside-workspace"
  | "symlink"
  | "symlinked-directory"
  | "unsupported-type"
  | "too-large"
  | "binary"
  | "unreadable";

export interface ScanOccurrenceReport {
  /** POSIX, relative to the workspace root. */
  file: string;
  line: number;
  col: number;
}

export interface ScanFindingReport {
  canonicalUrl: string;
  fragment?: string;
  verdict: Verdict;
  reasonCode: ReasonCode;
  confidence: number;
  unverified: boolean;
  /** Execution kinds when people run or install what the link points at. */
  runsCode?: ExecutionKind[];
  /** `Runs code: <kinds>`, present exactly when `runsCode` is. */
  runsCodeLabel?: string;
  archiveHistory?: ArchiveHistory;
  summary: string;
  occurrenceCount: number;
  /** At most 5. */
  occurrences: ScanOccurrenceReport[];
}

export interface ScanPathOutput {
  path: string;
  changedSince?: string;
  filesScanned: number;
  uniqueUrls: number;
  counts: Record<Verdict, number>;
  skippedSeanceCount: number;
  /**
   * Files left out, by reason. `unsupported-type` counts only files the caller
   * named; files of a listed directory outside the scanned types are not counted.
   */
  skippedFiles: Partial<Record<SkipReason, number>>;
  findings: ScanFindingReport[];
  truncated: boolean;
  omittedFindings: number;
  droppedUrls: number;
}
