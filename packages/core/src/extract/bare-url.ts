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
 * A bare address ends before `][`: in `[https://a.dev/faq][FAQ]` the
 * address is followed by a reference-style link label (R2.11).
 */
export function cutAtReferenceBracket(candidate: string): string {
  const idx = candidate.indexOf("][");
  return idx === -1 ? candidate : candidate.slice(0, idx);
}

/** True when a `rel` value names a connection hint: `preconnect` or `dns-prefetch` (R2.12). */
export function isConnectionHintRel(rel: string): boolean {
  return rel
    .toLowerCase()
    .split(/\s+/)
    .some((token) => token === "preconnect" || token === "dns-prefetch");
}

/** How far back from a URL the opening `<link` of its tag may be. */
const MAX_TAG_LOOKBACK = 2000;

const REL_ATTR_RE = /\brel\s*=\s*(?:\{\s*)?(?:(["'`])([^"'`]*)\1|([^\s>"'`{}]+))/;

/**
 * True when the URL at `start` sits inside a `<link>` tag (HTML in a text
 * file, JSX, MDX) whose `rel` is `preconnect` or `dns-prefetch`. Such a tag
 * names a server, not a page.
 */
export function insideConnectionHint(text: string, start: number): boolean {
  const open = text.lastIndexOf("<", start);
  if (open === -1 || start - open > MAX_TAG_LOOKBACK) return false;
  const before = text.slice(open, start);
  // `<Link>` is a component (next/link), not the HTML element.
  if (before.includes(">") || !/^<(?:link|LINK)[\s/]/.test(before)) return false;
  const close = text.indexOf(">", start);
  const tag = text.slice(open, close === -1 ? Math.min(text.length, start + MAX_TAG_LOOKBACK) : close);
  const rel = REL_ATTR_RE.exec(tag);
  return rel !== null && isConnectionHintRel(rel[2] ?? rel[3] ?? "");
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
    const raw = trimBareUrl(cutAtReferenceBracket(m[0]));
    // A scheme with nothing after it is not a URL.
    if (/^https?:\/\/$/i.test(raw)) continue;
    const range = { start: m.index, end: m.index + raw.length };
    if (exclude.some((r) => overlaps(r, range))) continue;
    if (insideConnectionHint(text, range.start)) continue;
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
