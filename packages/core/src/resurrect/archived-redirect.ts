/**
 * Source 2: archived redirect.
 *
 * Asks the CDX API for 3xx captures of the original URL, inspects them
 * newest-first, reads `Location` from the raw capture, and checks that the
 * target verifies `alive` (and therefore not `vampire`).
 *
 * A re-registered domain may have redirected every page to some other site,
 * and the archive records that too. So only a permanent redirect (301 or 308,
 * in both the CDX listing and the raw capture) to the original registrable
 * domain is proposed at 0.90 for automatic application. Any other redirect,
 * including every temporary one (302, 303, 307: login and region pages), is
 * a suggestion at 0.60 that is never applied. Captures newer than a known
 * takeover date are not used at all.
 *
 * The first auto-applicable target wins; otherwise the newest suggestion is
 * returned.
 */

import type { FixCandidate } from "../types.js";
import type { FixSourceFn } from "./types.js";
import {
  cdxQuery,
  fetchCapture,
  headerValue,
  isValidTimestamp,
  toCdxTimestamp,
  unwrapArchiveUrl,
} from "./archive.js";
import {
  isAcceptableTarget,
  knownTakeoverDate,
  parseHttpUrl,
  registrableDomain,
  withFindingFragment,
} from "./url-utils.js";

export const ARCHIVED_REDIRECT_CONFIDENCE = 0.9;
/** Confidence of a redirect that is not permanent or leaves the domain. */
export const ARCHIVED_REDIRECT_SUGGESTION_CONFIDENCE = 0.6;

/** Most captures inspected per finding; each one costs a paced Wayback request. */
export const MAX_REDIRECT_CAPTURES = 5;

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const PERMANENT_STATUSES = new Set([301, 308]);

export const archivedRedirect: FixSourceFn = async (ctx) => {
  const original = ctx.finding.canonicalUrl;
  const originalDomain = registrableDomain(original);
  const takeover = knownTakeoverDate(ctx.finding);
  const cutoff = takeover ? toCdxTimestamp(takeover) : undefined;

  const captures = await cdxQuery(ctx, original, {
    statusFilter: REDIRECT_STATUSES,
    sort: "newest",
    limit: MAX_REDIRECT_CAPTURES * 2,
  });

  const ordered = captures
    .filter((c) => c.status >= 300 && c.status < 400 && isValidTimestamp(c.timestamp))
    .filter((c) => cutoff === undefined || c.timestamp <= cutoff)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, MAX_REDIRECT_CAPTURES);

  const tried = new Set<string>();
  let suggestion: FixCandidate | null = null;
  for (const capture of ordered) {
    let location: string | undefined;
    let status: number;
    try {
      const raw = await fetchCapture(ctx, capture.timestamp, capture.url || original);
      status = raw.status;
      if (status < 300 || status >= 400) continue;
      location = headerValue(raw.headers, "location");
    } catch {
      continue;
    }
    if (!location) continue;

    const parsed = parseHttpUrl(location.trim(), original);
    if (!parsed) continue;
    const target = unwrapArchiveUrl(parsed) ?? parsed.toString();

    const autoApply =
      PERMANENT_STATUSES.has(status) &&
      PERMANENT_STATUSES.has(capture.status) &&
      originalDomain !== null &&
      registrableDomain(target) === originalDomain;
    if (!autoApply && suggestion) continue;

    const key = `${autoApply ? "auto" : "suggest"} ${target}`;
    if (tried.has(key)) continue;
    tried.add(key);

    if (!(await isAcceptableTarget(ctx, target))) continue;
    const candidate: FixCandidate = {
      url: withFindingFragment(target, ctx.finding),
      confidence: autoApply ? ARCHIVED_REDIRECT_CONFIDENCE : ARCHIVED_REDIRECT_SUGGESTION_CONFIDENCE,
      source: "archived-redirect",
      autoApply,
    };
    if (autoApply) return candidate;
    suggestion = candidate;
  }
  return suggestion;
};
