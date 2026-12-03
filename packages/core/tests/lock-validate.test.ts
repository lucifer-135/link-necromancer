/**
 * Tests for src/lock/serialize.ts and src/lock/validate.ts.
 *
 * Hostile locks are built in this file rather than read from fixtures, so
 * each case shows the exact bytes it feeds to parseLock.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { serializeLock } from "../src/lock/serialize.js";
import { LOCK_LIMITS, LockError, isCanonical, parseLock } from "../src/lock/validate.js";
import { sketchText } from "../src/lock/minhash.js";
import { normalizeUrl } from "../src/normalize/index.js";
import type { LockEntry, LockFile } from "../src/lock/types.js";
import { FORBIDDEN_TITLE_RE, MIN_LOCK_DATE, NOW, entries, lockFile } from "./lock-arbitraries.js";

const enc = new TextEncoder();
const KEY = "https://docs.acme.dev/guide/install";
const FP = sketchText("Install the toolkit with the package manager and run setup.");

function fullEntry(): LockEntry {
  return {
    linkedAt: "2021-03-04T10:22:31.000Z",
    recordedAt: "2025-06-01",
    finalUrl: KEY,
    title: "Installing the toolkit",
    fingerprint: FP,
    snapshot: {
      timestamp: "20210305080012",
      url: `https://web.archive.org/web/20210305080012/${KEY}`,
    },
  };
}

function nullEntry(): LockEntry {
  return {
    linkedAt: null,
    recordedAt: null,
    finalUrl: null,
    title: null,
    fingerprint: null,
    snapshot: null,
  };
}

function lockOf(list: Array<[string, LockEntry]>): LockFile {
  return { lockfileVersion: 1, links: new Map(list) };
}

/** JSON text of a lock whose single entry is `entry` (plain object, any shape). */
function rawLock(entry: unknown, key = KEY, extraRoot: Record<string, unknown> = {}): Uint8Array {
  return enc.encode(
    JSON.stringify({ links: { [key]: entry }, lockfileVersion: 1, ...extraRoot }, null, 2) + "\n",
  );
}

function entryPath(field?: string, key = KEY): string {
  return `$.links[${JSON.stringify(key)}]${field === undefined ? "" : field}`;
}

function expectLockError(bytes: Uint8Array, path: string, rule: string): void {
  let caught: unknown;
  try {
    parseLock(bytes, NOW);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(LockError);
  const e = caught as LockError;
  expect({ path: e.path, rule: e.rule }).toEqual({ path, rule });
}

describe("serializeLock", () => {
  it("writes sorted keys, 2-space indentation, LF and one trailing newline", () => {
    const text = serializeLock(lockOf([[KEY, fullEntry()]]));
    expect(text).toBe(
      [
        "{",
        '  "links": {',
        `    "${KEY}": {`,
        `      "finalUrl": "${KEY}",`,
        '      "fingerprint": {',
        '        "algorithm": "minhash-v1",',
        '        "hashes": 128,',
        `        "shingleCount": ${FP.shingleCount},`,
        '        "shingleSize": 5,',
        `        "sketch": "${FP.sketch}"`,
        "      },",
        '      "linkedAt": "2021-03-04T10:22:31.000Z",',
        '      "recordedAt": "2025-06-01",',
        '      "snapshot": {',
        '        "timestamp": "20210305080012",',
        `        "url": "https://web.archive.org/web/20210305080012/${KEY}"`,
        "      },",
        '      "title": "Installing the toolkit"',
        "    }",
        "  },",
        '  "lockfileVersion": 1',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("sorts URL keys by UTF-16 code unit, not locale", () => {
    const keys = ["https://b.dev/", "https://a.dev/z", "https://a.dev/%C3%A9", "https://a.dev/Z"];
    const text = serializeLock(lockOf(keys.map((k) => [k, nullEntry()])));
    const order = [...text.matchAll(/^ {4}"([^"]+)": \{/gm)].map((m) => m[1]);
    expect(order).toEqual([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(order.indexOf("https://a.dev/Z")).toBeLessThan(order.indexOf("https://a.dev/z"));
  });

  it("serializes an empty lock", () => {
    expect(serializeLock(lockOf([]))).toBe('{\n  "links": {},\n  "lockfileVersion": 1\n}\n');
  });

  it("never stores page text", () => {
    // FP was computed from text containing "package manager"; only the sketch is kept.
    const text = serializeLock(lockOf([[KEY, fullEntry()]]));
    expect(text).not.toContain("package");
    expect(text).not.toContain("setup");
  });
});

describe("parseLock: valid input", () => {
  it("parses the canonical bytes back into a Map", () => {
    const lock = lockOf([[KEY, fullEntry()], ["https://docs.acme.dev/other", nullEntry()]]);
    const bytes = enc.encode(serializeLock(lock));
    const parsed = parseLock(bytes, NOW);
    expect(parsed.links).toBeInstanceOf(Map);
    expect(parsed).toEqual(lock);
    expect(isCanonical(bytes, parsed)).toBe(true);
  });

  it("accepts a key whose path is __proto__ as plain data", () => {
    const key = "https://docs.acme.dev/__proto__";
    const parsed = parseLock(rawLock(nullEntry(), key), NOW);
    expect(parsed.links.get(key)).toEqual(nullEntry());
    expect(Object.getPrototypeOf(parsed.links)).toBe(Map.prototype);
  });

  it("reports reordered or re-indented bytes as not canonical", () => {
    const lock = lockOf([[KEY, fullEntry()]]);
    const text = serializeLock(lock);
    const compact = enc.encode(JSON.stringify(JSON.parse(text)));
    expect(isCanonical(compact, parseLock(compact, NOW))).toBe(false);
    const crlf = enc.encode(text.replace(/\n/g, "\r\n"));
    expect(isCanonical(crlf, parseLock(crlf, NOW))).toBe(false);
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(text)]);
    expect(isCanonical(bom, parseLock(bom, NOW))).toBe(false);
  });

  it("exposes the limits from the design", () => {
    expect(LOCK_LIMITS).toEqual({
      maxBytes: 16 * 1024 * 1024,
      maxEntries: 10_000,
      maxUrl: 2048,
      maxTitle: 300,
    });
  });
});

describe("parseLock: hostile input", () => {
  it("rejects a file larger than 16 MiB before parsing", () => {
    const bytes = new Uint8Array(16 * 1024 * 1024 + 1).fill(0x20);
    expectLockError(bytes, "$", "max-bytes");
  });

  it("rejects invalid UTF-8", () => {
    expectLockError(new Uint8Array([0x7b, 0xff, 0x7d]), "$", "utf8");
  });

  it("rejects text that is not JSON", () => {
    expectLockError(enc.encode('{"links": '), "$", "json");
  });

  it("rejects a root that is not an object", () => {
    expectLockError(enc.encode("[]"), "$", "type");
    expectLockError(enc.encode("null"), "$", "type");
  });

  it("rejects 10 001 entries", () => {
    const links: Record<string, LockEntry> = {};
    for (let i = 0; i < 10_001; i++) links[`https://docs.acme.dev/p/${i}`] = nullEntry();
    const bytes = enc.encode(JSON.stringify({ links, lockfileVersion: 1 }));
    expectLockError(bytes, "$.links", "max-entries");
  });

  it("accepts exactly 10 000 entries", () => {
    const list: Array<[string, LockEntry]> = [];
    for (let i = 0; i < 10_000; i++) list.push([`https://docs.acme.dev/p/${i}`, nullEntry()]);
    const parsed = parseLock(enc.encode(serializeLock(lockOf(list))), NOW);
    expect(parsed.links.size).toBe(10_000);
  });

  it("rejects a non-canonical key", () => {
    const key = "https://docs.acme.dev:443/guide";
    expectLockError(rawLock(nullEntry(), key), entryPath(undefined, key), "not-canonical");
    const frag = "https://docs.acme.dev/guide#intro";
    expectLockError(rawLock(nullEntry(), frag), entryPath(undefined, frag), "not-canonical");
  });

  it("rejects credentials in a key", () => {
    const key = "https://user:secret@docs.acme.dev/guide";
    expectLockError(rawLock(nullEntry(), key), entryPath(undefined, key), "credentials");
    const userOnly = "https://user@docs.acme.dev/guide";
    expectLockError(rawLock(nullEntry(), userOnly), entryPath(undefined, userOnly), "credentials");
  });

  it("rejects a __proto__ key", () => {
    const bytes = enc.encode('{"links":{"__proto__":{}},"lockfileVersion":1}');
    expectLockError(bytes, '$.links["__proto__"]', "url");
  });

  it("rejects keys that are not http(s) or are too long", () => {
    const ftp = "ftp://docs.acme.dev/file";
    expectLockError(rawLock(nullEntry(), ftp), entryPath(undefined, ftp), "url-scheme");
    const long = `https://docs.acme.dev/${"a".repeat(2048)}`;
    expectLockError(rawLock(nullEntry(), long), entryPath(undefined, long), "url-length");
  });

  it("rejects an unknown field at every level", () => {
    expectLockError(rawLock({ ...nullEntry(), extra: 1 }), entryPath(".extra"), "unknown-field");
    expectLockError(rawLock(nullEntry(), KEY, { comment: "x" }), "$.comment", "unknown-field");
    const fp = { ...fullEntry(), fingerprint: { ...FP, text: "page text" } };
    expectLockError(rawLock(fp), entryPath(".fingerprint.text"), "unknown-field");
    const snap = { ...fullEntry(), snapshot: { ...fullEntry().snapshot, status: 200 } };
    expectLockError(rawLock(snap), entryPath(".snapshot.status"), "unknown-field");
  });

  it("rejects a missing field", () => {
    const { title: _title, ...rest } = nullEntry();
    expectLockError(rawLock(rest), entryPath(".title"), "required");
  });

  it("rejects lockfileVersion 2", () => {
    const bytes = enc.encode('{"links":{},"lockfileVersion":2}');
    expectLockError(bytes, "$.lockfileVersion", "version");
  });

  it("rejects a bad date", () => {
    expectLockError(
      rawLock({ ...nullEntry(), linkedAt: "2021-02-30T00:00:00.000Z" }),
      entryPath(".linkedAt"),
      "date",
    );
    expectLockError(
      rawLock({ ...nullEntry(), linkedAt: "2021-03-04T10:22:31Z" }),
      entryPath(".linkedAt"),
      "date",
    );
    expectLockError(
      rawLock({ ...fullEntry(), recordedAt: "2025-13-01" }),
      entryPath(".recordedAt"),
      "date",
    );
  });

  it("rejects dates outside [1990-01-01, now + 1 day]", () => {
    expectLockError(
      rawLock({ ...nullEntry(), linkedAt: "1989-12-31T23:59:59.999Z" }),
      entryPath(".linkedAt"),
      "date-range",
    );
    expectLockError(
      rawLock({ ...nullEntry(), linkedAt: "2026-03-02T12:00:00.001Z" }),
      entryPath(".linkedAt"),
      "date-range",
    );
    expectLockError(
      rawLock({ ...fullEntry(), recordedAt: "2026-03-03" }),
      entryPath(".recordedAt"),
      "date-range",
    );
    expect(() =>
      parseLock(rawLock({ ...nullEntry(), linkedAt: "2026-03-02T12:00:00.000Z" }), NOW),
    ).not.toThrow();
  });

  it("requires recordedAt to be null exactly when fingerprint is null", () => {
    expectLockError(
      rawLock({ ...fullEntry(), recordedAt: null }),
      entryPath(".recordedAt"),
      "recorded-at",
    );
    expectLockError(
      rawLock({ ...nullEntry(), recordedAt: "2025-06-01" }),
      entryPath(".recordedAt"),
      "recorded-at",
    );
  });

  it("rejects a title with a bidi character", () => {
    expectLockError(
      rawLock({ ...fullEntry(), title: "Install \u202Etxt.exe" }),
      entryPath(".title"),
      "title-chars",
    );
    expectLockError(
      rawLock({ ...fullEntry(), title: "line\nbreak" }),
      entryPath(".title"),
      "title-chars",
    );
  });

  it("rejects a title over 300 characters", () => {
    expectLockError(
      rawLock({ ...fullEntry(), title: "t".repeat(301) }),
      entryPath(".title"),
      "title-length",
    );
  });

  it("rejects a finalUrl that is not http(s)", () => {
    expectLockError(
      rawLock({ ...fullEntry(), finalUrl: "javascript:alert(1)" }),
      entryPath(".finalUrl"),
      "url-scheme",
    );
  });

  it("rejects a 683-character sketch", () => {
    const fp = { ...FP, sketch: FP.sketch.slice(1) };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: fp }), entryPath(".fingerprint.sketch"), "sketch");
  });

  it("rejects a sketch that disagrees with shingleCount", () => {
    const empty = { ...FP, shingleCount: 0 };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: empty }), entryPath(".fingerprint.sketch"), "sketch");
    const missing = { ...FP, sketch: "" };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: missing }), entryPath(".fingerprint.sketch"), "sketch");
  });

  it("rejects fingerprint constants and counts out of range", () => {
    const algo = { ...FP, algorithm: "simhash" };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: algo }), entryPath(".fingerprint.algorithm"), "fingerprint");
    const hashes = { ...FP, hashes: 64 };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: hashes }), entryPath(".fingerprint.hashes"), "fingerprint");
    const count = { ...FP, shingleCount: 1.5 };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: count }), entryPath(".fingerprint.shingleCount"), "shingle-count");
    const big = { ...FP, shingleCount: 10_000_001 };
    expectLockError(rawLock({ ...fullEntry(), fingerprint: big }), entryPath(".fingerprint.shingleCount"), "shingle-count");
  });

  it("rejects a bad snapshot timestamp", () => {
    const snap = { timestamp: "20210231080012", url: `https://web.archive.org/web/20210231080012/${KEY}` };
    expectLockError(rawLock({ ...fullEntry(), snapshot: snap }), entryPath(".snapshot.timestamp"), "timestamp");
    const short = { timestamp: "2021030508", url: `https://web.archive.org/web/2021030508/${KEY}` };
    expectLockError(rawLock({ ...fullEntry(), snapshot: short }), entryPath(".snapshot.timestamp"), "timestamp");
  });

  it("rejects a snapshot URL for another key", () => {
    const snap = {
      timestamp: "20210305080012",
      url: "https://web.archive.org/web/20210305080012/https://evil.acme.dev/",
    };
    expectLockError(rawLock({ ...fullEntry(), snapshot: snap }), entryPath(".snapshot.url"), "snapshot-url");
  });

  it("rejects a duplicate key", () => {
    const entry = JSON.stringify(nullEntry());
    const bytes = enc.encode(
      `{"links":{"${KEY}":${entry},"${KEY}":${entry}},"lockfileVersion":1}`,
    );
    expectLockError(bytes, "$.links", "duplicate-key");
  });

  it("rejects a duplicate field inside an entry", () => {
    const bytes = enc.encode(
      `{"links":{"${KEY}":{"title":null,"title":null}},"lockfileVersion":1}`,
    );
    expectLockError(bytes, entryPath(), "duplicate-key");
  });

  it("rejects wrong value types", () => {
    expectLockError(rawLock({ ...nullEntry(), title: 5 }), entryPath(".title"), "type");
    expectLockError(rawLock([]), entryPath(), "type");
    expectLockError(enc.encode('{"links":[],"lockfileVersion":1}'), "$.links", "type");
  });
});

/** Independent re-check of R6.2 and R6.3 on a parsed lock. */
function assertLockInvariants(lock: LockFile): void {
  const minMs = MIN_LOCK_DATE.getTime();
  const maxMs = NOW.getTime() + 24 * 60 * 60 * 1000;
  expect(lock.lockfileVersion).toBe(1);
  expect(lock.links.size).toBeLessThanOrEqual(10_000);
  for (const [key, e] of lock.links) {
    expect(key.length).toBeLessThanOrEqual(2048);
    const u = new URL(key);
    expect(["http:", "https:"]).toContain(u.protocol);
    expect(u.username + u.password).toBe("");
    expect(normalizeUrl(key)).toBe(key);
    expect(Object.keys(e).sort()).toEqual(
      ["finalUrl", "fingerprint", "linkedAt", "recordedAt", "snapshot", "title"],
    );
    if (e.linkedAt !== null) {
      const t = Date.parse(e.linkedAt);
      expect(new Date(t).toISOString()).toBe(e.linkedAt);
      expect(t).toBeGreaterThanOrEqual(minMs);
      expect(t).toBeLessThanOrEqual(maxMs);
    }
    expect(e.recordedAt === null).toBe(e.fingerprint === null);
    if (e.title !== null) {
      expect(e.title.length).toBeLessThanOrEqual(300);
      expect(FORBIDDEN_TITLE_RE.test(e.title)).toBe(false);
    }
    if (e.finalUrl !== null) {
      expect(e.finalUrl.length).toBeLessThanOrEqual(2048);
      expect(["http:", "https:"]).toContain(new URL(e.finalUrl).protocol);
    }
    if (e.fingerprint !== null) {
      expect(e.fingerprint.algorithm).toBe("minhash-v1");
      expect(e.fingerprint.shingleSize).toBe(5);
      expect(e.fingerprint.hashes).toBe(128);
      expect(e.fingerprint.sketch.length).toBe(e.fingerprint.shingleCount === 0 ? 0 : 684);
    }
    if (e.snapshot !== null) {
      expect(e.snapshot.timestamp).toMatch(/^\d{14}$/);
      expect(e.snapshot.url).toBe(`https://web.archive.org/web/${e.snapshot.timestamp}/${key}`);
    }
  }
}

describe("lock properties (fast-check)", () => {
  it("property 1: parseLock(serializeLock(L)) equals L and is canonical", () => {
    fc.assert(
      fc.property(lockFile, (lock) => {
        const bytes = enc.encode(serializeLock(lock));
        const parsed = parseLock(bytes, NOW);
        expect(parsed).toEqual(lock);
        expect(isCanonical(bytes, parsed)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("property 2: serialization does not depend on entry order", () => {
    fc.assert(
      fc.property(
        entries.chain((list) =>
          fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })),
        ),
        ([list, shuffled]) => {
          expect(serializeLock(lockOf(shuffled))).toBe(serializeLock(lockOf(list)));
        },
      ),
      { numRuns: 200 },
    );
  });

  const MAX = 64 * 1024;
  const randomBytes = fc.uint8Array({ maxLength: 2048 });
  const mutatedLock = fc
    .record({
      lock: lockFile,
      edits: fc.array(
        fc.record({
          at: fc.nat(),
          del: fc.nat({ max: 8 }),
          ins: fc.oneof(
            fc.string({ unit: "binary", maxLength: 6 }),
            fc.constantFrom('"', "{", "}", "[", "]", ",", ":", "null", "0", "-1", "1e9", '"x":1', "\\u0000"),
          ),
        }),
        { minLength: 1, maxLength: 4 },
      ),
    })
    .map(({ lock, edits }) => {
      let text = serializeLock(lock);
      for (const { at, del, ins } of edits) {
        const i = text.length === 0 ? 0 : at % (text.length + 1);
        text = text.slice(0, i) + ins + text.slice(i + del);
      }
      return enc.encode(text).slice(0, MAX);
    });

  it("property 6: parseLock is total and never returns an invalid entry", () => {
    fc.assert(
      fc.property(fc.oneof(randomBytes, mutatedLock), (bytes) => {
        expect(bytes.length).toBeLessThanOrEqual(MAX);
        let result: LockFile | undefined;
        try {
          result = parseLock(bytes, NOW);
        } catch (err) {
          expect(err).toBeInstanceOf(LockError);
          return;
        }
        assertLockInvariants(result);
        expect(parseLock(enc.encode(serializeLock(result)), NOW)).toEqual(result);
      }),
      { numRuns: 500 },
    );
  });
});
