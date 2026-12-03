/**
 * Everything mergeLock and updateLock write must be accepted by parseLock,
 * whatever the observations hold (src/lock/clean.ts).
 */

import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  cleanFinalUrl,
  cleanLockTitle,
  cleanObservation,
  lockKeyProblem,
} from "../src/lock/clean.js";
import { mergeLock, updateLock } from "../src/lock/merge.js";
import { sketchText } from "../src/lock/minhash.js";
import { serializeLock } from "../src/lock/serialize.js";
import type { Fingerprint, LockFile, LockObservation, LockSnapshot } from "../src/lock/types.js";
import { parseLock } from "../src/lock/validate.js";
import { NOW, canonicalKey, fingerprint, lockFile, snapshotFor } from "./lock-arbitraries.js";

const enc = new TextEncoder();
const TODAY = "2026-03-01";
const KEY = "https://docs.acme.dev/guide";
const FP = sketchText("the install guide explains every step of the setup in detail");

function obs(over: Partial<LockObservation> = {}): LockObservation {
  return {
    canonicalUrl: KEY,
    linkedAt: new Date("2021-03-04T10:22:31.000Z"),
    ok: true,
    finalUrl: KEY,
    title: "Guide",
    fingerprint: FP,
    snapshot: null,
    ...over,
  };
}

const empty: LockFile = { lockfileVersion: 1, links: new Map() };

function roundTrip(lock: LockFile): LockFile {
  return parseLock(enc.encode(serializeLock(lock)), NOW);
}

describe("mergeLock output is always accepted by parseLock", () => {
  it("cleans a title with control and bidi characters and caps it at 300", () => {
    const merged = mergeLock(empty, [obs({ title: `\u202Eevil\u0007 ${"x".repeat(400)}\n` })], {
      prune: null,
      today: TODAY,
    });
    const entry = roundTrip(merged).links.get(KEY)!;
    expect(entry.title).toBe(`evil ${"x".repeat(295)}`);
  });

  it("drops a final URL longer than 2048 characters", () => {
    const merged = mergeLock(
      empty,
      [obs({ finalUrl: `https://docs.acme.dev/${"a".repeat(2100)}` })],
      { prune: null, today: TODAY },
    );
    expect(roundTrip(merged).links.get(KEY)!.finalUrl).toBeNull();
  });

  it("drops blame dates before 1990 or in the future", () => {
    for (const d of [
      new Date("1989-12-31T23:59:59.000Z"),
      new Date("2026-03-03T00:00:00.000Z"),
      new Date(NaN),
    ]) {
      const merged = mergeLock(empty, [obs({ linkedAt: d })], { prune: null, today: TODAY });
      expect(roundTrip(merged).links.get(KEY)!.linkedAt).toBeNull();
    }
  });

  it("skips link URLs with credentials, too long, not http(s) or not canonical", () => {
    const bad = [
      "https://user:pw@docs.acme.dev/x",
      `https://docs.acme.dev/${"a".repeat(2100)}`,
      "ftp://docs.acme.dev/x",
      "HTTPS://Docs.Acme.dev/x",
      "not a url",
    ];
    const merged = mergeLock(
      empty,
      bad.map((u) => obs({ canonicalUrl: u, finalUrl: null })),
      { prune: null, today: TODAY },
    );
    expect(merged.links.size).toBe(0);
    expect(bad.map(lockKeyProblem)).toEqual([
      "credentials",
      "url-length",
      "url-scheme",
      "not-canonical",
      "url",
    ]);
    expect(lockKeyProblem(KEY)).toBeUndefined();
  });

  it("drops a malformed fingerprint or snapshot instead of writing it", () => {
    const badFp = { ...FP, sketch: FP.sketch.slice(1) };
    const badSnap = {
      timestamp: "20210231000000",
      url: `https://web.archive.org/web/20210231000000/${KEY}`,
    };
    const otherKey = {
      timestamp: "20210305080012",
      url: "https://web.archive.org/web/20210305080012/https://other.dev/",
    };
    for (const snapshot of [badSnap, otherKey]) {
      const merged = mergeLock(empty, [obs({ fingerprint: badFp, snapshot })], {
        prune: null,
        today: TODAY,
      });
      const entry = roundTrip(merged).links.get(KEY)!;
      expect(entry.fingerprint).toBeNull();
      expect(entry.recordedAt).toBeNull();
      expect(entry.snapshot).toBeNull();
    }
  });

  it("updateLock output is cleaned the same way", () => {
    const { lock } = updateLock(
      empty,
      [obs({ title: "\u2066a\u2069", linkedAt: new Date("1970-01-01T00:00:00.000Z") })],
      TODAY,
    );
    const entry = roundTrip(lock).links.get(KEY)!;
    expect(entry.title).toBe("a");
    expect(entry.linkedAt).toBeNull();
  });

  const hostileUrl = fc.oneof(
    canonicalKey,
    fc.string({ unit: "binary", maxLength: 60 }),
    fc.webUrl({
      validSchemes: ["http", "https", "ftp"],
      withQueryParameters: true,
      withFragments: true,
    }),
    fc.webUrl().map((u) => u.replace("://", "://user:secret@")),
    fc.integer({ min: 2000, max: 2200 }).map((n) => `https://docs.acme.dev/${"p".repeat(n)}`),
  );
  const hostileFingerprint: fc.Arbitrary<Fingerprint | null> = fc.oneof(
    fc.constant(null),
    fingerprint,
    fc.record({
      algorithm: fc.constant("minhash-v1" as const),
      shingleSize: fc.constant(5 as const),
      hashes: fc.constant(128 as const),
      shingleCount: fc.oneof(fc.integer(), fc.double()),
      sketch: fc.string({ maxLength: 700 }),
    }),
  );
  const hostileSnapshot = (key: string): fc.Arbitrary<LockSnapshot | null | "not-queried"> =>
    fc.oneof(
      fc.constant(null),
      fc.constant("not-queried" as const),
      snapshotFor(key),
      fc.record({ timestamp: fc.string({ maxLength: 16 }), url: fc.string({ maxLength: 40 }) }),
    );
  const hostileObservation: fc.Arbitrary<LockObservation> = hostileUrl.chain((canonicalUrl) =>
    fc.record({
      canonicalUrl: fc.constant(canonicalUrl),
      linkedAt: fc.option(fc.date({ noInvalidDate: false })),
      ok: fc.boolean(),
      finalUrl: fc.option(hostileUrl),
      title: fc.option(fc.string({ unit: "binary", maxLength: 600 })),
      fingerprint: hostileFingerprint,
      snapshot: hostileSnapshot(canonicalUrl),
    }),
  );

  it("property: parseLock(serializeLock(mergeLock(...))) succeeds for any observations", () => {
    fc.assert(
      fc.property(
        lockFile,
        fc.array(hostileObservation, { maxLength: 12 }),
        fc.boolean(),
        (lock, observed, prune) => {
          const keep = prune ? new Set([...lock.links.keys()].slice(0, 3)) : null;
          const merged = mergeLock(lock, observed, { prune: keep, today: TODAY });
          expect(() => roundTrip(merged)).not.toThrow();
          const updated = updateLock(lock, observed, TODAY).lock;
          expect(() => roundTrip(updated)).not.toThrow();
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("cleanFinalUrl", () => {
  it("drops query parameters the link did not have, credentials and the fragment", () => {
    expect(
      cleanFinalUrl(
        "https://u:p@docs.acme.dev/a?session=abc&v=2#token=x",
        "https://docs.acme.dev/a?v=2",
      ),
    ).toBe("https://docs.acme.dev/a?v=2");
    expect(cleanFinalUrl("https://docs.acme.dev/a?token=abc", "https://docs.acme.dev/a")).toBe(
      "https://docs.acme.dev/a",
    );
    expect(cleanFinalUrl("https://docs.acme.dev/a?v=3", "https://docs.acme.dev/a?v=2")).toBe(
      "https://docs.acme.dev/a",
    );
  });

  it("keeps a final URL reached by a redirect when it adds nothing", () => {
    expect(cleanFinalUrl("https://new.acme.dev/guide/", "https://docs.acme.dev/guide")).toBe(
      "https://new.acme.dev/guide/",
    );
  });

  it("is null for non-http(s), unparsable or over-long URLs", () => {
    expect(cleanFinalUrl("javascript:alert(1)", KEY)).toBeNull();
    expect(cleanFinalUrl("::", KEY)).toBeNull();
    expect(cleanFinalUrl(`https://a.dev/${"x".repeat(2100)}`, KEY)).toBeNull();
    expect(cleanFinalUrl(null, KEY)).toBeNull();
  });
});

describe("cleanLockTitle and cleanObservation", () => {
  it("collapses whitespace and returns null for an empty title", () => {
    expect(cleanLockTitle("  a\t\tb\r\n c ")).toBe("a b c");
    expect(cleanLockTitle("\u200E \u0000")).toBeNull();
    expect(cleanLockTitle(null)).toBeNull();
  });

  it("does not split a surrogate pair at the 300-character cap", () => {
    const t = cleanLockTitle(`${"a".repeat(299)}\u{1F600}`)!;
    expect(t).toBe("a".repeat(299));
  });

  it("returns undefined for a key the lock cannot hold", () => {
    expect(cleanObservation(obs({ canonicalUrl: "https://a:b@acme.dev/" }), TODAY)).toBeUndefined();
    expect(cleanObservation(obs(), TODAY)).toEqual(obs());
  });
});
