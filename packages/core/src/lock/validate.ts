/**
 * Reader for `links.lock`. The lock is untrusted input (R6).
 *
 * Order of checks: size, UTF-8 decoding in fatal mode, `JSON.parse`,
 * duplicate keys, root shape, `lockfileVersion`, entry count, then each key
 * and field. Unknown fields are rejected at every level, and entries go into
 * a `Map` so keys such as `__proto__` are plain data.
 *
 * Every failure throws `LockError` with a JSON path and a rule name.
 */

import { normalizeUrl } from "../normalize/index.js";
import { LockError } from "./error.js";
import { decodeSketch } from "./minhash.js";
import { serializeLock } from "./serialize.js";
import type { Fingerprint, LockEntry, LockFile, LockSnapshot } from "./types.js";

export { LockError } from "./error.js";

export const LOCK_LIMITS = {
  maxBytes: 16 * 1024 * 1024,
  maxEntries: 10_000,
  maxUrl: 2048,
  maxTitle: 300,
} as const;

const MIN_DATE_MS = Date.UTC(1990, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CDX_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
/** C0/C1 controls and the Unicode bidi formatting characters. */
const FORBIDDEN_TITLE_RE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const ROOT_FIELDS = ["links", "lockfileVersion"] as const;
const ENTRY_FIELDS = ["finalUrl", "fingerprint", "linkedAt", "recordedAt", "snapshot", "title"] as const;
const FINGERPRINT_FIELDS = ["algorithm", "hashes", "shingleCount", "shingleSize", "sketch"] as const;
const SNAPSHOT_FIELDS = ["timestamp", "url"] as const;

type Obj = Record<string, unknown>;

function fail(path: string, rule: string, message: string): never {
  throw new LockError(message, path, rule);
}

function linkPath(key: string): string {
  return `$.links[${JSON.stringify(key)}]`;
}

function childPath(parent: string, key: string): string {
  if (parent === "$.links") return linkPath(key);
  return IDENT_RE.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

function isObject(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function own(o: Obj, key: string): unknown {
  return Object.getOwnPropertyDescriptor(o, key)?.value;
}

function expectObject(v: unknown, path: string): Obj {
  if (!isObject(v)) fail(path, "type", "expected an object");
  return v;
}

function checkFields(o: Obj, path: string, allowed: readonly string[]): void {
  for (const key of Object.keys(o)) {
    if (!allowed.includes(key)) fail(childPath(path, key), "unknown-field", "unknown field");
  }
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(o, key)) {
      fail(childPath(path, key), "required", "missing field");
    }
  }
}

function expectString(v: unknown, path: string): string {
  if (typeof v !== "string") fail(path, "type", "expected a string");
  return v;
}

/**
 * Reject duplicate object keys. `JSON.parse` keeps the last one silently,
 * which would let a reviewer see one entry while the reader uses another.
 * Runs only on text that `JSON.parse` already accepted.
 */
function checkDuplicateKeys(text: string): void {
  type Frame =
    | { kind: "object"; path: string; keys: Set<string>; key: string; expectKey: boolean }
    | { kind: "array"; path: string; index: number };
  const stack: Frame[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (c === '"') {
      let k = i + 1;
      while (k < text.length && text[k] !== '"') k += text[k] === "\\" ? 2 : 1;
      if (top !== undefined && top.kind === "object" && top.expectKey) {
        const key = JSON.parse(text.slice(i, k + 1)) as string;
        if (top.keys.has(key)) fail(top.path, "duplicate-key", `duplicate key ${JSON.stringify(key)}`);
        top.keys.add(key);
        top.key = key;
        top.expectKey = false;
      }
      i = k + 1;
      continue;
    }
    if (c === "{" || c === "[") {
      const path =
        top === undefined
          ? "$"
          : top.kind === "object"
            ? childPath(top.path, top.key)
            : `${top.path}[${top.index}]`;
      stack.push(
        c === "{"
          ? { kind: "object", path, keys: new Set(), key: "", expectKey: true }
          : { kind: "array", path, index: 0 },
      );
    } else if (c === "}" || c === "]") {
      stack.pop();
    } else if (c === "," && top !== undefined) {
      if (top.kind === "object") top.expectKey = true;
      else top.index++;
    }
    i++;
  }
}

function checkUrlString(v: unknown, path: string): string {
  const s = expectString(v, path);
  if (s.length > LOCK_LIMITS.maxUrl) fail(path, "url-length", "URL is too long");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    fail(path, "url", "not a URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    fail(path, "url-scheme", "URL is not http(s)");
  }
  return s;
}

function checkKey(key: string): void {
  const path = linkPath(key);
  checkUrlString(key, path);
  const u = new URL(key);
  if (u.username !== "" || u.password !== "") fail(path, "credentials", "URL contains credentials");
  let canonical: string;
  try {
    canonical = normalizeUrl(key);
  } catch {
    fail(path, "url", "URL cannot be normalized");
  }
  if (canonical !== key) fail(path, "not-canonical", "key differs from its canonical form");
}

function checkRange(ms: number, path: string, now: Date): void {
  if (ms < MIN_DATE_MS || ms > now.getTime() + DAY_MS) {
    fail(path, "date-range", "date is outside [1990-01-01, now + 1 day]");
  }
}

function checkIsoDate(v: unknown, path: string, now: Date): string | null {
  if (v === null) return null;
  const s = expectString(v, path);
  const ms = ISO_RE.test(s) ? Date.parse(s) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString() !== s) {
    fail(path, "date", "expected an ISO 8601 UTC date with milliseconds");
  }
  checkRange(ms, path, now);
  return s;
}

function checkDay(v: unknown, path: string, now: Date): string | null {
  if (v === null) return null;
  const s = expectString(v, path);
  const ms = DAY_RE.test(s) ? Date.parse(`${s}T00:00:00.000Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== s) {
    fail(path, "date", "expected a YYYY-MM-DD date");
  }
  checkRange(ms, path, now);
  return s;
}

function checkTitle(v: unknown, path: string): string | null {
  if (v === null) return null;
  const s = expectString(v, path);
  if (s.length > LOCK_LIMITS.maxTitle) fail(path, "title-length", "title is too long");
  if (FORBIDDEN_TITLE_RE.test(s)) fail(path, "title-chars", "title has a control or bidi character");
  return s;
}

function checkFingerprint(v: unknown, path: string): Fingerprint | null {
  if (v === null) return null;
  const o = expectObject(v, path);
  checkFields(o, path, FINGERPRINT_FIELDS);
  if (own(o, "algorithm") !== "minhash-v1") fail(`${path}.algorithm`, "fingerprint", "unknown algorithm");
  if (own(o, "shingleSize") !== 5) fail(`${path}.shingleSize`, "fingerprint", "shingleSize must be 5");
  if (own(o, "hashes") !== 128) fail(`${path}.hashes`, "fingerprint", "hashes must be 128");
  const count = own(o, "shingleCount");
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 10_000_000) {
    fail(`${path}.shingleCount`, "shingle-count", "shingleCount must be an integer in 0..10000000");
  }
  const sketchPath = `${path}.sketch`;
  const sketch = expectString(own(o, "sketch"), sketchPath);
  if (count === 0) {
    if (sketch !== "") fail(sketchPath, "sketch", "sketch must be empty when shingleCount is 0");
  } else {
    try {
      decodeSketch(sketch);
    } catch (err) {
      if (err instanceof LockError) fail(sketchPath, "sketch", err.message);
      throw err;
    }
  }
  return { algorithm: "minhash-v1", shingleSize: 5, hashes: 128, shingleCount: count, sketch };
}

function validCdxTimestamp(s: string): boolean {
  const m = CDX_RE.exec(s);
  if (m === null) return false;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number) as [number, number, number, number, number, number];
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

function checkSnapshot(v: unknown, path: string, key: string): LockSnapshot | null {
  if (v === null) return null;
  const o = expectObject(v, path);
  checkFields(o, path, SNAPSHOT_FIELDS);
  const timestamp = expectString(own(o, "timestamp"), `${path}.timestamp`);
  if (!validCdxTimestamp(timestamp)) {
    fail(`${path}.timestamp`, "timestamp", "expected a 14-digit timestamp forming a valid date");
  }
  const url = expectString(own(o, "url"), `${path}.url`);
  if (url !== `https://web.archive.org/web/${timestamp}/${key}`) {
    fail(`${path}.url`, "snapshot-url", "snapshot URL does not match the timestamp and key");
  }
  return { timestamp, url };
}

function checkEntry(v: unknown, key: string, now: Date): LockEntry {
  const path = linkPath(key);
  const o = expectObject(v, path);
  checkFields(o, path, ENTRY_FIELDS);
  const linkedAt = checkIsoDate(own(o, "linkedAt"), `${path}.linkedAt`, now);
  const recordedAt = checkDay(own(o, "recordedAt"), `${path}.recordedAt`, now);
  const finalUrlRaw = own(o, "finalUrl");
  const finalUrl = finalUrlRaw === null ? null : checkUrlString(finalUrlRaw, `${path}.finalUrl`);
  const title = checkTitle(own(o, "title"), `${path}.title`);
  const fingerprint = checkFingerprint(own(o, "fingerprint"), `${path}.fingerprint`);
  const snapshot = checkSnapshot(own(o, "snapshot"), `${path}.snapshot`, key);
  if ((recordedAt === null) !== (fingerprint === null)) {
    fail(`${path}.recordedAt`, "recorded-at", "recordedAt must be null exactly when fingerprint is null");
  }
  return { linkedAt, recordedAt, finalUrl, title, fingerprint, snapshot };
}

/** Parse and validate lock bytes; throws LockError on any problem. */
export function parseLock(bytes: Uint8Array, now: Date): LockFile {
  if (bytes.length > LOCK_LIMITS.maxBytes) fail("$", "max-bytes", "lock file is larger than 16 MiB");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("$", "utf8", "lock file is not valid UTF-8");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail("$", "json", "lock file is not valid JSON");
  }
  checkDuplicateKeys(text);

  const root = expectObject(value, "$");
  checkFields(root, "$", ROOT_FIELDS);
  if (own(root, "lockfileVersion") !== 1) fail("$.lockfileVersion", "version", "lockfileVersion must be 1");
  const links = expectObject(own(root, "links"), "$.links");
  const keys = Object.keys(links);
  if (keys.length > LOCK_LIMITS.maxEntries) {
    fail("$.links", "max-entries", `more than ${LOCK_LIMITS.maxEntries} entries`);
  }

  const out = new Map<string, LockEntry>();
  for (const key of keys) {
    checkKey(key);
    out.set(key, checkEntry(own(links, key), key, now));
  }
  return { lockfileVersion: 1, links: out };
}

/** True when `bytes` are exactly the canonical serialization of `lock`. */
export function isCanonical(bytes: Uint8Array, lock: LockFile): boolean {
  const expected = new TextEncoder().encode(serializeLock(lock));
  if (expected.length !== bytes.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] !== bytes[i]) return false;
  }
  return true;
}
