/**
 * Tests for src/seance/shingle.ts: tokenisation, 5-word shingles and Jaccard.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { shingleJaccard, shingles, tokenize } from "../src/seance/shingle.js";

describe("tokenize", () => {
  it("lowercases and splits on non-word characters", () => {
    expect(tokenize("Hello, World! It's 2024.")).toEqual([
      "hello",
      "world",
      "it",
      "s",
      "2024",
    ]);
  });

  it("keeps non-Latin letters as word characters", () => {
    expect(tokenize("Ünïcode テスト données")).toEqual([
      "ünïcode",
      "テスト",
      "données",
    ]);
  });

  it("returns an empty array for whitespace or punctuation only", () => {
    expect(tokenize("   \n\t ...!! ")).toEqual([]);
  });
});

describe("shingles", () => {
  it("builds overlapping 5-word shingles by default", () => {
    const s = shingles("a b c d e f");
    expect([...s].sort()).toEqual(["a b c d e", "b c d e f"]);
  });

  it("uses the whole token run as one shingle when shorter than k", () => {
    expect([...shingles("page not found")]).toEqual(["page not found"]);
  });

  it("returns an empty set for empty text", () => {
    expect(shingles("").size).toBe(0);
  });

  it("honours a custom k", () => {
    expect([...shingles("a b c", 2)].sort()).toEqual(["a b", "b c"]);
  });
});

describe("shingleJaccard", () => {
  it("defines J(empty, empty) = 1", () => {
    expect(shingleJaccard("", "")).toBe(1);
    expect(shingleJaccard("  ", "!!!")).toBe(1);
  });

  it("is 0 when exactly one side is empty", () => {
    expect(shingleJaccard("", "one two three four five")).toBe(0);
    expect(shingleJaccard("one two three four five", "")).toBe(0);
  });

  it("is 1 for identical text regardless of case and punctuation", () => {
    expect(
      shingleJaccard(
        "The quick brown fox jumps over the lazy dog.",
        "the QUICK brown fox, jumps over the lazy dog",
      ),
    ).toBe(1);
  });

  it("is 0 for completely different text", () => {
    expect(
      shingleJaccard(
        "alpha beta gamma delta epsilon zeta",
        "one two three four five six",
      ),
    ).toBe(0);
  });

  it("computes |A∩B| / |A∪B| over the shingle sets", () => {
    // A = {abcde, bcdef}, B = {abcde, bcdeg}: 1 shared of 3 total
    expect(shingleJaccard("a b c d e f", "a b c d e g")).toBeCloseTo(1 / 3, 10);
  });

  it("supports a custom shingle size", () => {
    // k = 1: {a,b,c} vs {a,b,d} -> 2/4
    expect(shingleJaccard("a b c", "a b d", 1)).toBeCloseTo(0.5, 10);
  });

  it("rejects a non-positive or non-integer k", () => {
    expect(() => shingleJaccard("a", "b", 0)).toThrow(RangeError);
    expect(() => shingleJaccard("a", "b", 2.5)).toThrow(RangeError);
  });
});

describe("shingleJaccard properties (fast-check)", () => {
  const words = fc.array(fc.string({ minLength: 1 }), { minLength: 0 });
  const wordy = fc.array(
    fc.constantFrom("lorem", "ipsum", "dolor", "sit", "amet", "page", "not", "found"),
    { minLength: 0, maxLength: 40 },
  );

  it("is symmetric and within [0, 1] for arbitrary strings", () => {
    fc.assert(
      fc.property(words, words, (a, b) => {
        const jab = shingleJaccard(a.join(" "), b.join(" "));
        const jba = shingleJaccard(b.join(" "), a.join(" "));
        expect(jab).toBe(jba);
        expect(jab).toBeGreaterThanOrEqual(0);
        expect(jab).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("is symmetric and within [0, 1] for overlapping vocabularies", () => {
    fc.assert(
      fc.property(wordy, wordy, (a, b) => {
        const jab = shingleJaccard(a.join(" "), b.join(" "));
        const jba = shingleJaccard(b.join(" "), a.join(" "));
        expect(jab).toBe(jba);
        expect(jab).toBeGreaterThanOrEqual(0);
        expect(jab).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("equals 1 for identical text, including empty", () => {
    fc.assert(
      fc.property(words, (a) => {
        const text = a.join(" ");
        expect(shingleJaccard(text, text)).toBe(1);
      }),
    );
  });
});
