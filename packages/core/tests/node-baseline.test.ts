/**
 * Tests for src/node/baseline.ts (correctness properties 2 and 3 of the
 * cli-and-action design).
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  applyBaseline,
  baselineFrom,
  fingerprint,
  parseBaseline,
  serializeBaseline,
} from "../src/node/index.js";
import type { Finding, Occurrence } from "../src/types.js";
import type { ReasonCode, Verdict } from "../src/verdicts.js";

function occ(file: string, line = 1): Occurrence {
  return {
    url: "https://example.com/x",
    rawUrl: "https://example.com/x",
    canonicalUrl: "https://example.com/x",
    fragment: undefined,
    file,
    line,
    col: 1,
    byteRange: { start: 0, end: 21 },
    nodeRange: { start: 0, end: 21 },
    kind: "bare-url",
    linkText: "",
    linkedAt: undefined,
  };
}

function finding(verdict: Verdict, reasonCode: ReasonCode, files: string[], canonicalUrl = "https://example.com/x"): Finding {
  return {
    canonicalUrl,
    fragment: undefined,
    occurrences: files.map((f, i) => ({ ...occ(f, i + 1), canonicalUrl })),
    verdict,
    reasonCode,
    confidence: 0.95,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
  };
}

const hex64 = fc.stringMatching(/^[0-9a-f]{64}$/);

describe("fingerprint", () => {
  it("matches the known-answer vector", () => {
    expect(fingerprint("docs/a.md", "https://example.com/x", "http-404")).toBe(
      "0051e292d40995a361dfe39bcaa5a6d5f9f0dc79aa7570cee63b065d46936ac0",
    );
  });

  it("uses the documented path", () => {
    expect(BASELINE_PATH).toBe(".necromancer/baseline.json");
  });
});

describe("property 2: baseline round trip", () => {
  it("parse(serialize(fps)) equals fps and serializing is order-independent", () => {
    fc.assert(
      fc.property(fc.array(hex64, { maxLength: 30 }), (list) => {
        const text = serializeBaseline(list);
        expect(parseBaseline(text)).toEqual(new Set(list));
        const shuffled = [...list].reverse();
        expect(serializeBaseline(new Set(shuffled))).toBe(text);
        expect(text.endsWith("\n")).toBe(true);
        expect(text).not.toContain("\r");
      }),
    );
  });

  it("writes the documented shape with sorted unique fingerprints", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const parsed: unknown = JSON.parse(serializeBaseline([b, a, b]));
    expect(parsed).toEqual({ version: 1, fingerprints: [a, b] });
  });
});

describe("parseBaseline errors", () => {
  it.each([
    ["invalid JSON", "{"],
    ["wrong version", JSON.stringify({ version: 2, fingerprints: [] })],
    ["missing fingerprints", JSON.stringify({ version: 1 })],
    ["non-hex entry", JSON.stringify({ version: 1, fingerprints: ["zz".repeat(32)] })],
    ["upper-case hex", JSON.stringify({ version: 1, fingerprints: ["A".repeat(64)] })],
    ["short entry", JSON.stringify({ version: 1, fingerprints: ["abc"] })],
    ["array root", "[]"],
    ["unknown key", JSON.stringify({ version: 1, fingerprints: [], extra: true })],
  ])("throws BAD_BASELINE for %s", (_label, text) => {
    expect(() => parseBaseline(text)).toThrow(expect.objectContaining({ name: "RepoError", code: "BAD_BASELINE" }));
  });
});

describe("baselineFrom", () => {
  it("covers every occurrence of actionable findings and excludes alive and unknown", () => {
    const fps = baselineFrom([
      finding("ghost", "http-404", ["a.md", "b.md"]),
      finding("wanderer", "https-upgrade", ["c.md"]),
      finding("alive", "ok", ["d.md"]),
      finding("unknown", "http-403", ["e.md"]),
    ]);
    expect(fps).toEqual(
      new Set([
        fingerprint("a.md", "https://example.com/x", "http-404"),
        fingerprint("b.md", "https://example.com/x", "http-404"),
        fingerprint("c.md", "https://example.com/x", "https-upgrade"),
      ]),
    );
  });
});

describe("property 3: baseline hiding", () => {
  const files = fc.array(fc.constantFrom("a.md", "b.md", "docs/c.md", "d e.md"), { minLength: 1, maxLength: 5 });
  const reason = fc.constantFrom<ReasonCode>("http-404", "dns-nxdomain", "soft-404", "parked");

  it("hides an occurrence iff its fingerprint is listed; a finding disappears iff all are hidden", () => {
    fc.assert(
      fc.property(files, reason, fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }), (fs, rc, pick) => {
        const f = finding("ghost", rc, fs);
        const listed = new Set(
          f.occurrences.filter((_, i) => pick[i]).map((o) => fingerprint(o.file, f.canonicalUrl, rc)),
        );
        const { visible, hiddenOccurrences } = applyBaseline([f], listed);
        const shouldHide = (o: Occurrence) => listed.has(fingerprint(o.file, f.canonicalUrl, rc));
        const kept = f.occurrences.filter((o) => !shouldHide(o));
        expect(hiddenOccurrences).toBe(f.occurrences.length - kept.length);
        if (kept.length === 0) expect(visible).toEqual([]);
        else expect(visible[0].occurrences).toEqual(kept);
      }),
    );
  });

  it("changing the file, the canonical URL or the reason code un-hides the occurrence", () => {
    const f = finding("ghost", "http-404", ["a.md"]);
    const fps = baselineFrom([f]);
    expect(applyBaseline([f], fps).visible).toEqual([]);
    expect(applyBaseline([finding("ghost", "http-404", ["b.md"])], fps).visible).toHaveLength(1);
    expect(applyBaseline([finding("ghost", "http-404", ["a.md"], "https://example.com/y")], fps).visible).toHaveLength(1);
    expect(applyBaseline([finding("ghost", "http-410", ["a.md"])], fps).visible).toHaveLength(1);
  });

  it("does not mutate its input", () => {
    const f = finding("ghost", "http-404", ["a.md", "b.md"]);
    const before = structuredClone(f);
    const { visible } = applyBaseline([f], new Set([fingerprint("a.md", f.canonicalUrl, "http-404")]));
    expect(f).toEqual(before);
    expect(visible[0]).not.toBe(f);
    expect(visible[0].occurrences.map((o) => o.file)).toEqual(["b.md"]);
  });
});
