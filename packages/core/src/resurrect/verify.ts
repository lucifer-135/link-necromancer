/**
 * Fetch helper and the built-in target verifier.
 *
 * `fetchFollowing` wraps `guardedFetch` and also reports the final URL, which
 * `guardedFetch` does not return. It does so by observing the URLs passed to
 * the HTTP port; the SSRF guard still runs before every one of them.
 *
 * `createBasicVerifier` is the fallback used when no classifier is injected.
 * It decides from HTTP status alone, so it cannot detect parked, soft-404 or
 * re-registered pages. To keep that gap from producing a wrong fix it only
 * fetches URLs on registrable domains it was told to trust.
 */

import { guardedFetch } from "../check/ssrf.js";
import type { SchedulerLike } from "../check/ssrf.js";
import type { HttpClient, HttpResponse, Ports } from "../ports/index.js";
import type { ReasonCode } from "../verdicts.js";
import type { TargetCheck, VerifyTarget } from "./types.js";
import { registrableDomain } from "./url-utils.js";

export interface FetchOutcome {
  response: HttpResponse;
  finalUrl: string;
  redirectChain: Array<{ url: string; status: number }>;
}

export class UntrustedHopError extends Error {
  constructor(url: string) {
    super(`Redirect left the trusted domains: ${url}`);
    this.name = "UntrustedHopError";
  }
}

/**
 * GET `url` through `guardedFetch`. When `allowHop` is given, any hop whose
 * URL it rejects aborts the fetch before that hop connects.
 */
export async function fetchFollowing(
  url: string,
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  signal?: AbortSignal,
  allowHop?: (url: string) => boolean,
): Promise<FetchOutcome> {
  let finalUrl = url;
  const observingHttp: HttpClient = {
    fetch(hopUrl, options) {
      if (allowHop && !allowHop(hopUrl)) throw new UntrustedHopError(hopUrl);
      finalUrl = hopUrl;
      return ports.http.fetch(hopUrl, options);
    },
  };
  const { response, redirectChain } = await guardedFetch(
    url,
    { method: "GET", redirect: "manual", ...(signal ? { signal } : {}) },
    { http: observingHttp, dns: ports.dns },
    scheduler,
  );
  return { response, finalUrl, redirectChain };
}

function statusReason(status: number): ReasonCode {
  if (status === 403) return "http-403";
  if (status === 429) return "http-429";
  if (status === 999) return "http-999";
  if (status >= 500 && status < 600) return "http-5xx";
  return "skipped";
}

/**
 * Status-only verifier restricted to `trustedDomains`. Anything it cannot
 * judge is `unknown`, which no source accepts as a fix target.
 */
export function createBasicVerifier(
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  trustedDomains: ReadonlySet<string>,
  signal?: AbortSignal,
): VerifyTarget {
  const trusted = (u: string): boolean => {
    const d = registrableDomain(u);
    return d !== null && trustedDomains.has(d);
  };

  return async (url: string): Promise<TargetCheck> => {
    const unknown = (reasonCode: ReasonCode): TargetCheck => ({
      verdict: "unknown",
      reasonCode,
      finalUrl: url,
      redirectChain: [],
    });
    if (!trusted(url)) return unknown("skipped");

    let outcome: FetchOutcome;
    try {
      outcome = await fetchFollowing(url, ports, scheduler, signal, trusted);
    } catch {
      return unknown("skipped");
    }

    const { response, finalUrl, redirectChain } = outcome;
    const base = { finalUrl, redirectChain, response };
    const ok = response.status >= 200 && response.status < 300;

    if (redirectChain.length > 0) {
      const permanent = redirectChain.every((h) => h.status === 301 || h.status === 308);
      return ok && permanent
        ? { ...base, verdict: "wanderer", reasonCode: "permanent-redirect" }
        : { ...base, verdict: "unknown", reasonCode: "skipped" };
    }
    if (ok) return { ...base, verdict: "alive", reasonCode: "ok" };
    if (response.status === 404) return { ...base, verdict: "ghost", reasonCode: "http-404" };
    if (response.status === 410) return { ...base, verdict: "ghost", reasonCode: "http-410" };
    return { ...base, verdict: "unknown", reasonCode: statusReason(response.status) };
  };
}
