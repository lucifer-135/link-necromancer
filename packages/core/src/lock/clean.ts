/**
 * Cleaning of observations before they enter `links.lock`.
 *
 * Everything `mergeLock` and `updateLock` write must be accepted by
 * `parseLock`, or a user's own lock would lock them out (R6.5 exits 2). Page
 * titles, final URLs and blame dates come from the network or from git, so
 * each field is cleaned or dropped here with the same rules `parseLock`
 * applies. A URL that cannot be a lock key is skipped as a whole; surfaces
 * call `lockKeyProblem` to warn about it.
 *
 * Browser-safe: no Node built-ins.
 */

import { normalizeUrl } from "../normalize/index.js";
import { decodeSketch } from "./minhash.js";
import type { Fingerprint, LockObservation, LockSnapshot } from "./types.js";
import { LOCK_LIMITS } from "./validate.js";

const MIN_DATE_MS = Date.UTC(1990, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;
const CDX_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
/** C0/C1 controls and the Unicode bidi formatting characters (as in validate.ts). */
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Why `url` cannot be a lock key, or undefined when it can. */
export function lockKeyProblem(
  url: string,
): "url-length" | "url" | "url-scheme" | "credentials" | "not-canonical" | undefined {
  if (typeof url !== "string") return "url";
  if (url.length > LOCK_LIMITS.maxUrl) return "url-length";
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "url";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "url-scheme";
  if (u.username !== "" || u.password !== "") return "credentials";
  try {
    if (normalizeUrl(url) !== url) return "not-canonical";
  } catch {
    return "url";
  }
  return undefined;
}

/** Cuts `text` to at most `max` UTF-16 units without splitting a surrogate pair. */
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

/**
 * A page title the lock accepts: control and bidi characters removed,
 * whitespace collapsed, at most 300 characters. Null when nothing is left.
 */
export function cleanLockTitle(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw
    .replace(/\s+/g, " ")
    .replace(CONTROL_OR_BIDI, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const capped = capText(collapsed, LOCK_LIMITS.maxTitle).trim();
  return capped === "" ? null : capped;
}

/** `url` when the lock accepts it as `finalUrl` (http(s), at most 2048 characters), else null. */
function validFinalUrl(url: string | null): string | null {
  if (typeof url !== "string" || url.length > LOCK_LIMITS.maxUrl) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The final URL of a link as the lock may store it. A final URL can carry a
 * session or a token that a redirect added, so only what the link itself
 * already had is kept: credentials and the fragment are removed, and so is
 * every query parameter (name and value) that the link did not have. Null
 * when the result is not an http(s) URL of at most 2048 characters.
 */
export function cleanFinalUrl(finalUrl: string | null | undefined, linkUrl: string): string | null {
  if (typeof finalUrl !== "string") return null;
  let u: URL;
  try {
    u = new URL(finalUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  let linkPairs = new Set<string>();
  try {
    const link = new URL(linkUrl);
    linkPairs = new Set([...link.searchParams].map(([k, v]) => `${k}=${v}`));
  } catch {
    // A link that does not parse keeps no query parameters.
  }
  u.username = "";
  u.password = "";
  u.hash = "";
  const kept = [...u.searchParams].filter(([k, v]) => linkPairs.has(`${k}=${v}`));
  if (kept.length !== [...u.searchParams].length) {
    u.search = kept.length === 0 ? "" : new URLSearchParams(kept).toString();
  }
  return validFinalUrl(u.href);
}

/** The blame date when it lies in [1990-01-01, end of `today` + 1 day], else null. */
function cleanLinkedAt(d: Date | null, today: string): Date | null {
  if (!(d instanceof Date)) return null;
  const ms = d.getTime();
  const latest = Date.parse(`${today}T00:00:00.000Z`) + DAY_MS;
  if (Number.isNaN(ms) || ms < MIN_DATE_MS || !(ms <= latest)) return null;
  return d;
}

function cleanFingerprint(fp: Fingerprint | null): Fingerprint | null {
  if (fp === null || typeof fp !== "object") return null;
  const { shingleCount, sketch } = fp;
  if (fp.algorithm !== "minhash-v1" || fp.shingleSize !== 5 || fp.hashes !== 128) return null;
  if (typeof shingleCount !== "number" || !Number.isInteger(shingleCount)) return null;
  if (shingleCount < 0 || shingleCount > 10_000_000 || typeof sketch !== "string") return null;
  if (shingleCount === 0) {
    return sketch === ""
      ? { algorithm: "minhash-v1", shingleSize: 5, hashes: 128, shingleCount, sketch }
      : null;
  }
  try {
    decodeSketch(sketch);
  } catch {
    return null;
  }
  return { algorithm: "minhash-v1", shingleSize: 5, hashes: 128, shingleCount, sketch };
}

function validCdxTimestamp(s: string): boolean {
  const m = CDX_RE.exec(s);
  if (m === null) return false;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi &&
    date.getUTCSeconds() === se
  );
}

/** The snapshot when it has a valid timestamp and the URL the lock expects for `key`, else null. */
function cleanSnapshot(
  s: LockSnapshot | null | "not-queried",
  key: string,
): LockSnapshot | null | "not-queried" {
  if (s === "not-queried" || s === null) return s;
  if (typeof s !== "object" || typeof s.timestamp !== "string" || typeof s.url !== "string")
    return null;
  if (!validCdxTimestamp(s.timestamp)) return null;
  if (s.url !== `https://web.archive.org/web/${s.timestamp}/${key}`) return null;
  return { timestamp: s.timestamp, url: s.url };
}

/**
 * The observation with every field `parseLock` would reject cleaned or set
 * to null, or undefined when its URL cannot be a lock key at all.
 * `today` is the YYYY-MM-DD date the merge records.
 */
export function cleanObservation(obs: LockObservation, today: string): LockObservation | undefined {
  if (lockKeyProblem(obs.canonicalUrl) !== undefined) return undefined;
  const key = obs.canonicalUrl;
  return {
    canonicalUrl: key,
    linkedAt: cleanLinkedAt(obs.linkedAt, today),
    ok: obs.ok === true,
    finalUrl: validFinalUrl(obs.finalUrl),
    title: cleanLockTitle(obs.title),
    fingerprint: cleanFingerprint(obs.fingerprint),
    snapshot: cleanSnapshot(obs.snapshot, key),
  };
}
