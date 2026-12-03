/**
 * @link-necromancer/core/pure: the browser-safe part of core.
 *
 * Nothing reachable from this entry imports a Node built-in or uses Buffer
 * (tests/pure-entry.test.ts walks the imports to keep it that way), so the
 * web app can run it in the browser: the types, the verdict order, config
 * defaults, `applySeance`, the `links.lock` reader and writer, the
 * runs-code detector and the wildcard matcher.
 */

// ── Types ────────────────────────────────────────────────────────────────────
export type { Verdict, ReasonCode, SarifLevel } from "./verdicts.js";
export type {
  PatchRange,
  OccurrenceKind,
  Occurrence,
  SeanceEvidence,
  ReferenceEvidence,
  Evidence,
  VerdictCandidate,
  FixSource,
  FixCandidate,
  Finding,
  ScanResult,
  SeanceResult,
  PatchSummary,
  AppliedFix,
} from "./types.js";
export type { NecroConfig, ResolvedNecroConfig, SeanceConfig, FixConfig, ReportFormat } from "./config.js";
export type { Runtime, CheckTarget, CheckOptions, LockReference } from "./runtime.js";
export type { Cache } from "./cache/index.js";
export type {
  Ports,
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  DnsResolver,
  DnsResult,
  RdapClient,
  RdapResult,
  WaybackClient,
  CdxQueryOptions,
  CdxCapture,
  CaptureResponse,
  GitHubClient,
  BlameRange,
  TreeEntry,
  BlameProvider,
} from "./ports/index.js";
export type { GitHubOwnerStatus } from "./ports/github.js";

// ── Verdicts ─────────────────────────────────────────────────────────────────
export {
  VERDICT_PRECEDENCE,
  VERDICT_SARIF_LEVEL,
  REASON_CODE_VERDICT,
  VAMPIRE_REASON_ORDER,
  NAMESPACE_AVAILABLE_CONFIDENCE,
  compareVerdicts,
} from "./verdicts.js";
export { REASON_PRIORITY, compareCandidates, resolveCandidates } from "./check/precedence.js";

// ── Config ───────────────────────────────────────────────────────────────────
export {
  DEFAULT_NECRO_CONFIG,
  CONFIG_LIMITS,
  NecroError,
  resolveConfig,
  validateConfig,
  ignoreMatcher,
} from "./config.js";
export { compileWildcard, matchesWildcard, type WildcardMatcher } from "./wildcard.js";

// ── Séance ───────────────────────────────────────────────────────────────────
export { applySeance } from "./seance/apply.js";
export { allocateSeanceBudget, type SeanceBudgetItem, type SeanceAllocation } from "./seance/budget.js";
export { NO_HISTORY_SENTENCE } from "./history.js";

// ── links.lock ───────────────────────────────────────────────────────────────
export type { Fingerprint, LockSnapshot, LockEntry, LockFile, LockObservation, LockProblem } from "./lock/types.js";
export { LockError } from "./lock/error.js";
export { LOCK_LIMITS, parseLock, isCanonical } from "./lock/validate.js";
export { serializeLock, compareCodeUnits } from "./lock/serialize.js";
export { mergeLock, updateLock } from "./lock/merge.js";
export { checkLock } from "./lock/check.js";
export { SKETCH_HASHES, sketchText, estimateJaccard, encodeSketch, decodeSketch } from "./lock/minhash.js";
export { cleanObservation, cleanFinalUrl, cleanLockTitle, lockKeyProblem } from "./lock/clean.js";
export { createLockReference } from "./lock/reference.js";

// ── Report order and wording ─────────────────────────────────────────────────
export { byRunsCodeThenPrecedence, sortFindings, runsCodeOf, runsCode } from "./report/order.js";
export { runsCodeLabel, namespaceSentence, driftSource, historySentence, findingNotes } from "./report/summary.js";
export { isDead, type ArchiveHistory } from "./check/history-check.js";

// ── Links that run code ──────────────────────────────────────────────────────
export type { ExecutionKind, CodeRunContext, CodeRunMatch } from "./exec/types.js";
export { findCodeRuns, isShellInfoString } from "./exec/shell.js";
export { findWorkflowUses, repoUrlOfUses } from "./exec/workflow.js";
export { GITHUB_ROUTE_NAMES, githubOwnerOf, isOwnerName, isValidOwner } from "./exec/github-owner.js";
