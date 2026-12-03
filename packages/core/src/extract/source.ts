/**
 * Shared helpers for the file-type extractors.
 *
 * Handlers work in UTF-16 character indices of the decoded text (which is what
 * parsers report). `SourceText` converts those indices to UTF-8 byte offsets
 * with the BOM-aware helper from the normalizer, and to 1-based line/column.
 */

import type { ExecutionKind } from "../exec/types.js";
import { charIndexToByteOffset } from "../normalize/idn.js";
import type { OccurrenceKind } from "../types.js";

/** A URL found by a handler, positioned in character indices of `SourceText.text`. */
export interface RawHit {
  rawUrl: string;
  /** Decoded URL (escapes and entities resolved) before percent-decoding. */
  url: string;
  urlStart: number;
  urlEnd: number;
  nodeStart: number;
  nodeEnd: number;
  /** Character index of the `>` that closes an `<a>` opening tag. */
  openTagEnd?: number;
  kind: OccurrenceKind;
  linkText: string;
  /** Set when people execute or install what the URL points at. */
  execution?: ExecutionKind;
}

/** Character half-open range. */
export interface CharRange {
  start: number;
  end: number;
}

export class SourceText {
  /** Decoded text, with any U+FEFF BOM kept at index 0. */
  readonly text: string;
  /** 1 when the text starts with a BOM, else 0. */
  readonly bomLength: number;
  private readonly lineStarts: number[];
  private lastChar = 0;
  private lastByte = 0;

  constructor(content: Buffer) {
    // Buffer#toString keeps the BOM, so parser indices on `body` plus
    // `bomLength` are valid indices into `text`.
    this.text = content.toString("utf8");
    this.bomLength = this.text.charCodeAt(0) === 0xfeff ? 1 : 0;
    this.lineStarts = [0];
    for (let i = 0; i < this.text.length; i++) {
      if (this.text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
    }
  }

  /** The text without the BOM; parsers receive this. */
  get body(): string {
    return this.text.slice(this.bomLength);
  }

  /** UTF-8 byte offset of a character index in `text`. */
  byteOffset(charIndex: number): number {
    // Extractors ask for offsets mostly in increasing order, so measure only
    // the segment since the previous answer when possible.
    if (charIndex >= this.lastChar) {
      const delta = charIndexToByteOffset(
        this.text.slice(this.lastChar),
        charIndex - this.lastChar,
      );
      this.lastByte += delta;
    } else {
      this.lastByte = charIndexToByteOffset(this.text, charIndex);
    }
    this.lastChar = charIndex;
    return this.lastByte;
  }

  /** 1-based line and UTF-16 column; the BOM does not count as a column. */
  lineCol(charIndex: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= charIndex) lo = mid;
      else hi = mid - 1;
    }
    const lineStart = lo === 0 ? this.bomLength : this.lineStarts[lo];
    return { line: lo + 1, col: charIndex - lineStart + 1 };
  }
}

/** True when the ranges share at least one character. */
export function overlaps(a: CharRange, b: CharRange): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Collapse runs of whitespace and trim, for display link text. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}
