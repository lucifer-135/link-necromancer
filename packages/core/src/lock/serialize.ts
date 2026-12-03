/**
 * Canonical serialization of `links.lock` (browser-safe: no Node built-ins).
 *
 * Object keys are inserted in sorted order (UTF-16 code units, never
 * `localeCompare`) at every level, then `JSON.stringify(value, null, 2)` is
 * called and one `\n` appended. Dates are already strings and the only
 * numbers are integers, so the bytes depend only on the entry values.
 */

import type { LockEntry, LockFile } from "./types.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Compare by UTF-16 code units. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build an object whose own keys are inserted in sorted order. Keys are
 * defined as data properties, so a key such as `__proto__` stays plain data.
 */
function sortedObject(pairs: Array<[string, Json]>): { [key: string]: Json } {
  const out: { [key: string]: Json } = {};
  pairs.sort(([a], [b]) => compareCodeUnits(a, b));
  for (const [k, v] of pairs) {
    Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function entryJson(e: LockEntry): Json {
  const fingerprint: Json =
    e.fingerprint === null
      ? null
      : sortedObject([
          ["algorithm", e.fingerprint.algorithm],
          ["hashes", e.fingerprint.hashes],
          ["shingleCount", e.fingerprint.shingleCount],
          ["shingleSize", e.fingerprint.shingleSize],
          ["sketch", e.fingerprint.sketch],
        ]);
  const snapshot: Json =
    e.snapshot === null
      ? null
      : sortedObject([
          ["timestamp", e.snapshot.timestamp],
          ["url", e.snapshot.url],
        ]);
  return sortedObject([
    ["finalUrl", e.finalUrl],
    ["fingerprint", fingerprint],
    ["linkedAt", e.linkedAt],
    ["recordedAt", e.recordedAt],
    ["snapshot", snapshot],
    ["title", e.title],
  ]);
}

/** Canonical bytes (as a string) of a lock file. */
export function serializeLock(lock: LockFile): string {
  const links = sortedObject([...lock.links].map(([k, e]): [string, Json] => [k, entryJson(e)]));
  const root = sortedObject([
    ["links", links],
    ["lockfileVersion", lock.lockfileVersion],
  ]);
  return JSON.stringify(root, null, 2) + "\n";
}
