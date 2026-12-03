/**
 * @link-necromancer/core public API.
 *
 * Everything from the browser-safe entry (`@link-necromancer/core/pure`),
 * plus the Node parts: scan, checks, séance, resurrection, patching, report
 * formatters, caches, the scheduler, the SSRF guard and the production port
 * factories. Node-only repository helpers (git, file selection, createNodePorts)
 * are in `@link-necromancer/core/node`; mock ports in
 * `@link-necromancer/core/testing`.
 */

export * from "./pure.js";

// ── Scan and checks ──────────────────────────────────────────────────────────
export { scan } from "./scan.js";
export { checkUrl, checkUrls, createTargetVerifier, RDAP_CONCURRENCY } from "./check/index.js";
export { observePage, type ObserveOptions, type ObserveRuntime } from "./lock/observe.js";
export { extractUrls, extractUrlsWithSkipped, toPosixPath, type ExtractionResult } from "./extract/index.js";
export { normalizeUrl, extractFragment } from "./normalize/index.js";
export { registrableDomain, icannRegistrableDomain, urlRegistrableDomain } from "./domain.js";

// ── Séance ───────────────────────────────────────────────────────────────────
export { runSeance, sanitizeTitle, type RunSeanceOptions, type SeanceRuntime } from "./seance/index.js";
export { extractMainText } from "./seance/readability.js";
export { shingleJaccard } from "./seance/shingle.js";

// ── Resurrection and patching ────────────────────────────────────────────────
export {
  resurrect,
  createResurrectCache,
  type ResurrectOptions,
  type ResurrectCache,
  type TargetCheck,
  type VerifyTarget,
} from "./resurrect/index.js";
export {
  applyFixes,
  applyPatch,
  patchFile,
  planFileEdits,
  nodeFileIo,
  type PatchIo,
  type PatchFileResult,
  type PlannedEdit,
} from "./patch/index.js";

// ── Reports ──────────────────────────────────────────────────────────────────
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

// ── Runtime: caches, scheduler, SSRF guard ───────────────────────────────────
export { InMemoryCache, DiskCache, DEFAULT_DISK_CACHE_DIR, CACHE_TTL_MS, cacheKeys, isCacheable } from "./cache/index.js";
export type { DiskCacheFs, DiskCacheOptions } from "./cache/index.js";
export { Scheduler, type SchedulerOptions } from "./scheduler/index.js";
export {
  guardedFetch,
  checkIp,
  isReservedName,
  SsrfError,
  TooManyRedirectsError,
  type SchedulerLike,
  type SsrfErrorCode,
  type GuardedFetchOptions,
  type GuardedFetchResult,
} from "./check/ssrf.js";

// ── Production ports ─────────────────────────────────────────────────────────
export { RateLimitedError } from "./ports/index.js";
export {
  createHttpClient,
  setApprovedIps,
  type HttpClientImplOptions,
  type DiscardingHttpClient,
  type DiscardableHttpResponse,
} from "./ports/http-impl.js";
export { createDnsResolver, type DnsResolverImplOptions, type ResolverLike } from "./ports/dns-impl.js";
export { createRdapClient, type RdapClientImplOptions } from "./ports/rdap-impl.js";
export { createWaybackClient, type WaybackClientImplOptions } from "./ports/wayback-impl.js";
export { createGitHubClient, type GitHubClientImplOptions } from "./ports/github-impl.js";
