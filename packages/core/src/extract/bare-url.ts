/**
 * Regex fallback extractor for text files that are not Markdown, MDX, HTML or
 * package.json. Occurrences are `bare-url`: reported, never auto-fixed (R2.4).
 */

import type { CharRange, RawHit } from "./source.js";
import { overlaps } from "./source.js";

// Not preceded by a scheme-ish character, so `xhttps://` is not a URL start.
const BARE_URL_RE = /(?<![A-Za-z0-9+.-])https?:\/\/[^\s<>"'`]+/gi;

const TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "*", "'"]);
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Strip trailing punctuation and unbalanced closing brackets. */
export function trimBareUrl(candidate: string): string {
  let s = candidate;
  for (;;) {
    const last = s.charAt(s.length - 1);
    if (TRAILING_PUNCT.has(last)) {
      s = s.slice(0, -1);
      continue;
    }
    const opener = CLOSERS[last];
    if (opener !== undefined && count(s, last) > count(s, opener)) {
      s = s.slice(0, -1);
      continue;
    }
    return s;
  }
}

/**
 * Find bare http(s) URLs in `text` between `from` and `to`, skipping any match
 * that overlaps one of the `exclude` ranges. Indices are relative to `text`.
 */
export function extractBareUrls(
  text: string,
  exclude: CharRange[] = [],
  from = 0,
  to = text.length,
): RawHit[] {
  const hits: RawHit[] = [];
  const slice = text.slice(0, to);
  BARE_URL_RE.lastIndex = from;
  for (let m = BARE_URL_RE.exec(slice); m !== null; m = BARE_URL_RE.exec(slice)) {
    const raw = trimBareUrl(m[0]);
    // A scheme with nothing after it is not a URL.
    if (/^https?:\/\/$/i.test(raw)) continue;
    const range = { start: m.index, end: m.index + raw.length };
    if (exclude.some((r) => overlaps(r, range))) continue;
    hits.push({
      rawUrl: raw,
      url: raw,
      urlStart: range.start,
      urlEnd: range.end,
      nodeStart: range.start,
      nodeEnd: range.end,
      kind: "bare-url",
      linkText: "",
    });
  }
  return hits;
}
