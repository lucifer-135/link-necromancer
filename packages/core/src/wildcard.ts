/**
 * Wildcard patterns for `ignoreUrls`.
 *
 * `*` matches any run of characters, including none; every other character
 * is literal and compared exactly (case-sensitive, by UTF-16 code unit). A
 * pattern matches only the whole canonical URL.
 *
 * Arbitrary regular expressions cannot be run safely in JavaScript, so
 * patterns from a config file use this instead. Matching runs in
 * O(pattern length + text length): the pattern splits at `*` into literal
 * segments, the first must be a prefix and the last a suffix, and each
 * middle segment is found at its leftmost position after the previous one
 * with a Knuth-Morris-Pratt search. Taking the leftmost occurrence is always
 * safe, because `*` on either side absorbs whatever lies between.
 *
 * No Node built-ins are used, so the web app can run this in any runtime.
 */

export interface WildcardMatcher {
  readonly pattern: string;
  /** True when the whole of `text` matches the pattern. */
  test(text: string): boolean;
}

/** KMP failure table: `fail[i]` is the length of the longest proper border of `s.slice(0, i + 1)`. */
function failureTable(s: string): Int32Array {
  const fail = new Int32Array(s.length);
  let k = 0;
  for (let i = 1; i < s.length; i++) {
    while (k > 0 && s[i] !== s[k]) k = fail[k - 1];
    if (s[i] === s[k]) k++;
    fail[i] = k;
  }
  return fail;
}

interface Segment {
  text: string;
  fail: Int32Array;
}

/** Index of the first occurrence of `seg` in `text[from, to)`, or -1. */
function indexWithin(text: string, seg: Segment, from: number, to: number): number {
  const s = seg.text;
  let k = 0;
  for (let i = from; i < to; i++) {
    while (k > 0 && text[i] !== s[k]) k = seg.fail[k - 1];
    if (text[i] === s[k]) k++;
    if (k === s.length) return i - s.length + 1;
  }
  return -1;
}

export function compileWildcard(pattern: string): WildcardMatcher {
  const parts = pattern.split("*");
  if (parts.length === 1) {
    return { pattern, test: (text) => text === pattern };
  }
  const head = parts[0];
  const tail = parts[parts.length - 1];
  const middle: Segment[] = parts
    .slice(1, -1)
    .filter((p) => p !== "")
    .map((p) => ({ text: p, fail: failureTable(p) }));
  return {
    pattern,
    test(text: string): boolean {
      if (text.length < head.length + tail.length) return false;
      if (!text.startsWith(head) || !text.endsWith(tail)) return false;
      let pos = head.length;
      const end = text.length - tail.length;
      for (const seg of middle) {
        const at = indexWithin(text, seg, pos, end);
        if (at < 0) return false;
        pos = at + seg.text.length;
      }
      return true;
    },
  };
}

/** One-off form of `compileWildcard(pattern).test(text)`. */
export function matchesWildcard(pattern: string, text: string): boolean {
  return compileWildcard(pattern).test(text);
}
