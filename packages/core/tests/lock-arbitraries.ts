/**
 * fast-check arbitraries shared by the lock tests.
 */

import * as fc from "fast-check";
import { normalizeUrl } from "../src/normalize/index.js";
import { encodeSketch } from "../src/lock/minhash.js";
import type {
  Fingerprint,
  LockEntry,
  LockFile,
  LockObservation,
  LockSnapshot,
} from "../src/lock/types.js";

/** Fixed clock for parseLock in tests. */
export const NOW = new Date("2026-03-01T12:00:00.000Z");

const MIN_DATE = new Date("1990-01-01T00:00:00.000Z");

const FORBIDDEN_TITLE = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

function canonicalOrNull(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.username !== "" || u.password !== "") return null;
    const n = normalizeUrl(raw);
    if (n.length > 2048 || normalizeUrl(n) !== n) return null;
    return n;
  } catch {
    return null;
  }
}

/** Canonical http(s) URL keys. */
export const canonicalKey: fc.Arbitrary<string> = fc
  .webUrl({ validSchemes: ["http", "https"], withQueryParameters: true })
  .map(canonicalOrNull)
  .filter((k): k is string => k !== null);

const date = fc.date({ min: MIN_DATE, max: NOW, noInvalidDate: true });

export const fingerprint: fc.Arbitrary<Fingerprint> = fc.oneof(
  fc.constant<Fingerprint>({
    algorithm: "minhash-v1",
    shingleSize: 5,
    hashes: 128,
    shingleCount: 0,
    sketch: "",
  }),
  fc
    .record({
      count: fc.integer({ min: 1, max: 10_000_000 }),
      values: fc.array(fc.integer({ min: 0, max: 0xffffffff }), {
        minLength: 128,
        maxLength: 128,
      }),
    })
    .map(
      ({ count, values }): Fingerprint => ({
        algorithm: "minhash-v1",
        shingleSize: 5,
        hashes: 128,
        shingleCount: count,
        sketch: encodeSketch(Uint32Array.from(values)),
      }),
    ),
);

export const title: fc.Arbitrary<string> = fc
  .string({ unit: "binary", maxLength: 300 })
  .filter((t) => t.length <= 300 && !FORBIDDEN_TITLE.test(t));

const finalUrl: fc.Arbitrary<string> = fc
  .webUrl({ validSchemes: ["http", "https"], withFragments: true, withQueryParameters: true })
  .filter((u) => u.length <= 2048);

function cdxTimestamp(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

export function snapshotFor(key: string): fc.Arbitrary<LockSnapshot> {
  return date.map((d) => {
    const timestamp = cdxTimestamp(d);
    return { timestamp, url: `https://web.archive.org/web/${timestamp}/${key}` };
  });
}

export function entryFor(key: string): fc.Arbitrary<LockEntry> {
  return fc
    .record({
      linkedAt: fc.option(date.map((d) => d.toISOString())),
      recordedDate: date.map((d) => d.toISOString().slice(0, 10)),
      finalUrl: fc.option(finalUrl),
      title: fc.option(title),
      fingerprint: fc.option(fingerprint),
      snapshot: fc.option(snapshotFor(key)),
    })
    .map(
      ({ recordedDate, ...rest }): LockEntry => ({
        linkedAt: rest.linkedAt,
        recordedAt: rest.fingerprint === null ? null : recordedDate,
        finalUrl: rest.finalUrl,
        title: rest.title,
        fingerprint: rest.fingerprint,
        snapshot: rest.snapshot,
      }),
    );
}

/** Valid [key, entry] pairs with unique keys. */
export const entries: fc.Arbitrary<Array<[string, LockEntry]>> = fc
  .uniqueArray(canonicalKey, { maxLength: 12 })
  .chain((keys) =>
    keys.length === 0
      ? fc.constant<Array<[string, LockEntry]>>([])
      : fc.tuple(...keys.map((k) => entryFor(k).map((e): [string, LockEntry] => [k, e]))),
  );

export const lockFile: fc.Arbitrary<LockFile> = entries.map((list) => ({
  lockfileVersion: 1,
  links: new Map(list),
}));

/** Observations for a given key, as observePage could produce them. */
export function observationFor(key: string): fc.Arbitrary<LockObservation> {
  const ok = fc.record({
    canonicalUrl: fc.constant(key),
    linkedAt: fc.option(date),
    ok: fc.constant(true),
    finalUrl: fc.option(finalUrl),
    title: fc.option(title),
    fingerprint: fingerprint,
    snapshot: fc.oneof(
      fc.constant<"not-queried">("not-queried"),
      fc.constant(null),
      snapshotFor(key),
    ),
  });
  const failed = fc.record({
    canonicalUrl: fc.constant(key),
    linkedAt: fc.option(date),
    ok: fc.constant(false),
    finalUrl: fc.constant(null),
    title: fc.constant(null),
    fingerprint: fc.constant(null),
    snapshot: fc.oneof(
      fc.constant<"not-queried">("not-queried"),
      fc.constant(null),
      snapshotFor(key),
    ),
  });
  return fc.oneof(ok, failed);
}

/** A lock plus observations that hit both existing and new keys. */
export const lockAndObservations: fc.Arbitrary<{
  lock: LockFile;
  observed: LockObservation[];
}> = fc
  .record({ lock: lockFile, extra: fc.uniqueArray(canonicalKey, { maxLength: 6 }) })
  .chain(({ lock, extra }) => {
    const keys = [...new Set([...lock.links.keys(), ...extra])];
    return fc
      .array(fc.constantFrom(...(keys.length > 0 ? keys : ["https://docs.acme.dev/"])), {
        maxLength: 16,
      })
      .chain((picked) =>
        picked.length === 0
          ? fc.constant<LockObservation[]>([])
          : fc.tuple(...picked.map((k) => observationFor(k))),
      )
      .map((observed) => ({ lock, observed }));
  });

export const MIN_LOCK_DATE = MIN_DATE;
export const FORBIDDEN_TITLE_RE = FORBIDDEN_TITLE;
