/**
 * Shared data model interfaces for Link Necromancer core.
 * These types are consumed by all surfaces (CLI, Action, web, MCP).
 */

import type { Verdict, ReasonCode } from "./verdicts.js";
import type { ExecutionKind } from "./exec/types.js";

export interface PatchRange {
  /** Byte offset of the first character of the URL. */
  start: number;
  /** Byte offset one past the last character of the URL. */
  end: number;
}

export type OccurrenceKind =
  | "inline-link" // Markdown [text](url)
  | "image" // Markdown ![alt](url)
  | "autolink" // Markdown <url>
  | "bare-url" // regex match in any text file
  | "html-href" // <a href>, <link href>
  | "html-src" // <img src>, <script src>, <source src>
  | "pkg-field" // package.json homepage / repository.url / bugs.url / funding
  | "code-command" // URL in a shell command that runs or installs code (code block or inline code)
  | "workflow-uses"; // GitHub Actions `uses:` in .github/workflows/*.{yml,yaml}

export interface Occurrence {
  /**
   * URL as parsed from the source syntax: Markdown backslash escapes and HTML
   * character references are resolved, so it may differ from rawUrl.
   * Percent-encoding is never decoded; it is kept exactly as written.
   */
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
  /**
   * Set when people execute or install what the URL points at (a `curl | sh`
   * command, `git clone`, a package install, `<script src>`, a workflow
   * `uses:`). Undefined for ordinary links. Such occurrences are never auto-fixed.
   */
  execution?: ExecutionKind;
}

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
  /** Title of the live page: sanitised, at most 300 characters; null when it has none. */
  liveTitle?: string | null;
  /** Title of the archived capture: sanitised, at most 300 characters; null when it has none. */
  archiveTitle?: string | null;
}

/** Drift measured against the `links.lock` fingerprint instead of a Wayback capture. */
export interface ReferenceEvidence {
  source: "links.lock";
  /** YYYY-MM-DD the fingerprint was recorded. */
  recordedAt: string;
  /** 1 − estimated Jaccard between the live page and the fingerprint. */
  drift: number;
  /** Title stored in the lock entry. */
  titleThen: string | null;
  /** Title of the live page. */
  titleNow: string | null;
}

export interface Evidence {
  httpStatus?: number;
  redirectChain?: Array<{ url: string; status: number }>;
  /**
   * Set whenever there was a redirect: the last URL that answered, with any
   * user name and password removed. `redirectChain` lists only the URLs that
   * redirected; this says where the chain ended.
   */
  finalUrl?: string;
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
  /** Set with vampire/namespace-available: the GitHub owner name no longer exists. */
  githubOwner?: { name: string; status: "missing" };
  /**
   * Wayback history check for a dead link: `captured` when any capture exists,
   * `never-captured` when the query returned none. Unset when the check did
   * not run or failed.
   */
  archiveHistory?: "captured" | "never-captured";
  /** Drift against `links.lock`, when the lock had a fingerprint for this URL. */
  reference?: ReferenceEvidence;
  /** Set with vampire/page-hijacked: the spam category the live page now shows. */
  hijack?: HijackEvidence;
}

/** Spam categories of vampire/page-hijacked (see seance/hijack.ts). */
export type HijackCategory = "gambling" | "adult" | "pharmacy" | "payday-loans";

/** What `Evidence.hijack` holds for vampire/page-hijacked. */
export interface HijackEvidence {
  category: HijackCategory;
  /** Matched terms from SPAM_TERMS in seance/hijack.ts, most frequent first, at most five. */
  terms: string[];
}

export interface VerdictCandidate {
  verdict: Verdict;
  reasonCode: ReasonCode;
  confidence: number;
}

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
  /**
   * Sorted, unique execution kinds across the occurrences; empty or absent
   * when no occurrence runs code. Formatters list these findings first.
   */
  runsCode?: ExecutionKind[];
}

export interface ScanResult {
  findings: Finding[];
  /** Links over seance.maxLinks budget. */
  skippedSeanceCount: number;
  durationMs: number;
}

/** Why a séance or a then-recall did not run. */
export type SeanceNotRunReason =
  /** The archive failed: the CDX query or every tried capture fetch errored, or it rate limited the call. */
  | "archive-unavailable"
  /** The archive answered but had no usable 200 HTML capture near the date. */
  | "no-capture"
  /** The live page or every usable capture had too little main text. */
  | "page-too-short"
  /** Séance is turned off in the config. */
  | "disabled";

export interface SeanceResult {
  /** False when the séance did not compare two pages. */
  ran: boolean;
  evidence?: SeanceEvidence;
  /**
   * Set only when `ran` is false and the cause is one of the listed reasons.
   * Absent for other causes (aborted, invalid date, live page not a 200 HTML
   * page, over budget). Never affects the verdict.
   */
  reason?: SeanceNotRunReason;
}

/**
 * What the page said around the date it was linked, for pages that no longer
 * answer 200 (web-graveyard core change 5). `archiveText` is plain main
 * text, never HTML. `reason` is as in `SeanceResult`; "page-too-short"
 * means every usable capture had no main text.
 */
export type ThenRecall =
  | { ran: false; reason?: SeanceNotRunReason }
  | { ran: true; snapshotTimestamp: string; snapshotUrl: string; archiveText: string };

export interface PatchSummary {
  /** Files that were actually modified. */
  patchedFiles: string[];
  /** Fixes below minConfidence or pointing at vampire domains. */
  skippedFixes: number;
  /** One entry per URL replacement written (or, in a dry run, that would be). */
  applied?: AppliedFix[];
}

/** A fix the patcher applied to one occurrence. */
export interface AppliedFix {
  /** POSIX-relative path from the scan root. */
  file: string;
  line: number;
  oldUrl: string;
  newUrl: string;
  source: FixSource;
  confidence: number;
  verdict: Verdict;
  reasonCode: ReasonCode;
}
