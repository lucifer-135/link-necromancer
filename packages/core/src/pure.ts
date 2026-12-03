/**
 * @link-necromancer/core/pure: the browser-safe part of core.
 *
 * Nothing reachable from this entry imports a Node built-in or uses Buffer
 * (tests/pure-entry.test.ts walks the imports to keep it that way), so the
 * web app can run it in the browser: the types, the verdict order, config
 * defaults, `applySeance`, the `links.lock` reader and writer, the
 * runs-code detector, the wildcard matcher, the report formatters
 * (`formatReport` takes `Map<string, Uint8Array>`), `isScannableFile` and
 * `isReservedName`.
 */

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
  SeanceNotRunReason,
  ThenRecall,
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

export {
  VERDICT_PRECEDENCE,
  VERDICT_SARIF_LEVEL,
  REASON_CODE_VERDICT,
  VAMPIRE_REASON_ORDER,
  NAMESPACE_AVAILABLE_CONFIDENCE,
  compareVerdicts,
} from "./verdicts.js";
export { REASON_PRIORITY, compareCandidates, resolveCandidates } from "./check/precedence.js";

export {
  DEFAULT_NECRO_CONFIG,
  CONFIG_LIMITS,
  NecroError,
  resolveConfig,
  validateConfig,
  ignoreMatcher,
} from "./config.js";
export { compileWildcard, matchesWildcard, type WildcardMatcher } from "./wildcard.js";

export { applySeance } from "./seance/apply.js";
export { allocateSeanceBudget, type SeanceBudgetItem, type SeanceAllocation } from "./seance/budget.js";
export { NO_HISTORY_SENTENCE } from "./history.js";

export type { Fingerprint, LockSnapshot, LockEntry, LockFile, LockObservation, LockProblem } from "./lock/types.js";
export { LockError } from "./lock/error.js";
export { LOCK_LIMITS, parseLock, isCanonical } from "./lock/validate.js";
export { serializeLock, compareCodeUnits } from "./lock/serialize.js";
export { mergeLock, updateLock } from "./lock/merge.js";
export { checkLock } from "./lock/check.js";
export { SKETCH_HASHES, sketchText, estimateJaccard, encodeSketch, decodeSketch } from "./lock/minhash.js";
export { cleanObservation, cleanFinalUrl, cleanLockTitle, lockKeyProblem } from "./lock/clean.js";
export { createLockReference } from "./lock/reference.js";

export {
  formatReport,
  formatJson,
  formatSarif,
  formatMarkdown,
  formatPatch,
  shouldFail,
  ruleIdFor,
  SARIF_SCHEMA,
  toJsonFinding,
  type JsonFinding,
  type JsonOccurrence,
} from "./report/index.js";

export { isScannableFile } from "./scannable.js";
export { isReservedName } from "./check/reserved.js";

export { byRunsCodeThenPrecedence, sortFindings, runsCodeOf, runsCode } from "./report/order.js";
export { runsCodeLabel, namespaceSentence, driftSource, historySentence, findingNotes } from "./report/summary.js";
export { isDead, type ArchiveHistory } from "./check/history-check.js";

export type { ExecutionKind, CodeRunContext, CodeRunMatch } from "./exec/types.js";
export { findCodeRuns, isShellInfoString } from "./exec/shell.js";
export { findWorkflowUses, repoUrlOfUses } from "./exec/workflow.js";
export { GITHUB_ROUTE_NAMES, githubOwnerOf, isOwnerName, isValidOwner } from "./exec/github-owner.js";
