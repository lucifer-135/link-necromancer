/**
 * Tests for src/node/glob.ts (correctness property 14 of the cli-and-action design).
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compileGlob, matchesAny } from "../src/node/index.js";
import { GLOB_LIMITS } from "../src/node/glob.js";

const CASES: Array<[pattern: string, path: string, expected: boolean]> = [
  // `**/` matches zero or more directories
  ["**/*.md", "README.md", true],
  ["**/*.md", "docs/a.md", true],
  ["**/*.md", "docs/deep/er/a.md", true],
  ["docs/**/*.md", "docs/a.md", true],
  ["docs/**/*.md", "docs/x/y/a.md", true],
  ["docs/**/*.md", "other/docs/a.md", false],
  ["**/node_modules/**", "node_modules/x/README.md", true],
  ["**/node_modules/**", "a/node_modules/b/c.md", true],
  ["**/node_modules/**", "a/node_modulesx/c.md", false],
  [".necromancer/**", ".necromancer/cache/x.json", true],
  [".necromancer/**", "a/.necromancer/x.json", false],
  ["**", "any/thing/at/all.md", true],
  // `*` and `?` never cross `/`
  ["*.md", "README.md", true],
  ["*.md", "docs/a.md", false],
  ["docs/*.md", "docs/a.md", true],
  ["docs/*.md", "docs/x/a.md", false],
  ["?.md", "a.md", true],
  ["?.md", "ab.md", false],
  ["a?b.md", "a/b.md", false],
  ["*", "a/b", false],
  // braces
  ["**/*.{md,mdx}", "a/b.md", true],
  ["**/*.{md,mdx}", "a/b.mdx", true],
  ["**/*.{md,mdx}", "a/b.markdown", false],
  ["**/*.{md,mdx,html,htm}", "index.htm", true],
  ["{docs,guides}/*.md", "guides/a.md", true],
  ["{docs,guides}/*.md", "blog/a.md", false],
  ["a.{x,{y,z}}", "a.z", true],
  // character classes
  ["[ab].md", "a.md", true],
  ["[ab].md", "c.md", false],
  ["[a-c].md", "b.md", true],
  ["[!a].md", "a.md", false],
  ["[!a].md", "b.md", true],
  ["[^a].md", "b.md", true],
  ["a[/]b", "a/b", false],
  // root-only patterns without `/`
  ["CHANGELOG.md", "CHANGELOG.md", true],
  ["CHANGELOG.md", "docs/CHANGELOG.md", false],
  ["**/package.json", "package.json", true],
  ["**/package.json", "packages/x/package.json", true],
  ["package.json", "packages/x/package.json", false],
  // regex metacharacters in literal parts
  ["a+b(1).md", "a+b(1).md", true],
  ["a+b(1).md", "aab1.md", false],
  ["x.md", "xamd", false],
  ["$^|.md", "$^|.md", true],
  ["docs/a\\*b.md", "docs/a*b.md", true],
  ["docs/a\\*b.md", "docs/axb.md", false],
  // dot files are matched like any other name
  ["**/*.md", ".github/README.md", true],
  // leading slash anchors at the root
  ["/README.md", "README.md", true],
];

describe("compileGlob", () => {
  it.each(CASES)("%s against %s is %s", (pattern, path, expected) => {
    expect(compileGlob(pattern).test(path)).toBe(expected);
  });

  it("anchors the whole path", () => {
    expect(compileGlob("a.md").test("xa.md")).toBe(false);
    expect(compileGlob("a.md").test("a.mdx")).toBe(false);
  });

  it("treats an unterminated class or brace literally", () => {
    expect(compileGlob("a[b.md").test("a[b.md")).toBe(true);
    expect(compileGlob("a{b.md").test("a{b.md")).toBe(true);
  });
});

describe("matchesAny", () => {
  it("is true when any pattern matches and false for an empty list", () => {
    expect(matchesAny("docs/a.md", ["*.html", "**/*.md"])).toBe(true);
    expect(matchesAny("docs/a.md", ["*.html"])).toBe(false);
    expect(matchesAny("docs/a.md", [])).toBe(false);
  });
});

describe("compileGlob: more cases", () => {
  it.each<[string, string, boolean]>([
    ["docs/**", "docs/", true],
    ["docs/**", "docs", false],
    ["a/**/b", "a/b", true],
    ["a/**/b", "a/x/y/b", true],
    ["a/**/b", "a/xb", false],
    ["a**b", "axyb", true],
    ["a**b", "ax/yb", false],
    ["x/**y", "x/ay", true],
    ["x/**y", "x/a/y", false],
    ["**/", "a/b/", true],
    ["{a/,}**/c", "a/c", true],
    ["{a,b}/**/c", "b/x/c", true],
    ["[a-c-e].md", "-.md", true],
    ["[a-c-e].md", "d.md", false],
    ["[z-a].md", "m.md", false],
    ["[]].md", "].md", true],
    ["[!]].md", "a.md", true],
    ["[\\]].md", "].md", true],
    ["[!/]", "/", false],
    ["a\\", "a\\", true],
    ["{a}", "{a}", true],
    ["{a,b", "{a,b", true],
    ["a{,b}", "a", true],
    ["**/node_modules/**", "a/node_modules/x\ny", true],
  ])("%j against %j is %s", (pattern, path, expected) => {
    expect(compileGlob(pattern).test(path)).toBe(expected);
  });
});

describe("compileGlob: limits", () => {
  it("rejects a pattern longer than the limit and braces nested deeper than the limit", () => {
    expect(() => compileGlob("a".repeat(GLOB_LIMITS.maxPatternLength))).not.toThrow();
    expect(() => compileGlob("a".repeat(GLOB_LIMITS.maxPatternLength + 1))).toThrow(RangeError);
    const nest = (d: number): string => "{a,".repeat(d) + "b" + "}".repeat(d);
    expect(compileGlob(nest(GLOB_LIMITS.maxBraceDepth)).test("b")).toBe(true);
    expect(() => compileGlob(nest(GLOB_LIMITS.maxBraceDepth + 1))).toThrow(RangeError);
  });
});

describe("compileGlob: worst cases finish quickly", () => {
  // Generous limits: each case takes well under a millisecond per path.
  const LIMIT_MS = 2_000;

  function timed(pattern: string, path: string): { ms: number; result: boolean } {
    const start = performance.now();
    const result = compileGlob(pattern).test(path);
    return { ms: performance.now() - start, result };
  }

  it.each<[string, string, string]>([
    ["40 ** segments", "**/".repeat(40) + "x", "a/".repeat(60) + "y"],
    ["eight ** segments on a short path", "**/".repeat(8) + "z", "a/b/c/d/e/f/g/h/i/j"],
    ["many stars", "*a".repeat(200) + "b", "a".repeat(400)],
    ["many braces", "{a,b,c,d}".repeat(100) + "x", "a".repeat(300)],
    [
      "nested braces with ** inside",
      "{**/,{**/,{**/,{**/,{**/,{**/,{**/,{**/,x}}}}}}}}".repeat(4) + "q",
      "a/".repeat(100) + "r",
    ],
  ])("%s", (_label, pattern, path) => {
    const { ms, result } = timed(pattern, path);
    expect(result).toBe(false);
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  it("matches a 1,000-character pattern against a 4,000-character path within the limit", () => {
    const pattern = ("**/" + "*{a,b}?[!/]").repeat(70).slice(0, GLOB_LIMITS.maxPatternLength);
    const path = "ab/".repeat(1333) + "c";
    const start = performance.now();
    compileGlob(pattern).test(path);
    expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  });
});

/**
 * The RegExp translation this matcher replaced, kept here as an oracle for
 * paths without line breaks (where `.` in the old regex behaved like any character).
 */
function referenceRegex(pattern: string): RegExp {
  const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const escapeClass = (s: string): string => s.replace(/[\\\]^[]/g, "\\$&");
  const classEnd = (p: string, start: number): number => {
    let i = start + 1;
    if (p[i] === "!" || p[i] === "^") i++;
    if (p[i] === "]") i++;
    for (; i < p.length; i++) {
      if (p[i] === "\\") i++;
      else if (p[i] === "]") return i;
    }
    return -1;
  };
  const braceParts = (p: string, start: number): { end: number; parts: string[] } | null => {
    let depth = 0;
    let last = start + 1;
    const parts: string[] = [];
    for (let i = start; i < p.length; i++) {
      const c = p[i];
      if (c === "\\") i++;
      else if (c === "[") {
        const e = classEnd(p, i);
        if (e > 0) i = e;
      } else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          parts.push(p.slice(last, i));
          return parts.length > 1 ? { end: i, parts } : null;
        }
      } else if (c === "," && depth === 1) {
        parts.push(p.slice(last, i));
        last = i + 1;
      }
    }
    return null;
  };
  const translate = (p: string, segmentStart: boolean): string => {
    let out = "";
    let atStart = segmentStart;
    let i = 0;
    while (i < p.length) {
      const c = p[i];
      if (c === "*" && p[i + 1] === "*" && atStart && (i + 2 === p.length || p[i + 2] === "/")) {
        if (i + 2 === p.length) {
          out += ".*";
          i += 2;
        } else {
          out += "(?:.*/)?";
          i += 3;
        }
        atStart = true;
        continue;
      }
      atStart = false;
      if (c === "\\" && i + 1 < p.length) {
        out += escapeRegex(p[i + 1]);
        i += 2;
      } else if (c === "*") {
        out += "[^/]*";
        i++;
      } else if (c === "?") {
        out += "[^/]";
        i++;
      } else if (c === "[") {
        const end = classEnd(p, i);
        if (end < 0) {
          out += "\\[";
          i++;
          continue;
        }
        let body = p.slice(i + 1, end);
        const negated = body.startsWith("!") || body.startsWith("^");
        if (negated) body = body.slice(1);
        const cls = escapeClass(body.replace(/\\(.)/g, "$1"));
        out += negated ? `[^/${cls}]` : `(?:(?!/)[${cls}])`;
        i = end + 1;
      } else if (c === "{") {
        const brace = braceParts(p, i);
        if (!brace) {
          out += "\\{";
          i++;
          continue;
        }
        const startHere = i === 0 ? segmentStart : p[i - 1] === "/";
        out += `(?:${brace.parts.map((alt) => translate(alt, startHere)).join("|")})`;
        i = brace.end + 1;
      } else {
        out += escapeRegex(c);
        if (c === "/") atStart = true;
        i++;
      }
    }
    return out;
  };
  const p = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  return new RegExp(`^${translate(p, true)}$`);
}

describe("compileGlob: agreement with the replaced RegExp translation", () => {
  const token = fc.constantFrom(
    "a", "b", ".", "/", "*", "**", "**/", "?", "\\*", "\\", "[ab]", "[!a]", "[a-b]", "[]]", "[",
    "{a,b}", "{a,**/}", "{,a/}", "{a,{b,c}}", "{", "}", ",", "-",
  );
  const pattern = fc.array(token, { maxLength: 8 }).map((t) => t.join(""));
  const path = fc.array(fc.constantFrom("a", "b", "c", "/", ".", "*", "[", "]", "-"), { maxLength: 10 }).map((c) => c.join(""));

  it("gives the same answer for every generated pattern and path", () => {
    fc.assert(
      fc.property(pattern, path, (p, s) => {
        let expected: boolean;
        try {
          expected = referenceRegex(p).test(s);
        } catch {
          return; // the old translation threw for some classes, such as [b-a]
        }
        expect(compileGlob(p).test(s)).toBe(expected);
      }),
      { numRuns: 3000 },
    );
  });
});
