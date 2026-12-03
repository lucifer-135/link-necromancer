/**
 * Small URL helpers used by every resurrection source.
 */

import { urlRegistrableDomain } from "../domain.js";
import { normalizeUrl } from "../normalize/index.js";
import type { Finding } from "../types.js";
import type { ResurrectContext } from "./types.js";

/** Parses `raw` (optionally relative to `base`) and accepts only http(s). */
export function parseHttpUrl(raw: string, base?: string): URL | null {
  let u: URL;
  try {
    u = base === undefined ? new URL(raw) : new URL(raw, base);
  } catch {
    return null;
  }
  return u.protocol === "http:" || u.protocol === "https:" ? u : null;
}

/**
 * eTLD+1 of a URL's host, private suffixes counted (so `alice.github.io` and
 * `bob.github.io` are different sites); the hostname for IPs. Null when the
 * URL is not http(s).
 */
export function registrableDomain(url: string): string | null {
  return urlRegistrableDomain(url);
}

/** True for `https://host/` with no path and no query. */
export function isSiteRoot(url: string): boolean {
  const u = parseHttpUrl(url);
  if (!u) return false;
  return (u.pathname === "/" || u.pathname === "") && u.search === "";
}

/** Canonical comparison key: normalized and fragment-free. */
export function urlKey(url: string): string {
  try {
    return normalizeUrl(url);
  } catch {
    return url;
  }
}

export function stripFragment(url: string): string {
  const i = url.indexOf("#");
  return i === -1 ? url : url.slice(0, i);
}

/**
 * Re-attaches the finding's fragment so the replacement still points at the
 * same section. Not done for `fragment-missing`, where the anchor is the
 * problem, or when the candidate already carries its own fragment.
 */
export function withFindingFragment(url: string, finding: Finding): string {
  if (!finding.fragment || finding.reasonCode === "fragment-missing") return url;
  if (url.includes("#")) return url;
  return `${url}#${finding.fragment}`;
}

/** Earliest known `linkedAt` across the finding's occurrences. */
export function earliestLinkedAt(finding: Finding): Date | undefined {
  let best: Date | undefined;
  for (const o of finding.occurrences) {
    if (o.linkedAt && (!best || o.linkedAt.getTime() < best.getTime())) best = o.linkedAt;
  }
  return best;
}

/**
 * The date the domain is known to have changed hands: the RDAP registration
 * date, but only when it is after linkedAt (or linkedAt is unknown). A
 * registration older than the link is the original owner's, not a takeover.
 * `linkedAt` defaults to the earliest occurrence date.
 */
export function knownTakeoverDate(finding: Finding, linkedAt: Date | undefined = earliestLinkedAt(finding)): Date | undefined {
  const registered = finding.evidence.rdapRegistrationDate;
  if (!registered) return undefined;
  return !linkedAt || registered.getTime() > linkedAt.getTime() ? registered : undefined;
}

/** The link date for a resurrection call: occurrence dates, else `ctx.linkedAt`. */
export function contextLinkedAt(ctx: Pick<ResurrectContext, "finding" | "linkedAt">): Date | undefined {
  return earliestLinkedAt(ctx.finding) ?? ctx.linkedAt;
}

/** `knownTakeoverDate` measured against `contextLinkedAt`. */
export function contextTakeoverDate(ctx: Pick<ResurrectContext, "finding" | "linkedAt">): Date | undefined {
  return knownTakeoverDate(ctx.finding, contextLinkedAt(ctx));
}

/**
 * Checks that `target` may replace the finding's URL: http(s), different from
 * the original, not a site root (unless the original was one), and verified
 * `alive` on a domain that has not shown up as `vampire`.
 */
export async function isAcceptableTarget(ctx: ResurrectContext, target: string): Promise<boolean> {
  const u = parseHttpUrl(target);
  if (!u) return false;
  const bare = stripFragment(u.toString());
  const original = ctx.finding.canonicalUrl;
  if (urlKey(bare) === urlKey(original)) return false;
  if (isSiteRoot(bare) && !isSiteRoot(original)) return false;

  const domain = registrableDomain(bare);
  if (domain !== null && ctx.vampireDomains.has(domain)) return false;

  const result = await ctx.verify(bare);
  if (!result || result.verdict !== "alive") return false;
  return domain === null || !ctx.vampireDomains.has(domain);
}
