/**
 * Steps 5–6: HTTP GET with retry, status dispatch, and redirect-chain
 * classification.
 *
 * Every request goes through `guardedFetch`. Each attempt walks the whole
 * redirect chain again; backoff sleeps happen between attempts, after
 * `guardedFetch` has returned, so no Scheduler permit is held while sleeping.
 *
 * This module never throws for network problems: every failure becomes a
 * verdict candidate. Bot-wall signals (403, 429, 999, 5xx, timeout) only ever
 * produce `unknown` candidates.
 */

import { SsrfError, guardedFetch } from "./ssrf.js";
import type { SchedulerLike } from "./ssrf.js";
import { BROWSER_ACCEPT } from "./browser-accept.js";
import { finalPageWall } from "./soft-404.js";
import { registrableDomain } from "../domain.js";
import type { HttpClient, HttpResponse } from "../ports/http.js";
import type { Ports } from "../ports/index.js";
import type { Evidence, VerdictCandidate } from "../types.js";

export { BROWSER_ACCEPT } from "./browser-accept.js";

export const CORE_VERSION = "1.0.0";
/**
 * No project URL is advertised until the public repository exists. Callers
 * that want a contact URL pass a full `userAgent` in HttpCheckOptions.
 */
export const DEFAULT_USER_AGENT = `LinkNecromancer/${CORE_VERSION}`;

export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_RETRIES = 2;
export const BASE_BACKOFF_MS = 1_000;
export const MAX_RETRY_WAIT_MS = 30_000;
export const MAX_REDIRECT_HOPS = 10;

export interface RedirectHop {
  url: string;
  status: number;
}

/** Network-level failure categories for a single attempt. */
export type NetworkFailure = "timeout" | "connection-refused" | "tls-error" | "ssrf-rejected" | "other";

/**
 * Decides whether a cross-domain redirect destination is parked or a
 * marketplace. Task 14 wires this to `parked.ts`.
 */
export type ParkedDestinationProbe = (url: string, body: Buffer | undefined) => Promise<boolean>;

export interface HttpCheckOptions {
  userAgent?: string;
  /** Per-hop timeout. Default 10 000 ms. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** First backoff delay; doubles each retry. Default 1 000 ms. */
  baseBackoffMs?: number;
  /** Upper bound for any wait, including Retry-After. Default 30 000 ms. */
  maxRetryWaitMs?: number;
  /** Final-body buffer cap. Default 2 MB. */
  maxBodyBytes?: number;
  maxHops?: number;
  /** Injectable sleep so tests never wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable clock (ms since epoch) for Retry-After HTTP dates. */
  now?: () => number;
  /** Caller cancellation; combined with the per-hop timeout. */
  signal?: AbortSignal;
  /** Parked check for cross-domain destinations. Absent means "not parked". */
  isParkedDestination?: ParkedDestinationProbe;
}

export interface HttpCheckResult {
  /** Candidates from Steps 5–6. Empty for a clean 200. */
  candidates: VerdictCandidate[];
  evidence: Evidence;
  /** URL of the last hop that answered; undefined when no hop answered. */
  finalUrl: string | undefined;
  finalStatus: number | undefined;
  headers: Record<string, string> | undefined;
  /** Final response body, buffered only for status 200, capped at maxBodyBytes. */
  body: Buffer | undefined;
  redirectChain: RedirectHop[];
  /** True when Step 7 (soft-404, parked, fragment, séance) should run on the final page. */
  continueToPageChecks: boolean;
  attempts: number;
}

type AttemptOutcome =
  | {
      kind: "response";
      finalUrl: string;
      status: number;
      headers: Record<string, string>;
      redirectChain: RedirectHop[];
      body: Buffer | undefined;
    }
  | {
      kind: "failure";
      failure: NetworkFailure;
      finalUrl: string | undefined;
      /** URL of the last hop that answered before the failure, if any. */
      answeredUrl: string | undefined;
      redirectChain: RedirectHop[];
    };

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

const TLS_CODES = new Set([
  "EPROTO",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "HOSTNAME_MISMATCH",
]);

function isTlsCode(code: string): boolean {
  return (
    TLS_CODES.has(code) ||
    code.startsWith("ERR_TLS_") ||
    code.startsWith("ERR_SSL_") ||
    code.startsWith("CERT_")
  );
}

/** Collects `code` and `name` strings from an error and its `cause` chain. */
function errorSignals(err: unknown): { codes: string[]; names: string[] } {
  const codes: string[] = [];
  const names: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && typeof current.code === "string") codes.push(current.code);
    if ("name" in current && typeof current.name === "string") names.push(current.name);
    current = "cause" in current ? current.cause : undefined;
  }
  return { codes, names };
}

/**
 * Maps an error thrown by `guardedFetch` or a body read to a failure category.
 * An abort caused by the caller's own signal is "other" (not a timeout).
 */
export function classifyNetworkError(err: unknown, callerSignal: AbortSignal | undefined): NetworkFailure {
  if (err instanceof SsrfError) {
    return err.message.startsWith("SSRF:") ? "ssrf-rejected" : "other";
  }
  if (callerSignal?.aborted) return "other";
  const { codes, names } = errorSignals(err);
  if (codes.some(isTlsCode)) return "tls-error";
  if (codes.includes("ECONNREFUSED")) return "connection-refused";
  if (codes.some((c) => TIMEOUT_CODES.has(c))) return "timeout";
  if (names.includes("TimeoutError") || names.includes("AbortError")) return "timeout";
  return "other";
}

/**
 * Parses a Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 * Returns undefined when the header is absent or unparseable.
 */
export function parseRetryAfter(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  if (!/[a-z]/i.test(v)) return undefined;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - nowMs);
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function isBotWallStatus(status: number): boolean {
  return status === 403 || status === 429 || status === 999 || (status >= 500 && status <= 599);
}

function isRetryable(outcome: AttemptOutcome): boolean {
  if (outcome.kind === "failure") {
    return outcome.failure === "timeout" || outcome.failure === "connection-refused";
  }
  return isBotWallStatus(outcome.status);
}

function isRefused(outcome: AttemptOutcome): boolean {
  return outcome.kind === "failure" && outcome.failure === "connection-refused";
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Candidate for a final, non-200 status. Returns undefined for 200.
 * Bot-wall statuses map to `unknown`; unlisted statuses to `unknown/skipped`.
 */
export function statusCandidate(status: number): VerdictCandidate | undefined {
  if (status === 200) return undefined;
  if (status === 404) return { verdict: "ghost", reasonCode: "http-404", confidence: 1 };
  if (status === 410) return { verdict: "ghost", reasonCode: "http-410", confidence: 1 };
  if (status === 403) return { verdict: "unknown", reasonCode: "http-403", confidence: 0 };
  if (status === 429) return { verdict: "unknown", reasonCode: "http-429", confidence: 0 };
  if (status === 999) return { verdict: "unknown", reasonCode: "http-999", confidence: 0 };
  if (status >= 500 && status <= 599) {
    return { verdict: "unknown", reasonCode: "http-5xx", confidence: 0 };
  }
  return { verdict: "unknown", reasonCode: "skipped", confidence: 0 };
}

function failureCandidate(failure: NetworkFailure): VerdictCandidate {
  switch (failure) {
    case "connection-refused":
      return { verdict: "ghost", reasonCode: "connection-refused", confidence: 0.8 };
    case "timeout":
      return { verdict: "unknown", reasonCode: "timeout", confidence: 0 };
    case "tls-error":
      return { verdict: "unknown", reasonCode: "tls-error", confidence: 0 };
    case "ssrf-rejected":
    case "other":
      return { verdict: "unknown", reasonCode: "skipped", confidence: 0 };
  }
}

function isPureHttpsUpgrade(original: URL, final: URL): boolean {
  return (
    original.protocol === "http:" &&
    final.protocol === "https:" &&
    original.hostname === final.hostname &&
    original.pathname === final.pathname &&
    original.search === final.search
  );
}

/**
 * True when a redirect only drops a trailing `.git`, adds or removes a
 * trailing slash, or changes the letter case of the host (the URL parser
 * lowercases hosts, so that case needs no extra test). GitHub answers every
 * `https://github.com/owner/repo.git` with such a 301; the link is alive.
 */
function isTrivialRedirect(original: URL, final: URL): boolean {
  if (original.protocol !== final.protocol) return false;
  if (original.hostname !== final.hostname || original.port !== final.port) return false;
  if (original.search !== final.search) return false;
  const from = original.pathname.replace(/\/+$/, "");
  const to = final.pathname.replace(/\/+$/, "");
  return from === to || from === `${to}.git`;
}

/** `/index.html`, `/index.php`, ...: the site root under another name. */
const ROOT_INDEX_PATH = /^\/index\.[a-z0-9]+$/i;
/** A bare language path such as `/en`, `/en-us/`, `/pt-BR` or `/zh_CN/`. */
const ROOT_LANGUAGE_PATH = /^\/[a-z]{2}(?:[-_](?:[a-z]{2}|[a-z]{4}))?\/?$/i;

/**
 * True when a redirect from `original` to `final` drops a deep link onto the
 * site's home page. Not when the path was already the root, an index page or
 * a bare language path, and not when the registrable domain changed (that is
 * a move to a new site, judged as a cross-domain redirect).
 */
function isRedirectToRoot(original: URL, final: URL, crossDomain: boolean): boolean {
  if (crossDomain || final.pathname !== "/") return false;
  const path = original.pathname;
  return path !== "/" && !ROOT_INDEX_PATH.test(path) && !ROOT_LANGUAGE_PATH.test(path);
}

/** A bot challenge, sign-in or consent page answered with 200: the link was not judged. */
const NOT_JUDGED: VerdictCandidate = { verdict: "unknown", reasonCode: "skipped", confidence: 0 };

const GITHUB_HOSTS: ReadonlySet<string> = new Set(["github.com", "www.github.com"]);
const SIGNED_IN_ONLY_PATH = /^\/[^/]+\/[^/]+\/(?:stargazers|watchers)\/?$/;

/**
 * True for GitHub pages that answer 404 to anybody who is not signed in:
 * `/OWNER/REPO/stargazers` and `/OWNER/REPO/watchers` (R5.26). Their 404
 * says nothing about the link, like a sign-in page.
 */
export function isSignedInOnlyGithubPage(url: URL): boolean {
  return GITHUB_HOSTS.has(url.hostname) && SIGNED_IN_ONLY_PATH.test(url.pathname);
}

/** Lower case with hyphens and underscores removed, for comparing names. */
function squashName(s: string): string {
  return s.toLowerCase().replace(/[-_]/g, "");
}

/**
 * True when a redirect within one registrable domain went to another host
 * whose first label contains the last path segment of the original URL:
 * `hexdocs.pm/nimble_options` → `nimble-options.hexdocs.pm/`,
 * `e2b.dev/docs` → `docs.e2b.dev/`. The page moved to its own subdomain.
 * Segments shorter than two characters are ignored.
 */
export function movedToOwnSubdomain(original: URL, final: URL, crossDomain: boolean): boolean {
  if (crossDomain || original.hostname === final.hostname) return false;
  const segments = original.pathname.split("/").filter((s) => s !== "");
  const last = segments[segments.length - 1];
  if (last === undefined) return false;
  const segment = squashName(last);
  if (segment.length < 2) return false;
  return squashName(final.hostname.split(".")[0] ?? "").includes(segment);
}

/** True for an HTML content type, or, without one, a body that looks like HTML. */
function looksLikeHtml(headers: Record<string, string>, body: Buffer | undefined): body is Buffer {
  if (body === undefined || body.length === 0) return false;
  const type = headerValue(headers, "content-type");
  if (type !== undefined && type.trim() !== "") return /\btext\/html\b|\bapplication\/xhtml\+xml\b/i.test(type);
  return /<(?:!doctype\s+html|html|head|body)[\s>]/i.test(body.subarray(0, 2048).toString("latin1"));
}

async function probeParked(
  probe: ParkedDestinationProbe | undefined,
  url: string,
  body: Buffer | undefined,
): Promise<boolean> {
  if (!probe) return false;
  try {
    return await probe(url, body);
  } catch {
    return false;
  }
}

/** `url` with any user name and password removed; undefined when it does not parse. */
function withoutCredentials(url: string): string | undefined {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    return u.href;
  } catch {
    return undefined;
  }
}

async function classifyOutcome(
  originalUrl: string,
  outcome: AttemptOutcome,
  probe: ParkedDestinationProbe | undefined,
): Promise<Pick<HttpCheckResult, "candidates" | "evidence" | "continueToPageChecks">> {
  const evidence: Evidence = {};
  if (outcome.redirectChain.length > 0) {
    evidence.redirectChain = outcome.redirectChain;
    const answered = outcome.kind === "response" ? outcome.finalUrl : outcome.answeredUrl;
    const shown = answered === undefined ? undefined : withoutCredentials(answered);
    if (shown !== undefined) evidence.finalUrl = shown;
  }

  if (outcome.kind === "failure") {
    if (outcome.failure === "ssrf-rejected") evidence.ssrfRejected = true;
    return { candidates: [failureCandidate(outcome.failure)], evidence, continueToPageChecks: false };
  }

  evidence.httpStatus = outcome.status;
  const candidates: VerdictCandidate[] = [];
  const original = new URL(originalUrl);
  const final = new URL(outcome.finalUrl);
  const chain = outcome.redirectChain;
  const redirected = chain.length > 0;
  const crossDomain =
    redirected && registrableDomain(original.hostname) !== registrableDomain(final.hostname);
  const allPermanent = redirected && chain.every((h) => h.status === 301 || h.status === 308);

  const hostile = crossDomain && (await probeParked(probe, outcome.finalUrl, outcome.body));
  if (hostile) {
    candidates.push({ verdict: "vampire", reasonCode: "hostile-redirect", confidence: 0.85 });
  }

  // A final page that is a bot challenge, or a redirect that ends on a
  // sign-in, consent or challenge page, says nothing about the link: such a
  // page gives unknown/skipped (an http → https upgrade still applies).
  const wall =
    outcome.status === 200 && !hostile && looksLikeHtml(outcome.headers, outcome.body)
      ? finalPageWall(outcome.body.toString("utf8"), outcome.finalUrl, redirected, originalUrl)
      : undefined;
  if (wall === "challenge") {
    return { candidates: [{ ...NOT_JUDGED }], evidence, continueToPageChecks: false };
  }
  if (wall !== undefined) candidates.push({ ...NOT_JUDGED });

  const fromStatus = statusCandidate(outcome.status);
  if (outcome.status === 404 && isSignedInOnlyGithubPage(final)) {
    candidates.push({ ...NOT_JUDGED });
  } else if (fromStatus) {
    candidates.push(fromStatus);
  }

  if (outcome.status === 200 && redirected && !hostile) {
    const moved = movedToOwnSubdomain(original, final, crossDomain);
    if (wall === undefined && !moved && isRedirectToRoot(original, final, crossDomain)) {
      candidates.push({ verdict: "zombie", reasonCode: "redirect-to-root", confidence: 0.75 });
    }
    if (isPureHttpsUpgrade(original, final)) {
      candidates.push({ verdict: "wanderer", reasonCode: "https-upgrade", confidence: 1 });
    } else if (wall === undefined && allPermanent && !isTrivialRedirect(original, final)) {
      candidates.push({
        verdict: "wanderer",
        reasonCode: "permanent-redirect",
        confidence: crossDomain ? 0.6 : 0.9,
      });
    }
  }

  return { candidates, evidence, continueToPageChecks: outcome.status === 200 && !hostile && wall === undefined };
}

/**
 * Runs Steps 5–6 for one URL. The caller is expected to have already passed
 * Steps 1–4 (scheme, reserved name, DNS / RDAP).
 */
export async function httpCheck(
  url: string,
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  options: HttpCheckOptions = {},
): Promise<HttpCheckResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  const baseBackoffMs = options.baseBackoffMs ?? BASE_BACKOFF_MS;
  const maxWaitMs = options.maxRetryWaitMs ?? MAX_RETRY_WAIT_MS;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const maxHops = options.maxHops ?? MAX_REDIRECT_HOPS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const callerSignal = options.signal;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  const attempt = async (): Promise<AttemptOutcome> => {
    const hops: RedirectHop[] = [];
    let lastUrl: string | undefined;

    // Wraps the port so each hop gets a fresh timeout signal and so the
    // final URL and partial chain are known even when guardedFetch throws.
    const http: HttpClient = {
      async fetch(hopUrl, hopOptions): Promise<HttpResponse> {
        lastUrl = hopUrl;
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
        const response = await ports.http.fetch(hopUrl, { ...hopOptions, signal });
        hops.push({ url: hopUrl, status: response.status });
        return response;
      },
    };

    try {
      const { response, redirectChain } = await guardedFetch(
        url,
        { method: "GET", redirect: "manual", headers: { "User-Agent": userAgent, Accept: BROWSER_ACCEPT } },
        { http, dns: ports.dns },
        scheduler,
        maxHops,
      );
      const finalUrl = lastUrl ?? url;
      let body: Buffer | undefined;
      if (response.status === 200) {
        const buf = await response.bodyBuffer();
        body = buf.length > maxBodyBytes ? buf.subarray(0, maxBodyBytes) : buf;
      }
      return {
        kind: "response",
        finalUrl,
        status: response.status,
        headers: response.headers,
        redirectChain,
        body,
      };
    } catch (err) {
      return {
        kind: "failure",
        failure: classifyNetworkError(err, callerSignal),
        finalUrl: lastUrl,
        answeredUrl: hops[hops.length - 1]?.url,
        redirectChain: hops.filter((h) => h.status >= 300 && h.status < 400),
      };
    }
  };

  let attempts = 0;
  let outcome: AttemptOutcome;
  // Last attempt that was not a refused connection. A refusal is only a
  // ghost when every attempt was refused; otherwise this attempt decides.
  let lastNotRefused: AttemptOutcome | undefined;
  for (;;) {
    attempts++;
    outcome = await attempt();
    if (!isRefused(outcome)) lastNotRefused = outcome;
    if (!isRetryable(outcome) || attempts > maxRetries || callerSignal?.aborted) break;

    const retryAfter =
      outcome.kind === "response"
        ? parseRetryAfter(headerValue(outcome.headers, "retry-after"), now())
        : undefined;
    const backoff = retryAfter ?? baseBackoffMs * 2 ** (attempts - 1);
    // No permit is held here: guardedFetch has returned and released it.
    await sleep(Math.min(backoff, maxWaitMs), callerSignal);
    if (callerSignal?.aborted) break;
  }
  if (isRefused(outcome) && lastNotRefused) outcome = lastNotRefused;

  const classified = await classifyOutcome(url, outcome, options.isParkedDestination);
  return {
    ...classified,
    finalUrl: outcome.finalUrl,
    finalStatus: outcome.kind === "response" ? outcome.status : undefined,
    headers: outcome.kind === "response" ? outcome.headers : undefined,
    body: outcome.kind === "response" ? outcome.body : undefined,
    redirectChain: outcome.redirectChain,
    attempts,
  };
}
