/**
 * One fresh observation of a page for `links.lock` (R1.2–R1.4, R1.7, R1.8).
 *
 * 1. The classifier checks the URL with the link date: DNS, HTTP, soft-404,
 *    parked, re-registration and, with `archive` and a known `linkedAt`, the
 *    séance. Its verdict and reason code go on the observation.
 * 2. The page counts as `ok` only when it is verified as what the author
 *    linked: verdict `alive` or `wanderer` (with `acceptContentDrift`, also
 *    `zombie/content-drift` when no other dead candidate is present). A
 *    séance that did not run brings no evidence, so the other checks decide;
 *    an unverified re-registration is a vampire and is never `ok`.
 * 3. When the page is `ok` and the final answer is 200 with `text/html` or
 *    `text/plain`, the checked body (or, when it was not kept, one
 *    `guardedFetch` of the final URL) gives the main text, its MinHash
 *    fingerprint and the page title. A 200 page that is not `ok` gets
 *    `notVerified` and null page fields.
 * 4. With `archive`, one CDX query asks for the 200 capture closest to
 *    `linkedAt` (or the newest). A failed query gives `'not-queried'`, which
 *    the merge treats as "leave as is".
 *
 * Every request goes through the SSRF guard and the scheduler. The page text
 * never leaves this function: the observation holds only the fingerprint,
 * the cleaned title and the cleaned final URL. Never throws for network
 * problems.
 */

import { createClassifier, resolveValidConfig, type PageCheck } from "../check/index.js";
import { BROWSER_ACCEPT, DEFAULT_USER_AGENT } from "../check/http-check.js";
import { guardedFetch } from "../check/ssrf.js";
import type { SeanceConfig } from "../config.js";
import type { Ports } from "../ports/index.js";
import type { CdxQueryOptions } from "../ports/wayback.js";
import type { Runtime } from "../runtime.js";
import { documentTitle, extractMainText, parseDocument } from "../seance/readability.js";
import type { Finding } from "../types.js";
import { cleanFinalUrl, cleanLockTitle } from "./clean.js";
import { sketchText } from "./minhash.js";
import type { Fingerprint, LockObservation, LockSnapshot } from "./types.js";

export type ObserveRuntime = Required<Pick<Runtime, "cache" | "scheduler">> & {
  signal?: AbortSignal;
};

export interface ObserveOptions {
  /** Query the Wayback Machine for a snapshot, and run the séance when `linkedAt` is known. */
  archive: boolean;
  /** Per-request timeout in ms. */
  timeoutMs: number;
  /** Séance settings (`driftThreshold`); `enabled` follows `archive`. */
  seance?: SeanceConfig;
  /**
   * A person has looked at the page (`necro lock --update <url>`): record a
   * page whose only problem is `zombie/content-drift` as it is now.
   */
  acceptContentDrift?: boolean;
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
      headers: { "User-Agent": DEFAULT_USER_AGENT, Accept: BROWSER_ACCEPT },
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

const DEAD = new Set(["vampire", "ghost", "zombie"]);

/**
 * True when the check shows the page is what the author linked: alive or
 * wanderer, or, when accepted, content drift as the only dead candidate.
 */
function verified(finding: Finding, acceptContentDrift: boolean): boolean {
  if (finding.verdict === "alive" || finding.verdict === "wanderer") return true;
  if (!acceptContentDrift || finding.reasonCode !== "content-drift") return false;
  return finding.candidates.every((c) => !DEAD.has(c.verdict) || c.reasonCode === "content-drift");
}

function validDate(d: Date | null): Date | undefined {
  return d !== null && Number.isFinite(d.getTime()) ? d : undefined;
}

/** The check of one URL: Steps 1–8, the séance when allowed, and Phase C. */
async function check(
  canonicalUrl: string,
  linkedAt: Date | undefined,
  ports: Ports,
  runtime: ObserveRuntime,
  opts: ObserveOptions,
): Promise<{ finding: Finding; page: PageCheck }> {
  const config = resolveValidConfig({
    seance: { ...opts.seance, enabled: opts.archive },
    timeoutMs: opts.timeoutMs,
  });
  const classifier = createClassifier(ports, {
    config,
    scheduler: runtime.scheduler,
    cache: runtime.cache,
    ...(runtime.signal ? { signal: runtime.signal } : {}),
  });
  const { finding, page } = await classifier.classify(canonicalUrl, undefined, [], linkedAt);
  // Without a séance result the other checks decide (applySeance with ran: false).
  const seance =
    opts.archive && linkedAt !== undefined && page.pageChecks
      ? await classifier.seance(canonicalUrl, page, linkedAt)
      : { ran: false };
  return { finding: classifier.resolve(finding, seance, linkedAt), page };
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

  let checked: { finding: Finding; page: PageCheck } | undefined;
  try {
    checked = await check(canonicalUrl, validDate(linkedAt), ports, runtime, opts);
  } catch {
    checked = undefined;
  }

  if (checked !== undefined && !runtime.signal?.aborted) {
    const { finding, page } = checked;
    observation.verdict = finding.verdict;
    observation.reasonCode = finding.reasonCode;
    const answered = finding.verdict !== "unknown" && finding.evidence.httpStatus === 200;
    if (answered && !verified(finding, opts.acceptContentDrift === true)) {
      observation.notVerified = true;
    } else if (answered) {
      try {
        const body = await finalBody(canonicalUrl, page, ports, runtime, opts.timeoutMs);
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
  }

  if (opts.archive)
    observation.snapshot = await snapshotOf(canonicalUrl, linkedAt, ports, runtime.signal);
  return observation;
}
