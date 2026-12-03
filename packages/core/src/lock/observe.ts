/**
 * One fresh observation of a page for `links.lock` (R1.2–R1.4, R1.7, R1.8).
 *
 * 1. `checkUrls` with the séance off gives the verdict and the final status,
 *    and leaves the page check, with the body of a final 200 HTML page, in
 *    `runtime.cache` under `http:<canonicalUrl>`.
 * 2. When the final answer is 200 with `text/html` or `text/plain` and the
 *    verdict is not unknown, the body from the cache (or, when it is not
 *    there, one `guardedFetch` of the final URL) gives the main text, its
 *    MinHash fingerprint and the page title.
 * 3. With `archive`, one CDX query asks for the 200 capture closest to
 *    `linkedAt` (or the newest). A failed query gives `'not-queried'`, which
 *    the merge treats as "leave as is".
 *
 * Every request goes through the SSRF guard and the scheduler. The page text
 * never leaves this function: the observation holds only the fingerprint,
 * the cleaned title and the cleaned final URL. Never throws for network
 * problems.
 */

import { cachedPageCheck, checkUrls, type PageCheck } from "../check/index.js";
import { DEFAULT_USER_AGENT } from "../check/http-check.js";
import { guardedFetch } from "../check/ssrf.js";
import type { Ports } from "../ports/index.js";
import type { CdxQueryOptions } from "../ports/wayback.js";
import type { Runtime } from "../runtime.js";
import { documentTitle, extractMainText, parseDocument } from "../seance/readability.js";
import { cleanFinalUrl, cleanLockTitle } from "./clean.js";
import { sketchText } from "./minhash.js";
import type { Fingerprint, LockObservation, LockSnapshot } from "./types.js";

export type ObserveRuntime = Required<Pick<Runtime, "cache" | "scheduler">> & {
  signal?: AbortSignal;
};

export interface ObserveOptions {
  /** Query the Wayback Machine for a snapshot. */
  archive: boolean;
  /** Per-request timeout in ms. */
  timeoutMs: number;
}

const CDX_TIMESTAMP_RE = /^\d{14}$/;

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return undefined;
}

type Kind = "html" | "plain";

/** `text/html` or `text/plain`; a missing type counts as HTML only when the body looks like HTML. */
function kindOf(headers: Record<string, string> | undefined, body: string): Kind | undefined {
  const type = header(headers, "content-type");
  if (type !== undefined && type.trim() !== "") {
    const essence = type.split(";")[0]!.trim().toLowerCase();
    if (essence === "text/html") return "html";
    if (essence === "text/plain") return "plain";
    return undefined;
  }
  return /<(?:!doctype\s+html|html|head|body)[\s>]/i.test(body.slice(0, 2048)) ? "html" : undefined;
}

interface Body {
  finalUrl: string;
  text: string;
  kind: Kind;
}

function timeoutSignal(timeoutMs: number, signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** The body of the final 200 page: from the cached page check, or one guarded fetch. */
async function finalBody(
  canonicalUrl: string,
  page: PageCheck | undefined,
  ports: Ports,
  runtime: ObserveRuntime,
  timeoutMs: number,
): Promise<Body | undefined> {
  if (page?.html !== undefined && page.status === 200) {
    const kind = kindOf(page.headers, page.html);
    return kind === undefined ? undefined : { finalUrl: page.finalUrl, text: page.html, kind };
  }
  // A page that is not HTML (text/plain) is not kept in the cache.
  const url = page?.finalUrl ?? canonicalUrl;
  const { response, finalUrl } = await guardedFetch(
    url,
    {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": DEFAULT_USER_AGENT, Accept: "text/html,text/plain;q=0.9" },
      signal: timeoutSignal(timeoutMs, runtime.signal),
    },
    ports,
    runtime.scheduler,
  );
  if (response.status !== 200) return undefined;
  const text = await response.bodyText();
  const kind = kindOf(response.headers, text);
  return kind === undefined ? undefined : { finalUrl, text, kind };
}

/** Fingerprint and title of a page body; the text itself is not returned. */
function digest(body: Body): { fingerprint: Fingerprint; title: string | null } {
  if (body.kind === "plain") return { fingerprint: sketchText(body.text), title: null };
  let title: string | null = null;
  try {
    title = cleanLockTitle(documentTitle(parseDocument(body.text)));
  } catch {
    title = null;
  }
  return { fingerprint: sketchText(extractMainText(body.text)), title };
}

async function snapshotOf(
  canonicalUrl: string,
  linkedAt: Date | null,
  ports: Ports,
  signal: AbortSignal | undefined,
): Promise<LockSnapshot | null | "not-queried"> {
  if (signal?.aborted) return "not-queried";
  const options: CdxQueryOptions =
    linkedAt !== null && Number.isFinite(linkedAt.getTime())
      ? { statusFilter: [200], nearDate: linkedAt, sort: "closest", limit: 1 }
      : { statusFilter: [200], sort: "newest", limit: 1 };
  try {
    // The production Wayback client takes the web.archive.org slot itself.
    const captures = await ports.wayback.cdxQuery(canonicalUrl, options);
    const first = captures[0];
    if (first === undefined) return null;
    if (!CDX_TIMESTAMP_RE.test(first.timestamp)) return "not-queried";
    return {
      timestamp: first.timestamp,
      url: `https://web.archive.org/web/${first.timestamp}/${canonicalUrl}`,
    };
  } catch {
    return "not-queried";
  }
}

/** Observe one canonical URL for `links.lock`. */
export async function observePage(
  target: { canonicalUrl: string; linkedAt: Date | null },
  ports: Ports,
  runtime: ObserveRuntime,
  opts: ObserveOptions,
): Promise<LockObservation> {
  const { canonicalUrl, linkedAt } = target;
  const observation: LockObservation = {
    canonicalUrl,
    linkedAt,
    ok: false,
    finalUrl: null,
    title: null,
    fingerprint: null,
    snapshot: "not-queried",
  };

  const [finding] = await checkUrls(
    [{ url: canonicalUrl }],
    { seance: { enabled: false }, timeoutMs: opts.timeoutMs },
    ports,
    {
      cache: runtime.cache,
      scheduler: runtime.scheduler,
      ...(runtime.signal ? { signal: runtime.signal } : {}),
    },
  );

  if (
    finding !== undefined &&
    finding.verdict !== "unknown" &&
    finding.evidence.httpStatus === 200
  ) {
    try {
      const page = await cachedPageCheck(runtime.cache, finding.canonicalUrl);
      const body = await finalBody(finding.canonicalUrl, page, ports, runtime, opts.timeoutMs);
      if (body !== undefined) {
        const { fingerprint, title } = digest(body);
        observation.ok = true;
        observation.fingerprint = fingerprint;
        observation.title = title;
        observation.finalUrl = cleanFinalUrl(body.finalUrl, canonicalUrl);
      }
    } catch {
      // A failed fetch leaves the page fields null.
    }
  }

  if (opts.archive)
    observation.snapshot = await snapshotOf(canonicalUrl, linkedAt, ports, runtime.signal);
  return observation;
}
