/**
 * HTML extractor: `href`/`src` on <a>, <img>, <link>, <script>, <source>.
 * A `<script src>` is marked `execution: 'script-src'`: the page runs it.
 * A `<link rel="preconnect">` or `rel="dns-prefetch"` names a server, not a
 * page, and is not extracted (R2.12).
 *
 * Positions come from parse5's `sourceCodeLocationInfo`, which reports the
 * span of each whole attribute (`href="..."`); the value span inside the
 * quotes is derived from that slice of the source text.
 */

import { parse, parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import type { OccurrenceKind } from "../types.js";
import type { RawHit } from "./source.js";
import { collapseWhitespace } from "./source.js";
import { isConnectionHintRel } from "./bare-url.js";

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

const URL_ATTRS: Record<string, { attr: string; kind: OccurrenceKind }> = {
  a: { attr: "href", kind: "html-href" },
  link: { attr: "href", kind: "html-href" },
  img: { attr: "src", kind: "html-src" },
  script: { attr: "src", kind: "html-src" },
  source: { attr: "src", kind: "html-src" },
};

function isElement(node: Node): node is Element {
  return "tagName" in node;
}

function childrenOf(node: Node): Node[] {
  const kids: Node[] = "childNodes" in node ? [...node.childNodes] : [];
  if ("content" in node && node.content && "childNodes" in node.content) {
    kids.push(...node.content.childNodes);
  }
  return kids;
}

function textContent(node: Node): string {
  if (node.nodeName === "#text" && "value" in node) return node.value;
  return childrenOf(node).map(textContent).join("");
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

/** Locate the value inside an attribute slice like `href = "value"`. */
function valueSpan(attrSrc: string): { start: number; end: number } | undefined {
  const eq = attrSrc.indexOf("=");
  if (eq === -1) return undefined;
  let start = eq + 1;
  while (start < attrSrc.length && isSpace(attrSrc.charAt(start))) start++;
  let end = attrSrc.length;
  const q = attrSrc.charAt(start);
  if (q === '"' || q === "'") {
    start += 1;
    if (attrSrc.charAt(end - 1) === q) end -= 1;
  }
  // Browsers strip surrounding whitespace from URL attributes.
  while (start < end && isSpace(attrSrc.charAt(start))) start++;
  while (end > start && isSpace(attrSrc.charAt(end - 1))) end--;
  return { start, end };
}

/**
 * Extract URL attributes from `html`. Returned indices are `offset + local`,
 * so callers can pass a substring of a larger document.
 */
export function extractHtml(html: string, offset = 0, asFragment = false): RawHit[] {
  const root: Node = asFragment
    ? parseFragment(html, { sourceCodeLocationInfo: true })
    : parse(html, { sourceCodeLocationInfo: true });
  const hits: RawHit[] = [];

  const visit = (node: Node): void => {
    if (isElement(node)) {
      const spec = URL_ATTRS[node.tagName];
      const loc = node.sourceCodeLocation;
      const attr = spec && node.attrs.find((a) => a.name === spec.attr);
      const attrLoc = spec && loc?.attrs?.[spec.attr];
      // <link rel="preconnect"> and rel="dns-prefetch" name a server, not a page (R2.12).
      const rel = node.tagName === "link" ? node.attrs.find((a) => a.name === "rel") : undefined;
      const hint = rel !== undefined && isConnectionHintRel(rel.value);
      if (spec && attr && loc && attrLoc && !hint) {
        const attrSrc = html.slice(attrLoc.startOffset, attrLoc.endOffset);
        const span = valueSpan(attrSrc);
        if (span && span.end > span.start) {
          const urlStart = attrLoc.startOffset + span.start;
          const urlEnd = attrLoc.startOffset + span.end;
          const isAnchor = node.tagName === "a";
          const startTag = loc.startTag ?? loc;
          const nodeEnd = isAnchor ? (loc.endTag?.endOffset ?? loc.endOffset) : loc.endOffset;
          const altAttr = node.attrs.find((a) => a.name === "alt");
          const linkText = isAnchor
            ? collapseWhitespace(textContent(node))
            : node.tagName === "img"
              ? (altAttr?.value ?? "")
              : "";
          hits.push({
            rawUrl: html.slice(urlStart, urlEnd),
            url: attr.value.trim(),
            urlStart: offset + urlStart,
            urlEnd: offset + urlEnd,
            nodeStart: offset + loc.startOffset,
            nodeEnd: offset + nodeEnd,
            openTagEnd: isAnchor ? offset + startTag.endOffset - 1 : undefined,
            kind: spec.kind,
            linkText,
            ...(node.tagName === "script" ? { execution: "script-src" as const } : {}),
          });
        }
      }
    }
    for (const child of childrenOf(node)) visit(child);
  };

  visit(root);
  return hits;
}
