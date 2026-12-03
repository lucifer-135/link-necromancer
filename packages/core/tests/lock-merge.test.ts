/**
 * Tests for src/lock/merge.ts and src/lock/check.ts.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { mergeLock, updateLock } from "../src/lock/merge.js";
import { checkLock } from "../src/lock/check.js";
import { serializeLock } from "../src/lock/serialize.js";
import { parseLock } from "../src/lock/validate.js";
import { sketchText } from "../src/lock/minhash.js";
import type { LockEntry, LockFile, LockObservation } from "../src/lock/types.js";
import { NOW, lockAndObservations } from "./lock-arbitraries.js";

const enc = new TextEncoder();
const TODAY = "2026-03-01";
const A = "https://docs.acme.dev/a";
const B = "https://docs.acme.dev/b";
const C = "https://docs.acme.dev/c";
const OLD_FP = sketchText("the old install guide with five words or more");
const NEW_FP = sketchText("a completely different page about something else entirely");

function snap(key: string, timestamp = "20210305080012") {
  return { timestamp, url: `https://web.archive.org/web/${timestamp}/${key}` };
}

function nullEntry(): LockEntry {
  return { linkedAt: null, recordedAt: null, finalUrl: null, title: null, fingerprint: null, snapshot: null };
}

function fullEntry(key: string): LockEntry {
  return {
    linkedAt: "2021-03-04T10:22:31.000Z",
    recordedAt: "2025-06-01",
    finalUrl: key,
    title: "Old title",
    fingerprint: OLD_FP,
    snapshot: snap(key),
  };
}

function lockOf(list: Array<[string, LockEntry]>): LockFile {
  return { lockfileVersion: 1, links: new Map(list) };
}

function okObs(key: string, over: Partial<LockObservation> = {}): LockObservation {
  return {
    canonicalUrl: key,
    linkedAt: new Date("2020-01-02T03:04:05.006Z"),
    ok: true,
    finalUrl: `${key}/final`,
    title: "New title",
    fingerprint: NEW_FP,
    snapshot: snap(key, "20200103000000"),
    ...over,
  };
}

function failedObs(key: string, over: Partial<LockObservation> = {}): LockObservation {
  return {
    canonicalUrl: key,
    linkedAt: null,
    ok: false,
    finalUrl: null,
    title: null,
    fingerprint: null,
    snapshot: "not-queried",
    ...over,
  };
}

describe("mergeLock", () => {
  it("keeps every non-null field of an existing entry", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const merged = mergeLock(lock, [okObs(A)], { prune: null, today: TODAY });
    expect(merged.links.get(A)).toEqual(fullEntry(A));
  });

  it("fills null fields, and sets recordedAt with the fingerprint", () => {
    const lock = lockOf([[A, nullEntry()]]);
    const merged = mergeLock(lock, [okObs(A)], { prune: null, today: TODAY });
    expect(merged.links.get(A)).toEqual({
      linkedAt: "2020-01-02T03:04:05.006Z",
      recordedAt: TODAY,
      finalUrl: `${A}/final`,
      title: "New title",
      fingerprint: NEW_FP,
      snapshot: snap(A, "20200103000000"),
    });
  });

  it("fills only the fields that are null", () => {
    const partial: LockEntry = { ...nullEntry(), linkedAt: "2019-05-05T00:00:00.000Z", title: "Kept" };
    const merged = mergeLock(lockOf([[A, partial]]), [okObs(A)], { prune: null, today: TODAY });
    const e = merged.links.get(A);
    expect(e?.linkedAt).toBe("2019-05-05T00:00:00.000Z");
    expect(e?.title).toBe("Kept");
    expect(e?.fingerprint).toEqual(NEW_FP);
    expect(e?.recordedAt).toBe(TODAY);
  });

  it("adds a new entry with nulls when the page could not be observed", () => {
    const merged = mergeLock(lockOf([]), [failedObs(B, { linkedAt: new Date("2022-01-01T00:00:00.000Z") })], {
      prune: null,
      today: TODAY,
    });
    expect(merged.links.get(B)).toEqual({ ...nullEntry(), linkedAt: "2022-01-01T00:00:00.000Z" });
  });

  it("ignores page fields of an observation that is not ok", () => {
    const odd = failedObs(A, { finalUrl: A, title: "x", fingerprint: NEW_FP });
    const merged = mergeLock(lockOf([[A, nullEntry()]]), [odd], { prune: null, today: TODAY });
    expect(merged.links.get(A)).toEqual(nullEntry());
  });

  it("leaves the snapshot as is for 'not-queried' and for null", () => {
    const lock = lockOf([
      [A, fullEntry(A)],
      [B, nullEntry()],
    ]);
    const merged = mergeLock(
      lock,
      [okObs(A, { snapshot: "not-queried" }), okObs(B, { snapshot: "not-queried" })],
      { prune: null, today: TODAY },
    );
    expect(merged.links.get(A)?.snapshot).toEqual(snap(A));
    expect(merged.links.get(B)?.snapshot).toBeNull();
    const again = mergeLock(lock, [okObs(B, { snapshot: null })], { prune: null, today: TODAY });
    expect(again.links.get(B)?.snapshot).toBeNull();
  });

  it("prunes entries outside the Selection when prune is a set", () => {
    const lock = lockOf([
      [A, fullEntry(A)],
      [B, nullEntry()],
    ]);
    const merged = mergeLock(lock, [okObs(C)], { prune: new Set([A, C]), today: TODAY });
    expect([...merged.links.keys()].sort()).toEqual([A, C]);
  });

  it("only adds and fills when prune is null", () => {
    const lock = lockOf([
      [A, fullEntry(A)],
      [B, nullEntry()],
    ]);
    const merged = mergeLock(lock, [okObs(C)], { prune: null, today: TODAY });
    expect([...merged.links.keys()].sort()).toEqual([A, B, C]);
  });

  it("does not mutate its inputs", () => {
    const lock = lockOf([[A, nullEntry()]]);
    const observed = [okObs(A), okObs(B)];
    const before = serializeLock(lock);
    const merged = mergeLock(lock, observed, { prune: null, today: TODAY });
    expect(serializeLock(lock)).toBe(before);
    expect(lock.links.get(A)).toEqual(nullEntry());
    expect(lock.links.has(B)).toBe(false);
    expect(merged).not.toBe(lock);
    expect(merged.links).not.toBe(lock.links);
  });

  it("produces a lock that parseLock accepts", () => {
    const merged = mergeLock(lockOf([[A, nullEntry()]]), [okObs(A), okObs(B), failedObs(C)], {
      prune: null,
      today: TODAY,
    });
    const bytes = enc.encode(serializeLock(merged));
    expect(parseLock(bytes, NOW)).toEqual(merged);
  });
});

describe("updateLock", () => {
  it("replaces all fields and sets recordedAt to today", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const { lock: updated, failed } = updateLock(lock, [okObs(A)], TODAY);
    expect(failed).toEqual([]);
    expect(updated.links.get(A)).toEqual({
      linkedAt: "2020-01-02T03:04:05.006Z",
      recordedAt: TODAY,
      finalUrl: `${A}/final`,
      title: "New title",
      fingerprint: NEW_FP,
      snapshot: snap(A, "20200103000000"),
    });
    expect(lock.links.get(A)).toEqual(fullEntry(A));
  });

  it("keeps the snapshot for 'not-queried' and the blame date when none was found", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const { lock: updated } = updateLock(lock, [okObs(A, { snapshot: "not-queried", linkedAt: null })], TODAY);
    expect(updated.links.get(A)?.snapshot).toEqual(snap(A));
    expect(updated.links.get(A)?.linkedAt).toBe("2021-03-04T10:22:31.000Z");
    expect(updated.links.get(A)?.fingerprint).toEqual(NEW_FP);
  });

  it("keeps previous values and reports a failed re-observation", () => {
    const lock = lockOf([
      [A, fullEntry(A)],
      [B, fullEntry(B)],
    ]);
    const { lock: updated, failed } = updateLock(lock, [failedObs(B), okObs(A), failedObs(B)], TODAY);
    expect(failed).toEqual([B]);
    expect(updated.links.get(B)).toEqual(fullEntry(B));
    expect(updated.links.get(A)?.recordedAt).toBe(TODAY);
  });

  it("adds an entry for a Selection URL that had none", () => {
    const { lock: updated, failed } = updateLock(lockOf([]), [okObs(C)], TODAY);
    expect(failed).toEqual([]);
    expect(updated.links.get(C)?.fingerprint).toEqual(NEW_FP);
  });

  it("rejects a malformed today", () => {
    expect(() => updateLock(lockOf([]), [], "2026-3-1")).toThrow(RangeError);
  });
});

describe("checkLock", () => {
  const occ = (file: string, line: number) => [{ file, line }];

  it("reports nothing for a canonical lock that matches the Selection", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const bytes = enc.encode(serializeLock(lock));
    expect(checkLock(lock, bytes, new Map([[A, occ("README.md", 3)]]), { reportUnused: true })).toEqual([]);
  });

  it("reports missing URLs with their occurrences, sorted", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const bytes = enc.encode(serializeLock(lock));
    const sel = new Map([
      [C, occ("docs/c.md", 9)],
      [A, occ("README.md", 3)],
      [B, occ("docs/b.md", 1)],
    ]);
    expect(checkLock(lock, bytes, sel, { reportUnused: false })).toEqual([
      { kind: "missing", canonicalUrl: B, occurrences: [{ file: "docs/b.md", line: 1 }] },
      { kind: "missing", canonicalUrl: C, occurrences: [{ file: "docs/c.md", line: 9 }] },
    ]);
  });

  it("reports unused entries only when asked", () => {
    const lock = lockOf([
      [A, fullEntry(A)],
      [B, nullEntry()],
    ]);
    const bytes = enc.encode(serializeLock(lock));
    const sel = new Map([[A, occ("README.md", 3)]]);
    expect(checkLock(lock, bytes, sel, { reportUnused: true })).toEqual([{ kind: "unused", canonicalUrl: B }]);
    expect(checkLock(lock, bytes, sel, { reportUnused: false })).toEqual([]);
  });

  it("reports a file that differs from its canonical bytes", () => {
    const lock = lockOf([[A, fullEntry(A)]]);
    const bytes = enc.encode(JSON.stringify(JSON.parse(serializeLock(lock))));
    const parsed = parseLock(bytes, NOW);
    expect(checkLock(parsed, bytes, new Map([[A, occ("README.md", 3)]]), { reportUnused: true })).toEqual([
      { kind: "not-canonical" },
    ]);
  });

  it("reports every URL as missing when the file is absent", () => {
    const sel = new Map([
      [B, occ("docs/b.md", 1)],
      [A, occ("README.md", 3)],
    ]);
    expect(checkLock(null, null, sel, { reportUnused: true })).toEqual([
      { kind: "missing", canonicalUrl: A, occurrences: [{ file: "README.md", line: 3 }] },
      { kind: "missing", canonicalUrl: B, occurrences: [{ file: "docs/b.md", line: 1 }] },
    ]);
  });
});

describe("merge properties (fast-check)", () => {
  it("property 3: merging the same observations twice changes nothing", () => {
    fc.assert(
      fc.property(lockAndObservations, fc.boolean(), ({ lock, observed }, usePrune) => {
        const prune = usePrune ? new Set(observed.map((o) => o.canonicalUrl)) : null;
        const once = mergeLock(lock, observed, { prune, today: TODAY });
        const twice = mergeLock(once, observed, { prune, today: TODAY });
        expect(serializeLock(twice)).toBe(serializeLock(once));
        expect(parseLock(enc.encode(serializeLock(once)), NOW)).toEqual(once);
      }),
      { numRuns: 200 },
    );
  });

  it("property 4: non-null fields of existing entries are unchanged", () => {
    fc.assert(
      fc.property(lockAndObservations, ({ lock, observed }) => {
        const before = serializeLock(lock);
        const merged = mergeLock(lock, observed, { prune: null, today: TODAY });
        expect(serializeLock(lock)).toBe(before);
        for (const [key, entry] of lock.links) {
          const after = merged.links.get(key);
          expect(after).toBeDefined();
          for (const field of Object.keys(entry) as Array<keyof LockEntry>) {
            if (entry[field] !== null) expect(after?.[field]).toEqual(entry[field]);
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
