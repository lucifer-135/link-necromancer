/**
 * Minimal glob matcher for `include` and `exclude` (no dependency).
 *
 * Patterns are matched against POSIX paths relative to the scan root and are
 * anchored at both ends, so a pattern with no `/` (such as `CHANGELOG.md`)
 * matches only at the root, the same as minimatch without `matchBase`.
 *
 * Supported: `**` as a whole segment (zero or more directories), `*` and `?`
 * (never crossing `/`), `{a,b}` (nestable), `[abc]`, `[a-z]`, `[!a]`/`[^a]`,
 * and `\` to escape the next character. Dot files are matched like any other
 * name. Unterminated `[` or `{` is literal.
 *
 * Patterns can come from a hostile config file, so nothing here backtracks.
 * The pattern compiles to a list of steps, and matching carries the set of
 * path positions reachable so far through each step. Brace alternatives are
 * steps of their own whose results are joined, so braces are never expanded
 * into strings. Each step costs O(path length), and there are at most as many
 * steps as pattern characters, so a match costs O(pattern length x path
 * length). Pattern length and brace nesting are capped by GLOB_LIMITS.
 */

export const GLOB_LIMITS = Object.freeze({
  /** Longest pattern accepted, in UTF-16 code units. */
  maxPatternLength: 1000,
  /** Deepest brace nesting accepted. */
  maxBraceDepth: 32,
});

export interface GlobMatcher {
  readonly pattern: string;
  /** True when the whole of `path` matches the pattern. */
  test(path: string): boolean;
}

type Step =
  | { kind: "char"; char: string }
  | { kind: "one" } // `?`
  | { kind: "star" } // `*` within a segment
  | { kind: "class"; ranges: ReadonlyArray<readonly [number, number]>; negated: boolean }
  | { kind: "rest" } // a final `**`: anything, `/` included
  | { kind: "dirs" } // `**/`: zero or more whole directories
  | { kind: "alt"; alts: Step[][] };

/** Index of the `]` closing the class that opens at `start`, or -1. */
function classEnd(p: string, start: number): number {
  let i = start + 1;
  if (p[i] === "!" || p[i] === "^") i++;
  if (p[i] === "]") i++;
  for (; i < p.length; i++) {
    if (p[i] === "\\") i++;
    else if (p[i] === "]") return i;
  }
  return -1;
}

/** Index of the `}` closing the brace that opens at `start`, and its top-level alternatives. */
function braceParts(p: string, start: number): { end: number; parts: string[] } | null {
  let depth = 0;
  let last = start + 1;
  const parts: string[] = [];
  for (let i = start; i < p.length; i++) {
    const c = p[i];
    if (c === "\\") {
      i++;
    } else if (c === "[") {
      const e = classEnd(p, i);
      if (e > 0) i = e;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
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
}

/** Ranges of a class body with `\` escapes removed; `a-z` is a range, a `-` at either end is literal. */
function classRanges(body: string): Array<readonly [number, number]> {
  const chars = body.replace(/\\(.)/g, "$1");
  const ranges: Array<readonly [number, number]> = [];
  let i = 0;
  while (i < chars.length) {
    const lo = chars.charCodeAt(i);
    if (chars[i + 1] === "-" && i + 2 < chars.length) {
      ranges.push([lo, chars.charCodeAt(i + 2)]);
      i += 3;
    } else {
      ranges.push([lo, lo]);
      i++;
    }
  }
  return ranges;
}

function parse(p: string, segmentStart: boolean, depth: number): Step[] {
  const steps: Step[] = [];
  let atStart = segmentStart;
  let i = 0;
  while (i < p.length) {
    const c = p[i];

    if (c === "*" && p[i + 1] === "*" && atStart && (i + 2 === p.length || p[i + 2] === "/")) {
      if (i + 2 === p.length) {
        steps.push({ kind: "rest" });
        i += 2;
      } else {
        steps.push({ kind: "dirs" });
        i += 3;
      }
      atStart = true;
      continue;
    }

    atStart = false;
    if (c === "\\" && i + 1 < p.length) {
      steps.push({ kind: "char", char: p[i + 1] });
      i += 2;
    } else if (c === "*") {
      steps.push({ kind: "star" });
      i++;
    } else if (c === "?") {
      steps.push({ kind: "one" });
      i++;
    } else if (c === "[") {
      const end = classEnd(p, i);
      if (end < 0) {
        steps.push({ kind: "char", char: "[" });
        i++;
        continue;
      }
      let body = p.slice(i + 1, end);
      const negated = body.startsWith("!") || body.startsWith("^");
      if (negated) body = body.slice(1);
      steps.push({ kind: "class", ranges: classRanges(body), negated });
      i = end + 1;
    } else if (c === "{") {
      const brace = braceParts(p, i);
      if (!brace) {
        steps.push({ kind: "char", char: "{" });
        i++;
        continue;
      }
      if (depth + 1 > GLOB_LIMITS.maxBraceDepth) {
        throw new RangeError(`glob pattern nests braces more than ${GLOB_LIMITS.maxBraceDepth} deep`);
      }
      const startHere = i === 0 ? segmentStart : p[i - 1] === "/";
      steps.push({ kind: "alt", alts: brace.parts.map((alt) => parse(alt, startHere, depth + 1)) });
      i = brace.end + 1;
    } else {
      steps.push({ kind: "char", char: c });
      if (c === "/") atStart = true;
      i++;
    }
  }
  return steps;
}

function inClass(code: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [lo, hi] of ranges) if (code >= lo && code <= hi) return true;
  return false;
}

/**
 * Positions of `s` reachable after `steps`, given the positions reachable
 * before them (`from[i]` is 1 when the first `i` characters are consumed).
 */
function advance(steps: readonly Step[], s: string, from: Uint8Array): Uint8Array {
  const n = s.length;
  let cur = from;
  for (const step of steps) {
    if (cur.indexOf(1) < 0) return cur;
    const next = new Uint8Array(n + 1);
    switch (step.kind) {
      case "char":
        for (let i = 0; i < n; i++) if (cur[i] && s[i] === step.char) next[i + 1] = 1;
        break;
      case "one":
        for (let i = 0; i < n; i++) if (cur[i] && s[i] !== "/") next[i + 1] = 1;
        break;
      case "class":
        for (let i = 0; i < n; i++) {
          if (cur[i] && s[i] !== "/" && inClass(s.charCodeAt(i), step.ranges) !== step.negated) next[i + 1] = 1;
        }
        break;
      case "star":
        next[0] = cur[0];
        for (let i = 1; i <= n; i++) next[i] = cur[i] || (next[i - 1] && s[i - 1] !== "/") ? 1 : 0;
        break;
      case "rest":
        next.fill(1, cur.indexOf(1));
        break;
      case "dirs": {
        let seen = false;
        for (let i = 0; i <= n; i++) {
          if (cur[i] || (seen && s[i - 1] === "/")) next[i] = 1;
          if (cur[i]) seen = true;
        }
        break;
      }
      case "alt":
        for (const alt of step.alts) {
          const out = advance(alt, s, cur);
          for (let i = 0; i <= n; i++) if (out[i]) next[i] = 1;
        }
        break;
    }
    cur = next;
  }
  return cur;
}

/**
 * Compiles a glob to a matcher anchored at both ends. A leading `/` anchors at
 * the root (as every pattern is). Throws RangeError when the pattern exceeds
 * GLOB_LIMITS.
 */
export function compileGlob(pattern: string): GlobMatcher {
  if (pattern.length > GLOB_LIMITS.maxPatternLength) {
    throw new RangeError(`glob pattern is longer than ${GLOB_LIMITS.maxPatternLength} characters`);
  }
  const p = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  const steps = parse(p, true, 0);
  return {
    pattern,
    test(path: string): boolean {
      const start = new Uint8Array(path.length + 1);
      start[0] = 1;
      return advance(steps, path, start)[path.length] === 1;
    },
  };
}

const cache = new Map<string, GlobMatcher>();

function cached(pattern: string): GlobMatcher {
  let m = cache.get(pattern);
  if (!m) {
    m = compileGlob(pattern);
    if (cache.size > 1000) cache.clear();
    cache.set(pattern, m);
  }
  return m;
}

export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => cached(p).test(path));
}
