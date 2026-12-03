/**
 * Wayback helpers for the resurrection sources.
 *
 * Calls go straight to `ports.wayback`. The production client takes the
 * process-wide single web.archive.org slot itself (1 concurrent, 2 s gap,
 * backoff on 429), so wrapping it in `Scheduler.run('web.archive.org', ...)`
 * as well would wait forever for the slot it already holds.
 */

import type { CaptureResponse, CdxCapture, CdxQueryOptions } from "../ports/index.js";
import type { ResurrectContext } from "./types.js";
import { parseHttpUrl } from "./url-utils.js";

export const WAYBACK_HOST = "web.archive.org";

const TIMESTAMP_RE = /^\d{14}$/;

export function isValidTimestamp(ts: string): boolean {
  return TIMESTAMP_RE.test(ts);
}

/** `YYYYMMDDHHmmss` in UTC, comparable with CDX timestamps as strings. */
export function toCdxTimestamp(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

export function cdxQuery(
  ctx: ResurrectContext,
  url: string,
  options: CdxQueryOptions,
): Promise<CdxCapture[]> {
  return ctx.ports.wayback.cdxQuery(url, options);
}

export function fetchCapture(ctx: ResurrectContext, timestamp: string, url: string): Promise<CaptureResponse> {
  return ctx.ports.wayback.fetchCapture(timestamp, url);
}

/** Human-facing Wayback URL (not the raw `id_` form). */
export function snapshotUrl(timestamp: string, url: string): string {
  return `https://${WAYBACK_HOST}/web/${timestamp}/${url}`;
}

const ARCHIVE_PATH_RE = /^\/web\/\d{1,14}[a-z_]*\/(.+)$/i;

/**
 * If `u` is a Wayback archive URL, returns the original URL it wraps;
 * otherwise returns null.
 */
export function unwrapArchiveUrl(u: URL): string | null {
  if (u.hostname.toLowerCase() !== WAYBACK_HOST) return null;
  const m = ARCHIVE_PATH_RE.exec(u.pathname + u.search);
  if (!m?.[1]) return null;
  const inner = parseHttpUrl(m[1]);
  return inner ? inner.toString() : null;
}

/** Case-insensitive header lookup. */
export function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted) return v;
  }
  return undefined;
}
