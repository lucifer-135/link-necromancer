/**
 * Pure merge and update of `links.lock` with fresh observations.
 *
 * Both functions return new objects and never mutate their inputs.
 */

import { cleanObservation } from "./clean.js";
import type { LockEntry, LockFile, LockObservation } from "./types.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** parseLock rejects dates before 1990-01-01, so `today` cannot be earlier. */
const MIN_DAY_MS = Date.UTC(1990, 0, 1);

function assertDay(today: string): void {
  const ms = DAY_RE.test(today) ? Date.parse(`${today}T00:00:00.000Z`) : NaN;
  if (Number.isNaN(ms) || ms < MIN_DAY_MS || new Date(ms).toISOString().slice(0, 10) !== today) {
    throw new RangeError(`today must be a YYYY-MM-DD date from 1990-01-01, got ${JSON.stringify(today)}`);
  }
}

/**
 * Observations cleaned so that everything written passes parseLock; those
 * whose URL cannot be a lock key are left out (see `lockKeyProblem`).
 */
function cleanAll(observed: readonly LockObservation[], today: string): LockObservation[] {
  const out: LockObservation[] = [];
  for (const obs of observed) {
    const clean = cleanObservation(obs, today);
    if (clean !== undefined) out.push(clean);
  }
  return out;
}

function emptyEntry(): LockEntry {
  return { linkedAt: null, recordedAt: null, finalUrl: null, title: null, fingerprint: null, snapshot: null };
}

function copyEntry(e: LockEntry): LockEntry {
  return {
    linkedAt: e.linkedAt,
    recordedAt: e.recordedAt,
    finalUrl: e.finalUrl,
    title: e.title,
    fingerprint: e.fingerprint === null ? null : { ...e.fingerprint },
    snapshot: e.snapshot === null ? null : { ...e.snapshot },
  };
}

function isoOrNull(d: Date | null): string | null {
  return d === null || Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Fill-only merge (R1.5, R1.6). A non-null field is never changed. A null
 * field is filled when the observation has a value; page-derived fields are
 * used only from `ok` observations (R1.4). Filling `fingerprint` also sets
 * `recordedAt` to `today`. A snapshot of `'not-queried'` or `null` leaves the
 * entry's snapshot as it is.
 *
 * `prune` is the set of URLs in the Selection; entries outside it are
 * removed. With `prune: null` entries are only added and filled.
 *
 * Observations are cleaned first (src/lock/clean.ts), so the result always
 * passes `parseLock`.
 */
export function mergeLock(
  lock: LockFile,
  observed: readonly LockObservation[],
  opts: { prune: ReadonlySet<string> | null; today: string },
): LockFile {
  assertDay(opts.today);
  const links = new Map<string, LockEntry>();
  for (const [key, entry] of lock.links) {
    if (opts.prune === null || opts.prune.has(key)) links.set(key, copyEntry(entry));
  }
  for (const obs of cleanAll(observed, opts.today)) {
    const e = links.get(obs.canonicalUrl) ?? emptyEntry();
    if (e.linkedAt === null) e.linkedAt = isoOrNull(obs.linkedAt);
    if (obs.ok) {
      if (e.fingerprint === null && obs.fingerprint !== null) {
        e.fingerprint = { ...obs.fingerprint };
        e.recordedAt = opts.today;
      }
      if (e.finalUrl === null) e.finalUrl = obs.finalUrl;
      if (e.title === null) e.title = obs.title;
    }
    if (e.snapshot === null && obs.snapshot !== null && obs.snapshot !== "not-queried") {
      e.snapshot = { ...obs.snapshot };
    }
    links.set(obs.canonicalUrl, e);
  }
  return { lockfileVersion: 1, links };
}

/**
 * Re-observe and replace (R4.4–R4.6). An `ok` observation replaces the
 * page fields and sets `recordedAt` to `today`. The blame date is replaced
 * only when the observation has one, and a `'not-queried'` snapshot keeps
 * the previous snapshot. An observation that is not `ok` (including a page
 * observePage did not verify as the one linked) keeps the previous values
 * and its URL is listed in `failed` (sorted, unique).
 */
export function updateLock(
  lock: LockFile,
  observed: readonly LockObservation[],
  today: string,
): { lock: LockFile; failed: string[] } {
  assertDay(today);
  const links = new Map<string, LockEntry>();
  for (const [key, entry] of lock.links) links.set(key, copyEntry(entry));
  const failed = new Set<string>();
  for (const obs of cleanAll(observed, today)) {
    if (!obs.ok) {
      failed.add(obs.canonicalUrl);
      continue;
    }
    const prev = links.get(obs.canonicalUrl);
    links.set(obs.canonicalUrl, {
      linkedAt: isoOrNull(obs.linkedAt) ?? prev?.linkedAt ?? null,
      recordedAt: obs.fingerprint === null ? null : today,
      finalUrl: obs.finalUrl,
      title: obs.title,
      fingerprint: obs.fingerprint === null ? null : { ...obs.fingerprint },
      snapshot:
        obs.snapshot === "not-queried"
          ? (prev?.snapshot ?? null)
          : obs.snapshot === null
            ? null
            : { ...obs.snapshot },
    });
  }
  // A URL that failed once keeps its previous values even if another
  // observation of it succeeded, so a flaky page is never half-updated.
  for (const url of failed) {
    const prev = lock.links.get(url);
    if (prev === undefined) links.delete(url);
    else links.set(url, copyEntry(prev));
  }
  return {
    lock: { lockfileVersion: 1, links },
    failed: [...failed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}
