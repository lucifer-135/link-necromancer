import { describe, expect, expectTypeOf, it } from "vitest";
import fc from "fast-check";
import {
  LOCK_LIMITS,
  NO_HISTORY_SENTENCE,
  historySentence,
  parseLock,
  serializeLock,
  type Evidence,
  type ExecutionKind,
  type Finding,
  type LockEntry,
  type Occurrence,
} from "@link-necromancer/core/pure";
import type { LockView as ApiLockView } from "../../lib/api-types";
import {
  LOCK_STRING_MAX,
  RUNS_CODE_LABELS,
  coreNoRecord,
  lockViewFrom,
  runsCodeLabel,
  type LockView,
} from "../../lib/compare/unbreakable";

const KEY = "https://old.example.org/guide";
const SNAPSHOT = `https://web.archive.org/web/20190304000000/${KEY}`;
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const TAG = /<\/?[A-Za-z!?][^<>]*>/;
const VIEW_KEYS = ["writtenAt", "title", "finalUrl", "snapshotUrl", "hasFingerprint"];

function entry(overrides: Partial<LockEntry> = {}): LockEntry {
  return {
    linkedAt: "2019-02-28T10:00:00.000Z",
    recordedAt: "2024-01-05",
    finalUrl: "https://old.example.org/guide/",
    title: "Install guide",
    fingerprint: { algorithm: "minhash-v1", shingleSize: 5, hashes: 128, shingleCount: 0, sketch: "" },
    snapshot: { timestamp: "20190304000000", url: SNAPSHOT },
    ...overrides,
  };
}

function occurrence(execution?: ExecutionKind): Occurrence {
  return {
    url: "https://get.example.org/install.sh",
    rawUrl: "https://get.example.org/install.sh",
    canonicalUrl: "https://get.example.org/install.sh",
    fragment: undefined,
    file: "README.md",
    line: 3,
    col: 1,
    byteRange: { start: 0, end: 10 },
    nodeRange: { start: 0, end: 10 },
    kind: execution ? "code-command" : "bare-url",
    linkText: "",
    linkedAt: undefined,
    ...(execution ? { execution } : {}),
  };
}

function finding(evidence: Evidence): Finding {
  return {
    canonicalUrl: KEY,
    fragment: undefined,
    occurrences: [],
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 0.98,
    unverified: false,
    evidence,
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
  };
}

describe("LockView", () => {
  it("is the shape the plan response carries", () => {
    expectTypeOf<LockView>().toEqualTypeOf<ApiLockView>();
    expectTypeOf<LockView>().toEqualTypeOf<{
      writtenAt?: string;
      title?: string;
      finalUrl?: string;
      snapshotUrl?: string;
      hasFingerprint: boolean;
    }>();
  });
});

describe("lockViewFrom: a core entry", () => {
  it("maps every field the screen shows", () => {
    expect(lockViewFrom(entry())).toEqual({
      writtenAt: "2019-02-28T10:00:00.000Z",
      title: "Install guide",
      finalUrl: "https://old.example.org/guide/",
      snapshotUrl: SNAPSHOT,
      hasFingerprint: true,
    });
  });

  it("maps an entry read by the core validator", () => {
    const bytes = new TextEncoder().encode(serializeLock({ lockfileVersion: 1, links: new Map([[KEY, entry()]]) }));
    const lock = parseLock(bytes, new Date("2025-01-01T00:00:00Z"));
    expect(lockViewFrom(lock.links.get(KEY))).toEqual(lockViewFrom(entry()));
  });

  it("leaves out fields the entry does not record", () => {
    const empty = entry({ linkedAt: null, title: null, finalUrl: null, snapshot: null, fingerprint: null, recordedAt: null });
    expect(lockViewFrom(empty)).toEqual({ hasFingerprint: false });
  });

  it("uses the core title limit of 300 characters", () => {
    expect(LOCK_STRING_MAX).toBe(300);
    expect(LOCK_STRING_MAX).toBe(LOCK_LIMITS.maxTitle);
    expect(lockViewFrom(entry({ title: "t".repeat(1000) }))?.title).toHaveLength(LOCK_STRING_MAX);
  });

  it("cuts a final URL over 300 characters for display", () => {
    const view = lockViewFrom(entry({ finalUrl: `https://old.example.org/${"p".repeat(1000)}` }));
    expect(view?.finalUrl).toHaveLength(LOCK_STRING_MAX);
    expect(view?.finalUrl?.endsWith("…")).toBe(true);
  });

  it("returns undefined for anything that is not an entry", () => {
    for (const value of [undefined, null, 3, "entry", [], () => 1]) expect(lockViewFrom(value)).toBeUndefined();
  });
});

describe("lockViewFrom: every value is hostile", () => {
  it("ignores fields of the wrong type instead of trusting them", () => {
    expect(lockViewFrom({ linkedAt: 5, title: { a: 1 }, finalUrl: ["x"], snapshot: "x", fingerprint: "yes" })).toEqual({
      hasFingerprint: false,
    });
  });

  it("removes control and bidi characters from the title and collapses whitespace", () => {
    const title = lockViewFrom(entry({ title: "Install\u0000 guide\u202E\n\tv2\u0085" }))?.title;
    expect(title).toBe("Install guide v2");
  });

  it("removes HTML markup from the title, and drops a title that is only markup", () => {
    expect(lockViewFrom(entry({ title: '<img src=x onerror="alert(1)">Install <b>guide</b>' }))?.title).toBe("Install guide");
    expect(lockViewFrom(entry({ title: "<script>alert(1)</script>" }))?.title).toBe("alert(1)");
    expect(lockViewFrom(entry({ title: "<br/><hr>" }))?.title).toBeUndefined();
    expect(lockViewFrom(entry({ title: "a < b and c > d" }))?.title).toBe("a < b and c > d");
  });

  it("keeps a final URL only when it is http(s) without credentials", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "not a url", "https://user:pw@old.example.org/"]) {
      expect(lockViewFrom(entry({ finalUrl: bad }))?.finalUrl).toBeUndefined();
    }
    expect(lockViewFrom(entry({ finalUrl: "http://old.example.org/a" }))?.finalUrl).toBe("http://old.example.org/a");
  });

  it("gives a final URL with no control characters or raw markup", () => {
    const url = lockViewFrom(entry({ finalUrl: "https://old.example.org/a\u0007b<script>\u202E" }))?.finalUrl ?? "";
    expect(url.startsWith("https://old.example.org/")).toBe(true);
    expect(url).not.toMatch(CONTROL_OR_BIDI);
    expect(url).not.toContain("<");
  });

  it("keeps the written date only as a valid ISO date", () => {
    for (const bad of ["yesterday", "<b>2019</b>", "2019-02-30T00:00:00.000Z", "2019-02-28", "2019-02-28T10:00:00.000Z\n"]) {
      expect(lockViewFrom(entry({ linkedAt: bad }))?.writtenAt).toBeUndefined();
    }
  });

  it("keeps a snapshot URL only whole, over https, on web.archive.org", () => {
    const long = `https://web.archive.org/web/20190304000000/https://old.example.org/${"p".repeat(400)}`;
    const drop = (url: string) => lockViewFrom(entry({ snapshot: { timestamp: "20190304000000", url } }))?.snapshotUrl;
    expect(drop(long)).toBeUndefined();
    expect(drop("http://web.archive.org/web/20190304000000/https://old.example.org/")).toBeUndefined();
    expect(drop("https://evil.example.net/web/20190304000000/https://old.example.org/")).toBeUndefined();
    expect(drop("https://web.archive.org.evil.example/web/20190304000000/x")).toBeUndefined();
    expect(drop("https://web.archive.org/redirect?to=https://evil.example/")).toBeUndefined();
    expect(drop("javascript:alert(1)")).toBeUndefined();
    expect(drop(`https://web.archive.org/web/20190304000000id_/${KEY}`)).toBe(`https://web.archive.org/web/20190304000000id_/${KEY}`);
  });

  it("carries no verdict, reason or confidence from the lock", () => {
    const view = lockViewFrom({ ...entry(), verdict: "alive", reasonCode: "ok", confidence: 1, unverified: false });
    expect(Object.keys(view ?? {}).every((k) => VIEW_KEYS.includes(k))).toBe(true);
  });

  it("never returns an over-long, control, markup or non-http string for any input", () => {
    const value = fc.oneof(fc.string({ unit: "binary", maxLength: 600 }), fc.webUrl(), fc.constant(null), fc.integer());
    fc.assert(
      fc.property(
        fc.record({ linkedAt: value, title: value, finalUrl: value, snapshot: fc.oneof(value, fc.record({ timestamp: value, url: value })), fingerprint: value }),
        (raw) => {
          const view = lockViewFrom(raw);
          expect(view).toBeDefined();
          for (const [k, v] of Object.entries(view ?? {})) {
            expect(VIEW_KEYS).toContain(k);
            if (typeof v !== "string") continue;
            expect(v.length).toBeLessThanOrEqual(LOCK_STRING_MAX);
            expect(v).not.toMatch(CONTROL_OR_BIDI);
            expect(v).not.toMatch(TAG);
            if (k === "finalUrl" || k === "snapshotUrl") expect(v).toMatch(/^https?:\/\//);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("runsCodeLabel", () => {
  it("is undefined for an ordinary link", () => {
    expect(runsCodeLabel(occurrence())).toBeUndefined();
  });

  it.each([
    ["pipe-to-shell", "curl | sh"],
    ["git-clone", "git clone"],
    ["package-install", "package install"],
    ["script-src", "<script src>"],
    ["workflow-uses", "uses:"],
  ] as const)("maps %s to %s", (kind, label) => {
    expect(runsCodeLabel(occurrence(kind))).toBe(label);
    expect(RUNS_CODE_LABELS[kind]).toBe(label);
  });

  it("has a label for every core execution kind", () => {
    expectTypeOf(RUNS_CODE_LABELS).toEqualTypeOf<Readonly<Record<ExecutionKind, string>>>();
    expect(Object.keys(RUNS_CODE_LABELS)).toHaveLength(5);
  });

  it("gives no label for a kind core does not define", () => {
    const odd = { ...occurrence(), execution: "rm -rf" } as unknown as Occurrence;
    expect(runsCodeLabel(odd)).toBeUndefined();
    const proto = { ...occurrence(), execution: "toString" } as unknown as Occurrence;
    expect(runsCodeLabel(proto)).toBeUndefined();
  });
});

describe("coreNoRecord", () => {
  it("reads the core archive-history flag", () => {
    expect(coreNoRecord(finding({ archiveHistory: "never-captured" }))).toBe(true);
    expect(coreNoRecord(finding({ archiveHistory: "captured" }))).toBe(false);
  });

  it("is undefined when core did not run the check", () => {
    expect(coreNoRecord(finding({}))).toBeUndefined();
  });

  it("agrees with the core sentence", () => {
    for (const archiveHistory of ["never-captured", "captured", undefined] as const) {
      const f = finding(archiveHistory === undefined ? {} : { archiveHistory });
      expect(coreNoRecord(f) === true).toBe(historySentence(f) === NO_HISTORY_SENTENCE);
    }
  });
});
