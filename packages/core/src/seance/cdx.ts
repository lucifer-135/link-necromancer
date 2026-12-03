/**
 * CDX helpers for the séance.
 *
 * The CDX Server URL itself is built by the WaybackClient (`buildCdxUrl` in
 * ports/wayback-impl.ts); this module chooses the query options and ranks the
 * captures the archive returns. The archive's answer is not trusted to honour
 * the filters, so status, timestamp and window are checked again here.
 *
 * Call `ports.wayback.cdxQuery` and `fetchCapture` directly. The production
 * client takes the single web.archive.org slot and retries 429 itself;
 * wrapping it in `Scheduler.run('web.archive.org', ...)` would deadlock.
 *
 * Pure and browser-safe: type-only imports, no Node built-ins.
 */

import type { CdxCapture, CdxQueryOptions, WaybackClient } from "../ports/wayback.js";

/** Captures farther than this from linkedAt are not used (R8.2). */
export const SEANCE_WINDOW_DAYS = 365;
/** Captures requested from CDX; more than are tried, since some get filtered out. */
export const SEANCE_CDX_LIMIT = 10;
/** Most captures fetched for one séance before giving up. */
export const SEANCE_MAX_CAPTURE_ATTEMPTS = 3;

const DAY_MS = 86_400_000;
const CAPTURE_BASE = "https://web.archive.org/web/";

// ── Timestamps ────────────────────────────────────────────────────────────────

/** Formats a Date as a CDX timestamp (YYYYMMDDHHmmss, UTC). */
export function toCdxTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

/** Parses a CDX timestamp (YYYYMMDDHHmmss, UTC); undefined when malformed. */
export function parseCdxTimestamp(ts: string): Date | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(ts);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const valid =
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi &&
    date.getUTCSeconds() === s;
  return valid ? date : undefined;
}

/** `https://web.archive.org/web/<timestamp>id_/<url>` (R8.3). */
export function rawCaptureUrl(timestamp: string, url: string): string {
  return `${CAPTURE_BASE}${timestamp}id_/${url}`;
}

// ── Séance query near linkedAt ────────────────────────────────────────────────

/** CDX options for the séance: 200 captures closest to linkedAt, ±365 days. */
export function seanceCdxOptions(linkedAt: Date): CdxQueryOptions {
  return {
    statusFilter: [200],
    nearDate: new Date(linkedAt.getTime()),
    windowDays: SEANCE_WINDOW_DAYS,
    sort: "closest",
    limit: SEANCE_CDX_LIMIT,
  };
}

/**
 * Usable captures ordered by distance from linkedAt (earlier first on ties):
 * status 200, valid timestamp, within `windowDays`, one per timestamp.
 */
export function rankCapturesNear(
  captures: readonly CdxCapture[],
  linkedAt: Date,
  windowDays: number = SEANCE_WINDOW_DAYS,
): CdxCapture[] {
  const origin = linkedAt.getTime();
  if (!Number.isFinite(origin)) return [];
  const maxDistance = windowDays * DAY_MS;
  const seen = new Set<string>();
  const ranked: Array<{ capture: CdxCapture; time: number; distance: number }> = [];
  for (const capture of captures) {
    if (capture.status !== 200 || seen.has(capture.timestamp)) continue;
    const when = parseCdxTimestamp(capture.timestamp);
    if (!when) continue;
    const time = when.getTime();
    const distance = Math.abs(time - origin);
    if (distance > maxDistance) continue;
    seen.add(capture.timestamp);
    ranked.push({ capture, time, distance });
  }
  ranked.sort((a, b) => a.distance - b.distance || a.time - b.time);
  return ranked.map((r) => r.capture);
}

// ── Confidence ────────────────────────────────────────────────────────────────

/**
 * `1 - min(daysDiff, 365) / 365`: 1 when the snapshot is on linkedAt, 0 at
 * 365 days or more. 0 when either date is unknown.
 */
export function closeness(linkedAt: Date | undefined, snapshotTimestamp: string): number {
  const snapshot = parseCdxTimestamp(snapshotTimestamp);
  if (!linkedAt || !snapshot || !Number.isFinite(linkedAt.getTime())) return 0;
  const days = Math.abs(snapshot.getTime() - linkedAt.getTime()) / DAY_MS;
  return 1 - Math.min(days, SEANCE_WINDOW_DAYS) / SEANCE_WINDOW_DAYS;
}

/** Séance confidence `0.5 + 0.5 * drift * closeness` (R8.7); drift clamped to [0, 1]. */
export function seanceConfidence(drift: number, linkedAt: Date | undefined, snapshotTimestamp: string): number {
  const d = Number.isNaN(drift) ? 0 : Math.min(1, Math.max(0, drift));
  return 0.5 + 0.5 * d * closeness(linkedAt, snapshotTimestamp);
}

// ── Captures before a date (R8.13) ────────────────────────────────────────────

/** CDX options for 200 captures strictly before `before`, newest first. */
export function beforeCdxOptions(before: Date, limit = 5): CdxQueryOptions {
  return { statusFilter: [200], before: new Date(before.getTime()), sort: "newest", limit };
}

/** 200 captures with a valid timestamp strictly before `before`, newest first. */
export function capturesBefore(captures: readonly CdxCapture[], before: Date): CdxCapture[] {
  const limit = before.getTime();
  const kept: Array<{ capture: CdxCapture; time: number }> = [];
  for (const capture of captures) {
    if (capture.status !== 200) continue;
    const when = parseCdxTimestamp(capture.timestamp);
    if (!when || !(when.getTime() < limit)) continue;
    kept.push({ capture, time: when.getTime() });
  }
  kept.sort((a, b) => b.time - a.time);
  return kept.map((k) => k.capture);
}

/**
 * Newest 200 capture of `url` before `before` (e.g. before a domain changed
 * owner), or null when there is none or the archive request fails.
 */
export async function findCaptureBefore(
  wayback: WaybackClient,
  url: string,
  before: Date,
): Promise<CdxCapture | null> {
  try {
    const captures = await wayback.cdxQuery(url, beforeCdxOptions(before));
    return capturesBefore(captures, before)[0] ?? null;
  } catch {
    return null;
  }
}
