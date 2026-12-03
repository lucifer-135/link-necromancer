/**
 * The classifier: Steps 1–10 of the classification pipeline, and the
 * `checkUrls` / `checkUrl` entry points.
 *
 * Work is shared within one call (one `checkUrls` batch, one `scan`, one
 * `resurrect` verifier):
 *
 * - one page check (DNS, HTTP with redirects, soft-404 probe, parked check)
 *   per canonical URL, however many fragments or occurrences point at it;
 * - one DNS answer per hostname and one NS answer per domain;
 * - one RDAP lookup per ICANN registrable domain, at most
 *   `RDAP_CONCURRENCY` at a time;
 * - one séance per canonical URL.
 *
 * Page checks are also stored in `Runtime.cache` under `http:<canonicalUrl>`
 * (24 h) together with the body of a final 200 HTML page, unless the outcome
 * was `unknown` (a bot wall or timeout says nothing lasting).
 *
 * Nothing here throws for network problems: every failure becomes a verdict
 * candidate, and an unexpected error in one URL gives that URL
 * `unknown/skipped`. Bot-wall signals (403, 429, 999, 5xx, timeout) only ever
 * produce `unknown` candidates.
 */

import { CACHE_TTL_MS, cacheKeys, isCacheable, InMemoryCache, type Cache } from "../cache/index.js";
import { ignoreMatcher, resolveConfig, validateConfig, type NecroConfig, type ResolvedNecroConfig } from "../config.js";
import { estimateJaccard, sketchText } from "../lock/minhash.js";
import type { LockEntry } from "../lock/types.js";
import { extractFragment, normalizeUrl } from "../normalize/index.js";
import type { DnsResolver, DnsResult } from "../ports/dns.js";
import type { HttpResponse } from "../ports/http.js";
import type { Ports } from "../ports/index.js";
import type { RdapClient, RdapResult } from "../ports/rdap.js";
import type { CheckOptions, CheckTarget, Runtime } from "../runtime.js";
import { Scheduler } from "../scheduler/index.js";
import { Semaphore } from "../scheduler/semaphore.js";
import { applySeance } from "../seance/apply.js";
import { runSeance, sanitizeTitle } from "../seance/index.js";
import { documentTitle, extractMainText, parseDocument } from "../seance/readability.js";
import type { TargetCheck, VerifyTarget } from "../resurrect/types.js";
import type {
  Evidence,
  Finding,
  Occurrence,
  ReferenceEvidence,
  SeanceEvidence,
  SeanceResult,
  VerdictCandidate,
} from "../types.js";
import { checkDns } from "./dns-rdap.js";
import { checkFragment, indexAnchors, type AnchorIndex } from "./fragment.js";
import { DEFAULT_USER_AGENT, httpCheck, type RedirectHop } from "./http-check.js";
import { checkParked } from "./parked.js";
import { resolveCandidates } from "./precedence.js";
import { checkReRegistration, earliestLinkedAt } from "./re-registration.js";
import { checkSoft404 } from "./soft-404.js";
import { checkHistory, isDead, withHistory } from "./history-check.js";
import { isReservedName, schedulerKey, type SchedulerLike } from "./ssrf.js";
import { githubOwnerOf } from "../exec/github-owner.js";
import type { GitHubOwnerStatus } from "../ports/github.js";
import { NAMESPACE_AVAILABLE_CONFIDENCE } from "../verdicts.js";

/** Parallel RDAP lookups allowed in one call. */
export const RDAP_CONCURRENCY = 4;

const SKIPPED: VerdictCandidate = { verdict: "unknown", reasonCode: "skipped", confidence: 0 };
const TIMEOUT: VerdictCandidate = { verdict: "unknown", reasonCode: "timeout", confidence: 0 };

// ── Page check (Steps 1–7, per canonical URL) ────────────────────────────────

/** Result of Steps 1–7 for one canonical URL; shared by all its findings. */
export interface PageCheck {
  candidates: VerdictCandidate[];
  evidence: Evidence;
  /** URL of the last hop that answered; the canonical URL when none did. */
  finalUrl: string;
  redirectChain: RedirectHop[];
  /** Final-hop status; undefined when no response was received. */
  status: number | undefined;
  headers: Record<string, string> | undefined;
  /** Body of a final 200 HTML page; undefined otherwise. */
  html: string | undefined;
  /** True when Step 7 ran: a final 200 HTML page not reached by a hostile redirect. */
  pageChecks: boolean;
  /** True when DNS resolved the host to public addresses. */
  resolved: boolean;
}

const CACHE_VERSION = 1;

interface CachedPage {
  version: number;
  page: PageCheck;
}

function isCachedPage(value: unknown): value is CachedPage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<CachedPage>;
  if (v.version !== CACHE_VERSION || typeof v.page !== "object" || v.page === null) return false;
  const p = v.page as Partial<PageCheck>;
  return (
    Array.isArray(p.candidates) &&
    typeof p.evidence === "object" &&
    p.evidence !== null &&
    typeof p.finalUrl === "string" &&
    Array.isArray(p.redirectChain) &&
    typeof p.pageChecks === "boolean" &&
    typeof p.resolved === "boolean"
  );
}

/**
 * The page check an earlier check stored in `cache` for `canonicalUrl`
 * (with the body of a final 200 HTML page), or undefined when there is none.
 * Lets `observePage` reuse what `checkUrls` fetched instead of fetching again.
 */
export async function cachedPageCheck(cache: Cache, canonicalUrl: string): Promise<PageCheck | undefined> {
  try {
    const hit = await cache.get<unknown>(cacheKeys.http(canonicalUrl));
    return isCachedPage(hit) ? hit.page : undefined;
  } catch {
    return undefined;
  }
}

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return undefined;
}

/** True for an HTML content type, or, without one, a body that looks like HTML. */
function isHtml(headers: Record<string, string> | undefined, body: string): boolean {
  const type = header(headers, "content-type");
  if (type !== undefined && type.trim() !== "") return /\btext\/html\b|\bapplication\/xhtml\+xml\b/i.test(type);
  return /<(?:!doctype\s+html|html|head|body)[\s>]/i.test(body.slice(0, 2048));
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function skippedPage(url: string, evidence: Evidence = {}): PageCheck {
  return {
    candidates: [{ ...SKIPPED }],
    evidence,
    finalUrl: url,
    redirectChain: [],
    status: undefined,
    headers: undefined,
    html: undefined,
    pageChecks: false,
    resolved: false,
  };
}

// ── Shared lookups ───────────────────────────────────────────────────────────

function memoize<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let pending = map.get(key);
  if (!pending) {
    pending = load();
    map.set(key, pending);
  }
  return pending;
}

async function cached<T>(cache: Cache, key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  try {
    const hit = await cache.get<T>(key);
    if (hit !== undefined) return hit;
  } catch {
    // A broken cache entry is a miss.
  }
  const value = await load();
  if (isCacheable(value)) {
    try {
      await cache.set(key, value, ttlMs);
    } catch {
      // Caching is best effort.
    }
  }
  return value;
}

/** DNS answers shared per hostname, NS answers per domain (also cached 7 days). */
function sharedDns(dns: DnsResolver, cache: Cache): DnsResolver {
  const answers = new Map<string, Promise<DnsResult>>();
  const nameservers = new Map<string, Promise<string[]>>();
  return {
    resolve(hostname) {
      const key = hostname.toLowerCase();
      return memoize(answers, key, async () => {
        try {
          return await dns.resolve(hostname);
        } catch (err) {
          return { status: "error", message: err instanceof Error ? err.message : String(err) };
        }
      });
    },
    resolveNs(domain) {
      const key = domain.toLowerCase();
      return memoize(nameservers, key, () => cached(cache, cacheKeys.dnsNs(key), CACHE_TTL_MS.dnsNs, () => dns.resolveNs(domain)));
    },
  };
}

/** RDAP lookups shared per domain, cached 7 days (errors are not), RDAP_CONCURRENCY at a time. */
function sharedRdap(rdap: RdapClient, cache: Cache): RdapClient {
  const lookups = new Map<string, Promise<RdapResult>>();
  const limit = new Semaphore(RDAP_CONCURRENCY);
  return {
    lookup(domain) {
      const key = domain.toLowerCase();
      return memoize(lookups, key, () =>
        cached(cache, cacheKeys.rdap(key), CACHE_TTL_MS.rdap, async (): Promise<RdapResult> => {
          await limit.acquire();
          try {
            return await rdap.lookup(domain);
          } catch (err) {
            return { status: "error", message: err instanceof Error ? err.message : String(err) };
          } finally {
            limit.release();
          }
        }),
      );
    },
  };
}

// ── Classifier ───────────────────────────────────────────────────────────────

export interface ClassifierOptions {
  /** Used as is; resolve and validate it first. */
  config: ResolvedNecroConfig;
  scheduler: SchedulerLike;
  cache: Cache;
  signal?: AbortSignal;
  userAgent?: string;
  /** Backoff sleep between HTTP retries (tests pass one that does not wait). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Soft-404 probe segment generator (tests). */
  randomSegment?: () => string;
}

/** Per-call classifier holding the shared lookups. */
export interface Classifier {
  readonly ports: Ports;
  readonly config: ResolvedNecroConfig;
  /** Steps 1–7 for one canonical URL, computed once per call. */
  page(canonicalUrl: string): Promise<PageCheck>;
  /**
   * Steps 1–8 and 10 for one finding key. The séance and the Phase C
   * re-registration resolution are left to `resolve`. `linkedAt` overrides
   * the occurrences' dates (checkUrls has no occurrences).
   */
  classify(
    canonicalUrl: string,
    fragment: string | undefined,
    occurrences: Occurrence[],
    linkedAt?: Date,
  ): Promise<{ finding: Finding; page: PageCheck }>;
  /** One séance per canonical URL for a page that answered 200 with HTML. */
  seance(canonicalUrl: string, page: PageCheck, linkedAt: Date): Promise<SeanceResult>;
  /**
   * Phase C: applies séance evidence, or the `links.lock` drift when no
   * séance ran, and re-resolves the verdict. `linkedAt` stands in for the
   * occurrences' dates when there are none.
   */
  resolve(finding: Finding, seance: SeanceResult, linkedAt?: Date): Finding;
}

export function createClassifier(ports: Ports, options: ClassifierOptions): Classifier {
  const { config, scheduler, cache, signal } = options;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const dns = sharedDns(ports.dns, cache);
  const rdap = sharedRdap(ports.rdap, cache);
  const shared: Ports = { ...ports, dns, rdap };
  const pages = new Map<string, Promise<PageCheck>>();
  const anchors = new Map<string, AnchorIndex>();
  const seances = new Map<string, Promise<SeanceResult>>();
  const owners = new Map<string, Promise<GitHubOwnerStatus>>();

  /**
   * GitHub owner status, looked up once per lower-cased owner per call. Only
   * a 404 from the users endpoint is `missing`; a failure is `unknown`.
   */
  const ownerStatus = (owner: string): Promise<GitHubOwnerStatus> =>
    memoize(owners, owner, async () => {
      try {
        return await scheduler.run(schedulerKey("api.github.com"), () => ports.github.ownerStatus(owner));
      } catch {
        return "unknown";
      }
    });

  const isParkedDestination = async (url: string, body: Buffer | undefined): Promise<boolean> => {
    const result = await checkParked({ url, body: body ? decodeUtf8(body) : "" }, dns, scheduler);
    return result.candidate !== undefined;
  };

  async function computePage(canonicalUrl: string): Promise<PageCheck> {
    // Steps 1–2: scheme and reserved names, no network.
    let url: URL;
    try {
      url = new URL(canonicalUrl);
    } catch {
      return skippedPage(canonicalUrl);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return skippedPage(canonicalUrl);
    if (isReservedName(url.hostname)) return skippedPage(canonicalUrl);

    // Steps 3–4: DNS, SSRF guard on every address, NXDOMAIN → RDAP.
    const dnsStep = await checkDns(url.hostname, shared);
    if (dnsStep.kind === "final") {
      return { ...skippedPage(canonicalUrl, dnsStep.evidence), candidates: [dnsStep.candidate] };
    }

    // Steps 5–6: HTTP GET with retries, status dispatch, redirect chain.
    const http = await httpCheck(canonicalUrl, shared, scheduler, {
      userAgent,
      timeoutMs: config.timeoutMs,
      ...(signal ? { signal } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
      isParkedDestination,
    });
    const evidence: Evidence = { ...dnsStep.evidence, ...http.evidence };
    const candidates = [...http.candidates];
    const finalUrl = http.finalUrl ?? canonicalUrl;

    // After Step 6: a GitHub link that no longer answers, under an owner name
    // that no longer exists, may be open to registration (C5).
    if (http.finalStatus === 404 || http.finalStatus === 410) {
      const owner = githubOwnerOf(canonicalUrl)?.toLowerCase();
      if (owner !== undefined && (await ownerStatus(owner)) === "missing") {
        candidates.push({ verdict: "vampire", reasonCode: "namespace-available", confidence: NAMESPACE_AVAILABLE_CONFIDENCE });
        evidence.githubOwner = { name: owner, status: "missing" };
      }
    }
    const body = http.body ? decodeUtf8(http.body) : undefined;
    const html = http.continueToPageChecks && http.finalStatus === 200 && body !== undefined && isHtml(http.headers, body) ? body : undefined;

    // Step 7: soft-404 probe and parked check on the final page.
    if (html !== undefined) {
      const [soft, parked] = await Promise.all([
        checkSoft404({ url: finalUrl, body: html, redirected: http.redirectChain.length > 0 }, shared, scheduler, {
          headers: { "User-Agent": userAgent },
          timeoutMs: config.timeoutMs,
          ...(signal ? { signal } : {}),
          ...(options.randomSegment ? { randomSegment: options.randomSegment } : {}),
        }),
        checkParked({ url: finalUrl, body: html }, dns, scheduler),
      ]);
      Object.assign(evidence, soft.evidence, parked.evidence);
      if (soft.candidate) candidates.push(soft.candidate);
      if (parked.candidate) candidates.push(parked.candidate);
    }

    return {
      candidates,
      evidence,
      finalUrl,
      redirectChain: http.redirectChain,
      status: http.finalStatus,
      headers: http.headers,
      html,
      pageChecks: html !== undefined,
      resolved: true,
    };
  }

  function page(canonicalUrl: string): Promise<PageCheck> {
    return memoize(pages, canonicalUrl, async () => {
      const key = cacheKeys.http(canonicalUrl);
      try {
        const hit = await cache.get<unknown>(key);
        if (isCachedPage(hit)) return hit.page;
      } catch {
        // A broken cache entry is a miss.
      }
      const result = await computePage(canonicalUrl);
      const decided = resolveCandidates(result.candidates).verdict !== "unknown";
      if (decided && !signal?.aborted) {
        const entry: CachedPage = { version: CACHE_VERSION, page: result };
        try {
          await cache.set(key, entry, CACHE_TTL_MS.http);
        } catch {
          // Caching is best effort.
        }
      }
      return result;
    });
  }

  function anchorIndex(canonicalUrl: string, html: string): AnchorIndex {
    let index = anchors.get(canonicalUrl);
    if (!index) {
      index = indexAnchors(html);
      anchors.set(canonicalUrl, index);
    }
    return index;
  }

  async function classify(
    canonicalUrl: string,
    fragment: string | undefined,
    occurrences: Occurrence[],
    linkedAtOverride?: Date,
  ): Promise<{ finding: Finding; page: PageCheck }> {
    const p = await page(canonicalUrl);
    const candidates = p.candidates.map((c) => ({ ...c }));
    const evidence: Evidence = { ...p.evidence };

    // Step 7, per finding: the fragment check on the shared page.
    if (fragment !== undefined && p.pageChecks && p.html !== undefined) {
      const result = checkFragment(fragment, anchorIndex(canonicalUrl, p.html), p.finalUrl);
      if (result.candidate) candidates.push(result.candidate);
    }

    // Step 8: re-registration signal, only for a host that resolved and a page that decided something.
    const linkedAt = linkedAtOverride ?? earliestLinkedAt(occurrences);
    let reRegistrationSignal = false;
    const answered = p.status === 200 || p.status === 404 || p.status === 410;
    if (linkedAt && p.resolved && answered) {
      const rr = await checkReRegistration(new URL(canonicalUrl).hostname, linkedAt, { rdap });
      Object.assign(evidence, rr.evidence);
      reRegistrationSignal = rr.signal;
    }

    // Step 10: precedence.
    const winner = resolveCandidates(candidates);
    const finding: Finding = {
      canonicalUrl,
      fragment,
      occurrences,
      verdict: winner.verdict,
      reasonCode: winner.reasonCode,
      confidence: winner.confidence,
      unverified: winner.reasonCode === "namespace-available",
      evidence,
      fixes: [],
      candidates,
      reRegistrationSignal,
    };
    return { finding, page: p };
  }

  function seance(canonicalUrl: string, p: PageCheck, linkedAt: Date): Promise<SeanceResult> {
    return memoize(seances, canonicalUrl, async () => {
      if (!p.pageChecks || p.html === undefined) return { ran: false };
      return runSeance(canonicalUrl, linkedAt, shared, config.seance, { scheduler, ...(signal ? { signal } : {}) }, {
        liveBody: p.html,
        timeoutMs: config.timeoutMs,
        userAgent,
      });
    });
  }

  function resolve(finding: Finding, result: SeanceResult, linkedAt?: Date): Finding {
    return resolvePhaseC(finding, result, config, linkedAt);
  }

  return { ports: shared, config, page, classify, seance, resolve };
}

// ── Phase C ──────────────────────────────────────────────────────────────────

/** A stand-in occurrence carrying only `linkedAt`, for findings without occurrences. */
function dateOnlyOccurrence(canonicalUrl: string, linkedAt: Date): Occurrence {
  return {
    url: canonicalUrl,
    rawUrl: canonicalUrl,
    canonicalUrl,
    fragment: undefined,
    file: "",
    line: 0,
    col: 0,
    byteRange: { start: 0, end: 0 },
    nodeRange: { start: 0, end: 0 },
    kind: "bare-url",
    linkText: "",
    linkedAt,
  };
}

/** `YYYY-MM-DD` to a CDX timestamp at midnight UTC. */
function recordedAtTimestamp(recordedAt: string): string {
  return `${recordedAt.replace(/-/g, "")}000000`;
}

/**
 * Applies séance evidence (or, when no séance ran, the `links.lock` drift in
 * `evidence.reference`) and re-runs Step 10 through `applySeance`. Lock drift
 * is fed to it as séance drift dated `recordedAt`, so the content-drift rule
 * and the re-registration table treat both the same way; the stand-in
 * séance evidence is removed again afterwards.
 */
export function resolvePhaseC(finding: Finding, result: SeanceResult, config: NecroConfig, linkedAt?: Date): Finding {
  const dated =
    linkedAt !== undefined && earliestLinkedAt(finding.occurrences) === undefined
      ? { ...finding, occurrences: [dateOnlyOccurrence(finding.canonicalUrl, linkedAt)] }
      : finding;

  let resolved: Finding;
  const reference = finding.evidence.reference;
  if (result.ran && result.evidence) {
    resolved = applySeance(dated, result, config);
  } else if (reference && finding.evidence.seance === undefined) {
    const standIn: SeanceEvidence = {
      snapshotTimestamp: recordedAtTimestamp(reference.recordedAt),
      snapshotUrl: "",
      drift: reference.drift,
      liveText: "",
      archiveText: "",
      wordDiff: "",
    };
    resolved = applySeance(dated, { ran: true, evidence: standIn }, config);
    const evidence = { ...resolved.evidence };
    delete evidence.seance;
    // R3.2: lock drift has no capture date, so its confidence is 0.5 + 0.5 × drift.
    const lockConfidence = 0.5 + 0.5 * Math.min(1, Math.max(0, reference.drift));
    const candidates = resolved.candidates.map((c) =>
      c.reasonCode === "content-drift" ? { ...c, confidence: lockConfidence } : c,
    );
    const confidence = resolved.reasonCode === "content-drift" ? lockConfidence : resolved.confidence;
    resolved = { ...resolved, evidence, candidates, confidence };
  } else {
    resolved = applySeance(dated, { ran: false }, config);
  }
  return { ...resolved, occurrences: finding.occurrences };
}

/**
 * Drift against a `links.lock` fingerprint for a page that answered 200 with
 * HTML, or undefined when the entry has no fingerprint.
 */
export function lockReferenceEvidence(entry: LockEntry | undefined, page: PageCheck): ReferenceEvidence | undefined {
  if (!entry?.fingerprint || entry.recordedAt === null || !page.pageChecks || page.html === undefined) return undefined;
  try {
    const live = sketchText(extractMainText(page.html));
    const drift = 1 - estimateJaccard(live, entry.fingerprint);
    let titleNow: string | null = null;
    try {
      titleNow = sanitizeTitle(documentTitle(parseDocument(page.html)));
    } catch {
      titleNow = null;
    }
    return { source: "links.lock", recordedAt: entry.recordedAt, drift, titleThen: entry.title, titleNow };
  } catch {
    return undefined;
  }
}

// ── Findings without a network check ─────────────────────────────────────────

export function plainFinding(
  canonicalUrl: string,
  fragment: string | undefined,
  occurrences: Occurrence[],
  candidate: VerdictCandidate,
): Finding {
  return {
    canonicalUrl,
    fragment,
    occurrences,
    verdict: candidate.verdict,
    reasonCode: candidate.reasonCode,
    confidence: candidate.confidence,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [{ ...candidate }],
    reRegistrationSignal: false,
  };
}

/** `unknown/timeout`, for a target the caller's signal cut short. */
export function timedOutFinding(canonicalUrl: string, fragment: string | undefined, occurrences: Occurrence[]): Finding {
  return plainFinding(canonicalUrl, fragment, occurrences, TIMEOUT);
}

/** `unknown/skipped`, for a URL that is not checked. */
export function skippedFinding(canonicalUrl: string, fragment: string | undefined, occurrences: Occurrence[]): Finding {
  return plainFinding(canonicalUrl, fragment, occurrences, SKIPPED);
}

/**
 * Runs `work`, but resolves with `onAbort()` as soon as `signal` aborts and
 * with `onError()` if `work` throws. Never rejects.
 */
export function settle<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
  onAbort: () => T,
  onError: () => T,
): Promise<T> {
  if (signal?.aborted) return Promise.resolve(onAbort());
  return new Promise<T>((resolve) => {
    let done = false;
    const finish = (value: T): void => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", aborted);
      resolve(value);
    };
    const aborted = (): void => finish(onAbort());
    signal?.addEventListener("abort", aborted, { once: true });
    work().then(
      (value) => finish(signal?.aborted ? onAbort() : value),
      () => finish(signal?.aborted ? onAbort() : onError()),
    );
  });
}

// ── Config on entry ──────────────────────────────────────────────────────────

const CONFIG_KEYS = [
  "ignoreUrls",
  "include",
  "exclude",
  "seance",
  "fix",
  "failOnMinConfidence",
  "format",
  "concurrency",
  "timeoutMs",
  "failOn",
] as const;

/**
 * Validates the config keys core knows (surfaces may pass objects with more)
 * and returns them with defaults filled in. Throws `NecroError('INVALID_CONFIG')`
 * before any network activity.
 */
export function resolveValidConfig(config: NecroConfig): ResolvedNecroConfig {
  const known: Record<string, unknown> = {};
  for (const key of CONFIG_KEYS) {
    if (config[key] !== undefined) known[key] = config[key];
  }
  return resolveConfig(validateConfig(known));
}

/** The scheduler a call uses: the runtime's, or a new one from the config. */
export function schedulerFor(runtime: Runtime, config: ResolvedNecroConfig): SchedulerLike {
  return (
    runtime.scheduler ??
    new Scheduler({ globalConcurrency: config.concurrency.global, perHostConcurrency: config.concurrency.perHost })
  );
}

function notify(runtime: Runtime, finding: Finding): void {
  try {
    runtime.onFinding?.(finding);
  } catch {
    // A failing callback must not stop the check.
  }
}

// ── checkUrls / checkUrl ─────────────────────────────────────────────────────

/**
 * Check a batch of URLs sharing one Scheduler, one Cache and the shared
 * lookups above. Contract:
 *
 * - A target URL may carry a `#fragment`; the fragment check runs and
 *   `Finding.fragment` is set.
 * - With `linkedAt` and the séance enabled, the séance runs for every page
 *   that answers 200 with HTML and fills `evidence.seance` whatever the
 *   drift (no `seance.maxLinks` budget here).
 * - `Runtime.lockReference` adds `evidence.reference` for fingerprinted URLs.
 * - Dead findings (vampire, ghost, zombie) get one History_Check per
 *   canonical URL, in input order, up to `seance.maxLinks`, unless the
 *   séance is disabled; they reach `onFinding` after it.
 * - When `runtime.signal` aborts, every unfinished target resolves as
 *   `unknown/timeout`; the promise never rejects for that.
 * - `fixes` and `occurrences` are always empty; surfaces call `resurrect`.
 * - `evidence.httpStatus` is the final hop's status.
 *
 * Throws only `NecroError('INVALID_CONFIG')`, before any network activity.
 */
export async function checkUrls(
  targets: CheckTarget[],
  options: CheckOptions,
  ports: Ports,
  runtime: Runtime = {},
): Promise<Finding[]> {
  const config = resolveValidConfig({
    ...(options.seance !== undefined ? { seance: options.seance } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.ignoreUrls !== undefined ? { ignoreUrls: options.ignoreUrls } : {}),
    ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
  });
  const signal = runtime.signal;
  const classifier = createClassifier(ports, {
    config,
    scheduler: schedulerFor(runtime, config),
    cache: runtime.cache ?? new InMemoryCache(),
    ...(signal ? { signal } : {}),
  });
  const isIgnored = ignoreMatcher(config.ignoreUrls);

  const checkOne = async (target: CheckTarget): Promise<Finding> => {
    const fragment = extractFragment(target.url);
    let canonicalUrl: string;
    try {
      const scheme = new URL(target.url).protocol;
      if (scheme !== "http:" && scheme !== "https:") return skippedFinding(target.url, fragment, []);
      canonicalUrl = normalizeUrl(target.url);
    } catch {
      return skippedFinding(target.url, fragment, []);
    }
    if (isIgnored(canonicalUrl)) return skippedFinding(canonicalUrl, fragment, []);

    const linkedAt = target.linkedAt && Number.isFinite(target.linkedAt.getTime()) ? target.linkedAt : undefined;
    return settle(
      async () => {
        const { finding, page } = await classifier.classify(canonicalUrl, fragment, [], linkedAt);
        const reference = lockReferenceEvidence(runtime.lockReference?.get(canonicalUrl), page);
        const withReference = reference ? { ...finding, evidence: { ...finding.evidence, reference } } : finding;
        const seanceResult =
          linkedAt && config.seance.enabled !== false && page.pageChecks
            ? await classifier.seance(canonicalUrl, page, linkedAt)
            : { ran: false };
        return classifier.resolve(withReference, seanceResult, linkedAt);
      },
      signal,
      () => timedOutFinding(canonicalUrl, fragment, []),
      () => skippedFinding(canonicalUrl, fragment, []),
    );
  };

  // Dead findings are passed to onFinding after their History_Check.
  const historyOn = config.seance.enabled !== false;
  const decided = await Promise.all(
    targets.map(async (target) => {
      const finding = await checkOne(target);
      if (!historyOn || !isDead(finding)) notify(runtime, finding);
      return finding;
    }),
  );
  if (!historyOn) return decided;
  const history = await checkHistory(decided, classifier.ports.wayback, config.seance, signal);
  return decided.map((finding) => {
    if (!isDead(finding)) return finding;
    const out = withHistory(finding, history);
    notify(runtime, out);
    return out;
  });
}

/** Check one URL; `checkUrls` with a single target. */
export async function checkUrl(
  url: string,
  options: CheckOptions,
  ports: Ports,
  runtime: Runtime = {},
): Promise<Finding> {
  const [finding] = await checkUrls([{ url }], options, ports, runtime);
  return finding!;
}

// ── Verifier for resurrection ────────────────────────────────────────────────

function cachedResponse(page: PageCheck): HttpResponse | undefined {
  if (page.status === undefined) return undefined;
  const text = page.html ?? "";
  return {
    status: page.status,
    headers: page.headers ?? {},
    bodyText: async () => text,
    bodyBuffer: async () => Buffer.from(text, "utf8"),
  };
}

/**
 * A `VerifyTarget` built on the full classifier (Steps 1–7 and 10, no
 * fragment, no re-registration, no séance), so a fix never points at a
 * parked, hijacked, soft-404 or dead page. `response` carries the body of a
 * final 200 HTML page only.
 */
export function createTargetVerifier(
  ports: Ports,
  config: NecroConfig,
  options: { scheduler?: SchedulerLike; signal?: AbortSignal; cache?: Cache } = {},
): VerifyTarget {
  const resolved = resolveConfig(config);
  const classifier = createClassifier(ports, {
    config: resolved,
    scheduler: options.scheduler ?? schedulerFor({}, resolved),
    cache: options.cache ?? new InMemoryCache(),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return async (url: string): Promise<TargetCheck> => {
    let canonicalUrl: string;
    try {
      canonicalUrl = normalizeUrl(url);
    } catch {
      return { verdict: "unknown", reasonCode: "skipped", finalUrl: url, redirectChain: [] };
    }
    const page = await classifier.page(canonicalUrl);
    const winner = resolveCandidates(page.candidates);
    const response = cachedResponse(page);
    return {
      verdict: winner.verdict,
      reasonCode: winner.reasonCode,
      finalUrl: page.finalUrl,
      redirectChain: page.redirectChain,
      ...(response ? { response } : {}),
    };
  };
}
