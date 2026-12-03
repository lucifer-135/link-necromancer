/**
 * Tests for src/wildcard.ts: the `ignoreUrls` pattern matcher.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compileWildcard, matchesWildcard } from "../src/wildcard.js";

/** Oracle for small inputs: the same language as a RegExp. */
function oracle(pattern: string, text: string): boolean {
  const body = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
    .join("[\\s\\S]*");
  return new RegExp(`^${body}$`).test(text);
}

describe("matchesWildcard", () => {
  it.each<[string, string, boolean]>([
    ["https://example.com/", "https://example.com/", true],
    ["https://example.com/", "https://example.com/x", false],
    ["https://example.com/", "xhttps://example.com/", false],
    ["https://corp.example/*", "https://corp.example/a/b?c=d#e", true],
    ["https://corp.example/*", "https://corp.example.evil.test/", false],
    ["https://*.corp.example/*", "https://a.b.corp.example/x", true],
    ["*", "", true],
    ["*", "anything at all", true],
    ["", "", true],
    ["", "a", false],
    ["**", "x", true],
    ["a*a", "a", false],
    ["a*a", "aa", true],
    ["a*b*c", "abc", true],
    ["a*b*c", "acb", false],
    ["*.pdf", "https://x.test/f.pdf", true],
    ["*.pdf", "https://x.test/f.pdf?x", false],
    // every other character is literal, including regex syntax
    ["https://a.test/?q=(1)", "https://a.test/?q=(1)", true],
    ["https://a.test/.", "https://a.test/x", false],
    ["^https://a\\.test", "^https://a\\.test", true],
    ["^https://a\\.test", "https://a.test", false],
    ["https://a.test/[ab]", "https://a.test/a", false],
    ["https://a.test/?", "https://a.test/x", false],
    // case is significant
    ["https://A.test/", "https://a.test/", false],
  ])("%j against %j is %s", (pattern, text, expected) => {
    expect(matchesWildcard(pattern, text)).toBe(expected);
    expect(compileWildcard(pattern).test(text)).toBe(expected);
  });

  it("keeps the pattern on the compiled matcher", () => {
    expect(compileWildcard("https://*").pattern).toBe("https://*");
  });
});

describe("matchesWildcard: properties", () => {
  const alphabet = fc.constantFrom("a", "b", "*", ".", "/", "?", "\\", "[", "(");
  const pattern = fc.array(alphabet, { maxLength: 12 }).map((c) => c.join(""));
  const text = fc.array(fc.constantFrom("a", "b", ".", "/", "?", "*", "\\"), { maxLength: 16 }).map((c) => c.join(""));

  it("agrees with an equivalent RegExp", () => {
    fc.assert(
      fc.property(pattern, text, (p, t) => {
        expect(matchesWildcard(p, t)).toBe(oracle(p, t));
      }),
      { numRuns: 5000 },
    );
  });

  it("a pattern without * matches only itself", () => {
    fc.assert(
      fc.property(fc.string().filter((s) => !s.includes("*")), fc.string(), (p, t) => {
        expect(matchesWildcard(p, t)).toBe(p === t);
      }),
    );
  });

  it("every text matches itself with any of its characters replaced by *", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.array(fc.nat()), (t, cuts) => {
        const chars = [...t];
        for (const c of cuts) chars[c % chars.length] = "*";
        expect(matchesWildcard(chars.join(""), t)).toBe(true);
      }),
    );
  });

  it("prefix* matches exactly the texts that start with prefix, and *suffix those that end with it", () => {
    const literal = fc.string().filter((s) => !s.includes("*"));
    fc.assert(
      fc.property(literal, fc.string(), (lit, t) => {
        expect(matchesWildcard(`${lit}*`, t)).toBe(t.startsWith(lit));
        expect(matchesWildcard(`*${lit}`, t)).toBe(t.endsWith(lit));
        expect(matchesWildcard(`*${lit}*`, t)).toBe(t.includes(lit));
      }),
    );
  });
});

describe("matchesWildcard: worst cases finish quickly", () => {
  // Generous limit: the matcher is linear, so each case takes a few milliseconds.
  const LIMIT_MS = 2_000;

  it.each<[string, string, string]>([
    ["many stars, no final match", "*a".repeat(5_000) + "b", "a".repeat(100_000)],
    ["long segments that almost match", ("*" + "a".repeat(999) + "b").repeat(50), "a".repeat(200_000)],
    ["prefix and suffix overlap", "a".repeat(50_000) + "*" + "a".repeat(50_001), "a".repeat(100_000)],
    ["no star, near-equal", "a".repeat(100_000) + "b", "a".repeat(100_001)],
  ])("%s", (_label, pattern, text) => {
    const start = performance.now();
    expect(matchesWildcard(pattern, text)).toBe(false);
    expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  });
});
