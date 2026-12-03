/**
 * Markdown code that runs code (core change C2, unbreakable-links R7.2).
 *
 * Fenced code blocks with a shell or empty info string, and inline code
 * spans, are passed to the lexical detector `findCodeRuns`. Matches are
 * positioned in the code text the parser reports, which can lack the
 * indentation or block-quote markers of the source, so each match is mapped
 * back to the source and kept only when the source text at that position
 * is exactly the URL as written. URLs in code that match no pattern stay
 * unextracted (R7.6).
 */

import { findCodeRuns, isShellInfoString } from "../exec/shell.js";
import type { CodeRunContext, CodeRunMatch } from "../exec/types.js";
import type { CharRange, RawHit } from "./source.js";

interface Line {
  start: number;
  text: string;
}

/** Lines of `s` with their start offsets; `\r\n`, `\r` and `\n` end a line. */
function splitLines(s: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  const re = /\r\n|\r|\n/g;
  for (let m = re.exec(s); m !== null; m = re.exec(s)) {
    lines.push({ start, text: s.slice(start, m.index) });
    start = m.index + m[0].length;
  }
  lines.push({ start, text: s.slice(start) });
  return lines;
}

function hit(match: CodeRunMatch, start: number, node: CharRange): RawHit {
  return {
    rawUrl: match.rawUrl,
    url: match.url,
    urlStart: start,
    urlEnd: start + match.rawUrl.length,
    nodeStart: node.start,
    nodeEnd: node.end,
    kind: "code-command",
    linkText: "",
    execution: match.execution,
  };
}

/** One hit per source span; the detector's first kind for a span wins. */
function collect(
  body: string,
  matches: CodeRunMatch[],
  node: CharRange,
  toSource: (offset: number) => number | undefined,
): RawHit[] {
  const out: RawHit[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const start = toSource(m.start);
    if (start === undefined) continue;
    if (body.slice(start, start + m.rawUrl.length) !== m.rawUrl) continue;
    const key = `${start}:${m.rawUrl.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit(m, start, node));
  }
  return out;
}

/**
 * Hits in a `code` node: fenced blocks only, with a shell or empty info
 * string. `value` is the parser's content of the block.
 */
export function codeBlockHits(
  body: string,
  node: CharRange,
  value: string,
  lang: string | null | undefined,
): RawHit[] {
  const raw = body.slice(node.start, node.end);
  if (!/^ {0,3}(?:```|~~~)/.test(raw)) return []; // indented code is not read
  if (!isShellInfoString(lang ?? "")) return [];
  const rawLines = splitLines(raw).slice(1); // skip the opening fence
  const valueLines = splitLines(value);

  // Source offset of the start of each value line, or undefined when unmappable.
  const lineStart = valueLines.map((vl, i): number | undefined => {
    const rl = rawLines[i];
    if (rl === undefined || !rl.text.endsWith(vl.text)) return undefined;
    return node.start + rl.start + rl.text.length - vl.text.length;
  });

  const toSource = (offset: number): number | undefined => {
    let i = valueLines.length - 1;
    while (i > 0 && valueLines[i]!.start > offset) i--;
    const base = lineStart[i];
    const vl = valueLines[i]!;
    if (base === undefined || offset > vl.start + vl.text.length) return undefined;
    return base + (offset - vl.start);
  };
  return collect(body, findCodeRuns(value, "shell-block"), node, toSource);
}

/** Hits in an `inlineCode` node, read from the source between the backtick runs. */
export function inlineCodeHits(body: string, node: CharRange): RawHit[] {
  const raw = body.slice(node.start, node.end);
  const open = /^`+/.exec(raw)?.[0].length ?? 0;
  if (open === 0 || raw.length < 2 * open) return [];
  // Line endings become spaces, as in the parsed value; the length is kept.
  const inner = raw.slice(open, raw.length - open).replace(/[\r\n]/g, " ");
  const context: CodeRunContext = "inline-code";
  const base = node.start + open;
  return collect(body, findCodeRuns(inner, context), node, (offset) => base + offset);
}
