/**
 * Unified diff patch formatter (R13.4, R13.5).
 *
 * The patch is a preview of `applyFixes`: it takes the edits from
 * `planByteEdits` in src/patch/plan.ts (what `planFileEdits` returns), so it uses the same fix selection (only
 * `autoApply` candidates at or above `fix.minConfidence`, never a URL on a
 * vampire domain, never a URL that would break the surrounding syntax, never
 * a bare-URL occurrence, never an occurrence whose link runs code) and the same edits (URL replacement, unlink,
 * annotate, Robust Links). Applying it with `git apply` gives exactly the
 * bytes `applyFixes` writes. Nothing else in the file changes, so CRLF
 * endings, a UTF-8 BOM and non-ASCII text are preserved.
 *
 * The output is a git-style unified diff with 3 context lines each side.
 * Unverified findings are listed in a preamble before the first `diff --git`
 * header, one line each, with line breaks and other control characters in
 * URLs and file names escaped; nothing but diff lines ever appears inside a
 * hunk.
 *
 * `fileContents` (path -> raw bytes) is required; without it this throws
 * NecroError 'UNSUPPORTED_FORMAT'. Files missing from it are left out. When
 * a file no longer matches the scanned offsets this throws
 * NecroError 'PATCH_CONFLICT', as `applyFixes` does. When nothing applies,
 * the result is the empty string. An unverified finding that redirected
 * also names where it redirects to in its preamble line.
 *
 * Browser-safe: `fileContents` holds Uint8Array (a Buffer fits) and nothing
 * here uses a Node built-in.
 */

import { NecroError, resolveConfig, type NecroConfig } from "../config.js";
import { decodeUtf8, encodeUtf8, concatBytes } from "../patch/bytes.js";
import { planByteEdits, type PlannedByteEdit } from "../patch/plan.js";
import type { Finding } from "../types.js";
import { findingUrl, toPosixPath } from "./paths.js";
import { sortFindings } from "./order.js";

const CONTEXT_LINES = 3;
const NO_NEWLINE = "\\ No newline at end of file";

interface Edit {
  start: number;
  end: number;
  replacement: Uint8Array;
}

interface ChangeBlock {
  /** First and last old line index (0-based, inclusive). */
  first: number;
  last: number;
  newLines: Uint8Array[];
}

/**
 * Escapes text for one preamble line: backslash, line breaks, tabs, other
 * control characters and the Unicode line and paragraph separators.
 */
export function escapePreambleText(text: string): string {
  return text.replace(/[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => {
    if (c === "\\") return "\\\\";
    if (c === "\n") return "\\n";
    if (c === "\r") return "\\r";
    if (c === "\t") return "\\t";
    return `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}

export function formatPatch(
  findings: Finding[],
  config: NecroConfig,
  fileContents?: ReadonlyMap<string, Uint8Array>,
): string {
  if (!fileContents) {
    throw new NecroError(
      "The patch format needs fileContents to build diff context",
      "UNSUPPORTED_FORMAT",
    );
  }

  const contents = new Map<string, Uint8Array>();
  for (const [path, bytes] of fileContents) contents.set(toPosixPath(path), bytes);

  // The patcher matches occurrences to files by path, so give it POSIX paths.
  // Planning keeps the input order so the edits match applyFixes exactly.
  const posixFindings = findings.map((f) => ({
    ...f,
    occurrences: f.occurrences.map((o) => ({ ...o, file: toPosixPath(o.file) })),
  }));
  const originalOf = new Map<Finding, Finding>();
  posixFindings.forEach((f, i) => originalOf.set(f, findings[i]!));

  const files: string[] = [];
  for (const f of posixFindings) {
    if (f.fixes.length === 0) continue;
    for (const o of f.occurrences) if (contents.has(o.file) && !files.includes(o.file)) files.push(o.file);
  }

  const fixConfig = resolveConfig(config).fix;
  const fileDiffs: string[] = [];
  const touched = new Map<Finding, string[]>();
  for (const file of files.sort()) {
    const bytes = contents.get(file)!;
    const planned: PlannedByteEdit[] = planByteEdits(bytes, file, posixFindings, fixConfig);
    for (const e of planned) {
      const list = touched.get(e.finding) ?? [];
      const where = `${file}:${e.occurrence.line}`;
      if (!list.includes(where)) list.push(where);
      touched.set(e.finding, list);
    }
    const edits = planned.map((e) => ({ start: e.start, end: e.end, replacement: e.bytes }));
    const diff = diffFile(file, bytes, edits);
    if (diff) fileDiffs.push(diff);
  }
  if (fileDiffs.length === 0) return "";

  const notes: string[] = [];
  // Notes in report order; code-running findings are never patched, so never listed.
  const byOriginal = new Map<Finding, Finding>();
  for (const [posix, original] of originalOf) byOriginal.set(original, posix);
  for (const original of sortFindings(findings)) {
    const f = byOriginal.get(original)!;
    const at = touched.get(f);
    if (!f.unverified || !at) continue;
    const url = escapePreambleText(findingUrl(original.canonicalUrl, original.fragment));
    const where = at.map(escapePreambleText).join(", ");
    const finalUrl = original.evidence.finalUrl;
    const redirect = finalUrl === undefined ? "" : `, redirects to ${escapePreambleText(finalUrl)}`;
    notes.push(
      `[unverified] ${f.verdict}/${f.reasonCode} ${url} (confidence ${f.confidence.toFixed(2)}${redirect}) at ${where}: review before applying.`,
    );
  }
  const preamble =
    notes.length > 0 ? `Link Necromancer resurrection patch.\n${notes.join("\n")}\n\n` : "";
  return preamble + fileDiffs.join("");
}

function diffFile(path: string, old: Uint8Array, rawEdits: Edit[]): string | undefined {
  const edits = nonOverlapping(rawEdits);
  if (edits.length === 0) return undefined;

  const starts = lineStarts(old);
  const lineEnd = (i: number): number => starts[i + 1] ?? old.length;
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Group edits that touch the same old lines into change blocks.
  const groups: Array<{ first: number; last: number; edits: Edit[] }> = [];
  for (const e of edits) {
    const first = lineOf(e.start);
    // An insertion (start = end) changes the line it is inserted into.
    const last = e.end > e.start ? lineOf(e.end - 1) : first;
    const prev = groups[groups.length - 1];
    if (prev && first <= prev.last) {
      prev.last = Math.max(prev.last, last);
      prev.edits.push(e);
    } else {
      groups.push({ first, last, edits: [e] });
    }
  }

  const blocks: ChangeBlock[] = groups.map((g) => {
    const parts: Uint8Array[] = [];
    let cursor = starts[g.first]!;
    for (const e of g.edits) {
      parts.push(old.subarray(cursor, e.start), e.replacement);
      cursor = e.end;
    }
    parts.push(old.subarray(cursor, lineEnd(g.last)));
    return { first: g.first, last: g.last, newLines: splitLines(concatBytes(parts)) };
  });

  // Group blocks into hunks when their context would touch or overlap.
  const hunks: ChangeBlock[][] = [];
  for (const b of blocks) {
    const current = hunks[hunks.length - 1];
    const prev = current?.[current.length - 1];
    if (current && prev && b.first - prev.last - 1 <= 2 * CONTEXT_LINES) current.push(b);
    else hunks.push([b]);
  }

  const lineCount = starts.length;
  const oldLine = (i: number): Uint8Array => old.subarray(starts[i]!, lineEnd(i));

  const out: string[] = [
    `diff --git ${quotePath(`a/${path}`)} ${quotePath(`b/${path}`)}\n`,
    `--- ${quotePath(`a/${path}`)}\n`,
    `+++ ${quotePath(`b/${path}`)}\n`,
  ];

  let delta = 0;
  for (const hunk of hunks) {
    const from = Math.max(0, hunk[0]!.first - CONTEXT_LINES);
    const to = Math.min(lineCount - 1, hunk[hunk.length - 1]!.last + CONTEXT_LINES);
    const body: string[] = [];
    let oldCount = 0;
    let newCount = 0;

    let i = from;
    let bi = 0;
    while (i <= to) {
      const block = hunk[bi];
      if (block && block.first === i) {
        for (let j = block.first; j <= block.last; j++) body.push(renderLine("-", oldLine(j)));
        for (const nl of block.newLines) body.push(renderLine("+", nl));
        oldCount += block.last - block.first + 1;
        newCount += block.newLines.length;
        i = block.last + 1;
        bi++;
      } else {
        body.push(renderLine(" ", oldLine(i)));
        oldCount++;
        newCount++;
        i++;
      }
    }

    const newStart = from + 1 + delta;
    out.push(`@@ -${from + 1},${oldCount} +${newStart},${newCount} @@\n`, ...body);
    delta += newCount - oldCount;
  }
  return out.join("");
}

/** Sort by start and drop exact duplicates and overlapping edits. */
function nonOverlapping(edits: Edit[]): Edit[] {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Edit[] = [];
  for (const e of sorted) {
    const prev = out[out.length - 1];
    if (prev && e.start < prev.end) continue;
    out.push(e);
  }
  return out;
}

/** Byte offset of the start of every line. A trailing "\n" does not start a line. */
function lineStarts(buf: Uint8Array): number[] {
  const starts = [0];
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) {
    if (i + 1 < buf.length) starts.push(i + 1);
  }
  return starts;
}

/** Split into lines, each keeping its "\n" terminator (the last may lack one). */
function splitLines(buf: Uint8Array): Uint8Array[] {
  const lines: Uint8Array[] = [];
  let start = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) {
    lines.push(buf.subarray(start, i + 1));
    start = i + 1;
  }
  if (start < buf.length) lines.push(buf.subarray(start));
  return lines;
}

function renderLine(prefix: string, line: Uint8Array): string {
  const text = decodeUtf8(line);
  if (text.endsWith("\n")) return `${prefix}${text}`;
  return `${prefix}${text}\n${NO_NEWLINE}\n`;
}

/** Quote a diff path the way git does when it has special or non-ASCII bytes. */
function quotePath(p: string): string {
  const bytes = encodeUtf8(p);
  const special = (b: number): boolean => b === 0x22 || b === 0x5c || b < 0x20 || b >= 0x7f;
  if (!bytes.some(special)) return p;
  let out = '"';
  for (const byte of bytes) {
    if (byte === 0x22) out += '\\"';
    else if (byte === 0x5c) out += "\\\\";
    else if (byte === 0x09) out += "\\t";
    else if (byte === 0x0a) out += "\\n";
    else if (byte < 0x20 || byte >= 0x7f) out += `\\${byte.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(byte);
  }
  return `${out}"`;
}
