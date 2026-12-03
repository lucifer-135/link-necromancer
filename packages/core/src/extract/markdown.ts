/**
 * Markdown / MDX extractor (unified + remark-parse + remark-gfm, plus
 * remark-mdx for .mdx files).
 *
 * remark reports node positions but not the position of the destination
 * inside `[text](dest)`, and its `url` is already unescaped. The destination
 * span is therefore re-read from the source with the CommonMark rules, so that
 * `rawUrl` is the text exactly as written.
 *
 * Code blocks and inline code produce occurrences only for shell commands
 * that run or install code from a URL (`code-command`, see code-runs.ts);
 * other URLs in code are left alone. Raw HTML nodes go
 * through the HTML extractor; any other http(s) text the parser did not link
 * (HTML comments, MDX JSX attributes, ...) is picked up as `bare-url`.
 */

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import { cutAtReferenceBracket, extractBareUrls, trimBareUrl } from "./bare-url.js";
import { extractHtml } from "./html.js";
import { codeBlockHits, inlineCodeHits } from "./code-runs.js";
import type { CharRange, RawHit } from "./source.js";

/** The subset of mdast used here; remark's Root is structurally assignable. */
interface MdNode {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MdNode[];
  value?: string;
  url?: string;
  alt?: string | null;
  label?: string | null;
  identifier?: string;
  /** Info-string language of a `code` node. */
  lang?: string | null;
}

const EXCLUDED_TYPES = new Set(["code", "inlineCode", "link", "image", "definition"]);

function parseTree(body: string, mdx: boolean): MdNode {
  if (mdx) {
    try {
      const tree: MdNode = unified().use(remarkParse).use(remarkMdx).use(remarkGfm).parse(body);
      return tree;
    } catch {
      // Invalid MDX: read it as plain Markdown rather than losing every link.
    }
  }
  const tree: MdNode = unified().use(remarkParse).use(remarkGfm).parse(body);
  return tree;
}

function toText(node: MdNode): string {
  if (node.type === "image") return node.alt ?? "";
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(toText).join("");
}

function isAsciiPunct(ch: string): boolean {
  return /^[!-/:-@[-`{-~]$/.test(ch);
}

/** Index of the `]` matching the `[` at `open`, honouring backslash escapes. */
function findCloseBracket(s: string, open: number, limit: number): number {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    const c = s.charAt(i);
    if (c === "\\") {
      i++;
    } else if (c === "[") {
      depth++;
    } else if (c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Read a CommonMark link destination starting at `i` (just after `(` or `:`).
 * Returns the span of the destination text, without `<` `>` for the
 * angle-bracket form.
 */
function parseDestination(s: string, i: number, limit: number): CharRange | undefined {
  let p = i;
  while (p < limit && (s.charAt(p) === " " || s.charAt(p) === "\t")) p++;
  if (s.startsWith("\r\n", p)) p += 2;
  else if (s.charAt(p) === "\n" || s.charAt(p) === "\r") p += 1;
  while (p < limit && (s.charAt(p) === " " || s.charAt(p) === "\t")) p++;

  if (s.charAt(p) === "<") {
    const start = p + 1;
    for (let q = start; q < limit; q++) {
      const c = s.charAt(q);
      if (c === "\\") q++;
      else if (c === ">") return { start, end: q };
      else if (c === "\n" || c === "<") return undefined;
    }
    return undefined;
  }

  const start = p;
  let depth = 0;
  while (p < limit) {
    const c = s.charAt(p);
    if (c === "\\" && isAsciiPunct(s.charAt(p + 1))) {
      p += 2;
      continue;
    }
    if (c <= " " || c === "\u007f") break;
    if (c === "(") depth++;
    if (c === ")") {
      if (depth === 0) break;
      depth--;
    }
    p++;
  }
  return p > start ? { start, end: p } : undefined;
}

function spanOf(node: MdNode): CharRange | undefined {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? undefined : { start, end };
}

/** Destination span for a `link` node, plus its kind. */
function linkDestination(
  body: string,
  node: MdNode,
  span: CharRange,
): { dest: CharRange | undefined; kind: RawHit["kind"] } {
  const first = body.charAt(span.start);
  if (first === "<") {
    return { dest: { start: span.start + 1, end: span.end - 1 }, kind: "autolink" };
  }
  if (first !== "[") {
    // GFM autolink literal: the node is the URL text itself.
    return { dest: span, kind: "autolink" };
  }
  const kids = node.children ?? [];
  const lastEnd = kids.length > 0 ? spanOf(kids[kids.length - 1])?.end : undefined;
  let close =
    lastEnd !== undefined && body.charAt(lastEnd) === "]"
      ? lastEnd
      : findCloseBracket(body, span.start, span.end);
  if (close === -1 || body.charAt(close + 1) !== "(") close = -1;
  return {
    dest: close === -1 ? undefined : parseDestination(body, close + 2, span.end),
    kind: "inline-link",
  };
}

/** Last resort: locate the parsed URL text literally inside the node. */
function literalFallback(body: string, url: string, span: CharRange): CharRange | undefined {
  const idx = body.slice(span.start, span.end).indexOf(url);
  return idx === -1 ? undefined : { start: span.start + idx, end: span.start + idx + url.length };
}

/**
 * Extract URLs from Markdown/MDX `body` (BOM already removed). Returned
 * indices are `offset + local`.
 */
export function extractMarkdown(body: string, offset = 0, mdx = false): RawHit[] {
  const tree = parseTree(body, mdx);
  const hits: RawHit[] = [];
  const excluded: CharRange[] = [];

  const push = (
    node: MdNode,
    span: CharRange,
    dest: CharRange | undefined,
    kind: RawHit["kind"],
    linkText: string,
    parsedUrl: string = node.url ?? "",
  ): void => {
    const url = parsedUrl;
    const where = dest && dest.end > dest.start ? dest : literalFallback(body, url, span);
    if (!where || url === "") return;
    hits.push({
      rawUrl: body.slice(where.start, where.end),
      url,
      urlStart: where.start,
      urlEnd: where.end,
      nodeStart: span.start,
      nodeEnd: span.end,
      kind,
      linkText,
    });
  };

  const visit = (node: MdNode): void => {
    const span = spanOf(node);
    if (span && EXCLUDED_TYPES.has(node.type)) excluded.push(span);

    if (span && node.type === "link") {
      const { dest, kind } = linkDestination(body, node, span);
      if (dest === span) {
        // GFM autolink literal: like a bare URL, it ends before `][` (R2.11).
        const raw = body.slice(span.start, span.end);
        const cut = raw.includes("][") ? trimBareUrl(cutAtReferenceBracket(raw)) : raw;
        const url = node.url ?? "";
        const dropped = raw.length - cut.length;
        if (dropped > 0 && url.endsWith(raw.slice(cut.length))) {
          const end = span.start + cut.length;
          push(node, span, { start: span.start, end }, kind, cut, url.slice(0, url.length - dropped));
        } else {
          push(node, span, dest, kind, toText(node));
        }
      } else {
        push(node, span, dest, kind, toText(node));
      }
    } else if (span && node.type === "image") {
      const close =
        body.charAt(span.start) === "!" ? findCloseBracket(body, span.start + 1, span.end) : -1;
      const dest =
        close !== -1 && body.charAt(close + 1) === "("
          ? parseDestination(body, close + 2, span.end)
          : undefined;
      push(node, span, dest, "image", node.alt ?? "");
    } else if (span && node.type === "definition") {
      const close = findCloseBracket(body, span.start, span.end);
      const dest =
        close !== -1 && body.charAt(close + 1) === ":"
          ? parseDestination(body, close + 2, span.end)
          : undefined;
      push(node, span, dest, "inline-link", node.label ?? node.identifier ?? "");
    } else if (span && node.type === "html" && typeof node.value === "string") {
      const htmlHits = extractHtml(body.slice(span.start, span.end), span.start, true);
      for (const h of htmlHits) excluded.push({ start: h.urlStart, end: h.urlEnd });
      hits.push(...htmlHits);
    } else if (span && node.type === "code" && typeof node.value === "string") {
      hits.push(...codeBlockHits(body, span, node.value, node.lang));
    } else if (span && node.type === "inlineCode") {
      hits.push(...inlineCodeHits(body, span));
    }

    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);

  hits.push(...extractBareUrls(body, excluded));
  hits.sort((a, b) => a.urlStart - b.urlStart);

  return hits.map((h) => ({
    ...h,
    urlStart: h.urlStart + offset,
    urlEnd: h.urlEnd + offset,
    nodeStart: h.nodeStart + offset,
    nodeEnd: h.nodeEnd + offset,
    openTagEnd: h.openTagEnd === undefined ? undefined : h.openTagEnd + offset,
  }));
}
