/**
 * HTML parsing and main-text extraction using linkedom + @mozilla/readability.
 *
 * Fetched HTML is only ever parsed here and reduced to plain text; it is never
 * returned or rendered as HTML.
 *
 * - `parseDocument` normalizes the markup in one linear pass before handing it
 *   to linkedom (see `normalizeHtml`), so hostile bodies of up to 2 MB parse in
 *   linear time and the resulting tree is at most MAX_NESTING_DEPTH deep.
 * - `extractMainText` returns the article text Readability finds. For pages
 *   Readability does not consider readable (short pages, error pages, link
 *   lists) it falls back to the visible body text. It also falls back for
 *   pages above READABILITY_MAX_ELEMENTS elements or READABILITY_MAX_TEXT_DEPTH
 *   (text length times nesting depth), where Readability takes seconds.
 * - `extractVisibleText` returns all visible body text (navigation and footer
 *   included), skipping script, style, noscript and template contents.
 *
 * Both return whitespace-collapsed plain text suitable for shingling. Block
 * elements are separated by a space so "<h1>A</h1><p>B</p>" yields "A B".
 */

import { parseHTML } from "linkedom";
import { Readability, isProbablyReaderable } from "@mozilla/readability";

/**
 * Deepest element nesting kept by `parseDocument`. Real pages stay far below
 * this (Blink caps its tree at 512). Elements opened deeper become siblings
 * of the deepest element; their text is kept.
 */
export const MAX_NESTING_DEPTH = 256;

/**
 * Elements kept by `parseDocument`. linkedom builds about 100 000 elements a
 * second, so this bounds a parse to well under a second. Markup after the
 * limit is ignored and `parsePage` reports `truncated`.
 */
export const MAX_ELEMENTS = 50_000;

/**
 * Readability's run time grows with the element count and with text length
 * times nesting depth (it re-reads the text of every ancestor). Above either
 * limit, `extractMainText` returns the visible text instead.
 */
export const READABILITY_MAX_ELEMENTS = 4_000;
export const READABILITY_MAX_TEXT_DEPTH = 4_000_000;

/** Elements whose contents are never visible text. */
const HIDDEN_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "IFRAME",
  "OBJECT",
  "SVG",
  "CANVAS",
  "HEAD",
]);

/** Elements that start a new line of text when rendered. */
const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BR", "DD", "DETAILS", "DIALOG",
  "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM",
  "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HGROUP", "HR", "LI", "MAIN",
  "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD",
  "TFOOT", "TH", "THEAD", "TR", "UL", "OPTION", "BUTTON", "LABEL",
]);

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const DOCUMENT_NODE = 9;
const DOCUMENT_FRAGMENT_NODE = 11;

// ── Markup normalization ──────────────────────────────────────────────────────
//
// linkedom parses with htmlparser2, whose open-element stack costs O(depth) per
// tag, so 100 000 nested <div>s take minutes. `normalizeHtml` re-emits the
// markup in a canonical form that htmlparser2 reads unambiguously:
//   - text: `<` written as `&lt;`;
//   - tags: lowercase name, attributes re-quoted as name="value";
//   - comments, doctypes and processing instructions dropped;
//   - raw-text elements (script, style, title, textarea, xmp): content with
//     `<` escaped, followed by an explicit close tag;
//   - implied closes (a <p> closed by a <div>, a <li> by the next <li>, ...)
//     and foreign self-closing tags written as explicit close tags.
// It tracks the same open-element stack htmlparser2 would build (the implied
// close table and void elements below mirror htmlparser2's). At
// MAX_NESTING_DEPTH it closes the deepest element before opening the next one,
// so deeper elements become siblings (browsers do the same at their own
// limit), and it drops close tags that match nothing. Each input character is
// visited a bounded number of times.

const RAW_TEXT_TAGS = new Set(["script", "style", "title", "textarea", "xmp"]);

const VOID_TAGS = new Set([
  "area", "base", "basefont", "br", "col", "command", "embed", "frame", "hr",
  "img", "input", "isindex", "keygen", "link", "meta", "param", "source",
  "track", "wbr",
]);

const FOREIGN_TAGS = new Set(["math", "svg"]);
const HTML_INTEGRATION_TAGS = new Set([
  "mi", "mo", "mn", "ms", "mtext", "annotation-xml", "foreignobject", "desc", "title",
]);

const FORM_TAGS = new Set(["input", "option", "optgroup", "select", "button", "datalist", "textarea"]);
const P_TAG = new Set(["p"]);
const TABLE_SECTION_TAGS = new Set(["thead", "tbody"]);
const DD_DT_TAGS = new Set(["dd", "dt"]);
const RT_RP_TAGS = new Set(["rt", "rp"]);

/** Opening the key element closes an open element named in the value set. */
const OPEN_IMPLIES_CLOSE = new Map<string, Set<string>>([
  ["tr", new Set(["tr", "th", "td"])],
  ["th", new Set(["th"])],
  ["td", new Set(["thead", "th", "td"])],
  ["body", new Set(["head", "link", "script"])],
  ["li", new Set(["li"])],
  ["select", FORM_TAGS],
  ["input", FORM_TAGS],
  ["output", FORM_TAGS],
  ["button", FORM_TAGS],
  ["datalist", FORM_TAGS],
  ["textarea", FORM_TAGS],
  ["option", new Set(["option"])],
  ["optgroup", new Set(["optgroup", "option"])],
  ["dd", DD_DT_TAGS],
  ["dt", DD_DT_TAGS],
  ["rt", RT_RP_TAGS],
  ["rp", RT_RP_TAGS],
  ["tbody", TABLE_SECTION_TAGS],
  ["tfoot", TABLE_SECTION_TAGS],
  ...[
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "address", "article", "aside",
    "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure",
    "footer", "form", "header", "hr", "main", "nav", "ol", "pre", "section",
    "table", "ul",
  ].map((t): [string, Set<string>] => [t, P_TAG]),
]);

const TAG_NAME_RE = /^[a-z][a-z0-9:_.-]*$/;
const ATTR_NAME_RE = /^[^\s"'<>/=]+$/;

function isAsciiAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
}

function escapeText(s: string): string {
  return s.includes("<") ? s.split("<").join("&lt;") : s;
}

/** Result of `normalizeHtml`. */
export interface NormalizedHtml {
  html: string;
  /** An <html> element was emitted. */
  hasHtml: boolean;
  /** A <body> element was emitted. */
  hasBody: boolean;
  /** Number of elements emitted. */
  elementCount: number;
  /** Deepest element nesting emitted. */
  maxDepth: number;
  /** The input was cut at MAX_ELEMENTS; everything after the cut is ignored. */
  truncated: boolean;
}

export interface NormalizeOptions {
  /** Default MAX_NESTING_DEPTH. */
  maxDepth?: number;
  /** Default MAX_ELEMENTS. */
  maxElements?: number;
}

interface ScannedTag {
  name: string;
  attrs: Array<[string, string | undefined]>;
  selfClosing: boolean;
  /** Index just past the closing `>` (or the end of input). */
  end: number;
}

/** Read an opening tag starting at `<` (html[start]); `nameStart` = start + 1. */
function scanOpenTag(html: string, start: number): ScannedTag {
  const n = html.length;
  let i = start + 1;
  while (i < n) {
    const c = html.charCodeAt(i);
    if (isSpace(c) || c === 47 /* / */ || c === 62 /* > */) break;
    i++;
  }
  const name = html.slice(start + 1, i).toLowerCase();
  const attrs: Array<[string, string | undefined]> = [];
  let selfClosing = false;

  while (i < n) {
    let c = html.charCodeAt(i);
    if (c === 62) return { name, attrs, selfClosing, end: i + 1 };
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (c === 47) {
      selfClosing = true;
      i++;
      continue;
    }
    selfClosing = false;
    // Attribute name: up to whitespace, `/`, `>` or `=`.
    const nameStart = i;
    while (i < n) {
      c = html.charCodeAt(i);
      if (isSpace(c) || c === 47 || c === 62 || (c === 61 /* = */ && i > nameStart)) break;
      i++;
    }
    const attrName = html.slice(nameStart, i);
    while (i < n && isSpace(html.charCodeAt(i))) i++;
    if (i >= n || html.charCodeAt(i) !== 61) {
      attrs.push([attrName, undefined]);
      continue;
    }
    i++; // `=`
    while (i < n && isSpace(html.charCodeAt(i))) i++;
    if (i >= n) {
      attrs.push([attrName, ""]);
      break;
    }
    const q = html.charCodeAt(i);
    if (q === 34 || q === 39) {
      const close = html.indexOf(q === 34 ? '"' : "'", i + 1);
      const valueEnd = close < 0 ? n : close;
      attrs.push([attrName, html.slice(i + 1, valueEnd)]);
      i = close < 0 ? n : close + 1;
    } else {
      const valueStart = i;
      while (i < n) {
        c = html.charCodeAt(i);
        if (isSpace(c) || c === 62) break;
        i++;
      }
      attrs.push([attrName, html.slice(valueStart, i)]);
    }
  }
  return { name, attrs, selfClosing, end: n };
}

function serializeOpenTag(tag: ScannedTag): string {
  let out = `<${tag.name}`;
  for (const [name, value] of tag.attrs) {
    if (!ATTR_NAME_RE.test(name)) continue;
    out += value === undefined ? ` ${name}` : ` ${name}="${value.split('"').join("&quot;")}"`;
  }
  return `${out}>`;
}

/**
 * Re-emit HTML in a canonical, depth- and size-capped form (see the section
 * comment). Linear in the input length.
 */
export function normalizeHtml(html: string, options: NormalizeOptions = {}): NormalizedHtml {
  const maxDepth = options.maxDepth ?? MAX_NESTING_DEPTH;
  const maxElements = options.maxElements ?? MAX_ELEMENTS;
  const out: string[] = [];
  const n = html.length;
  let lower: string | undefined; // lowercased copy, built on first raw-text element

  const stack: string[] = [];
  const foreign: boolean[] = []; // foreign (SVG/MathML) context per stack level
  const openCount = new Map<string, number>();
  /** Close tags still to be ignored for elements closed early at the depth cap. */
  const swallow = new Map<string, number>();
  let hasHtml = false;
  let hasBody = false;
  let elementCount = 0;
  let deepest = 0;
  let truncated = false;

  const push = (name: string): void => {
    const parentForeign = foreign.length > 0 && foreign[foreign.length - 1] === true;
    stack.push(name);
    foreign.push(FOREIGN_TAGS.has(name) ? true : HTML_INTEGRATION_TAGS.has(name) ? false : parentForeign);
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
    if (stack.length > deepest) deepest = stack.length;
  };
  const pop = (): void => {
    const name = stack.pop();
    foreign.pop();
    if (name !== undefined) {
      openCount.set(name, (openCount.get(name) ?? 1) - 1);
      out.push(`</${name}>`);
    }
  };

  let textStart = 0;
  let i = 0;
  const flushText = (end: number): void => {
    if (end > textStart) out.push(escapeText(html.slice(textStart, end)));
  };

  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0 || lt + 1 >= n) break;
    const c = html.charCodeAt(lt + 1);

    if (c === 33 /* ! */ || c === 63 /* ? */) {
      // Comment, doctype, CDATA or processing instruction: dropped.
      flushText(lt);
      let end: number;
      if (html.startsWith("<!--", lt)) {
        const close = html.indexOf("-->", lt + 4);
        end = close < 0 ? n : close + 3;
      } else {
        const close = html.indexOf(">", lt + 2);
        end = close < 0 ? n : close + 1;
      }
      i = textStart = end;
      continue;
    }

    if (c === 47 /* / */) {
      flushText(lt);
      const close = html.indexOf(">", lt + 2);
      const end = close < 0 ? n : close + 1;
      let nameEnd = lt + 2;
      while (nameEnd < n) {
        const ch = html.charCodeAt(nameEnd);
        if (isSpace(ch) || ch === 62 || ch === 47) break;
        nameEnd++;
      }
      const name = isAsciiAlpha(html.charCodeAt(lt + 2)) ? html.slice(lt + 2, nameEnd).toLowerCase() : "";
      i = textStart = end;
      if (name === "") continue;

      if ((openCount.get(name) ?? 0) > 0) {
        while (stack.length > 0 && stack[stack.length - 1] !== name) pop();
        pop();
      } else if ((swallow.get(name) ?? 0) > 0) {
        swallow.set(name, swallow.get(name)! - 1);
      } else if (name === "br") {
        out.push("<br>");
      }
      continue;
    }

    if (!isAsciiAlpha(c)) {
      // A lone `<` is text; it is escaped when the text is flushed.
      i = lt + 1;
      continue;
    }

    flushText(lt);
    if (elementCount >= maxElements) {
      truncated = true;
      break;
    }
    const tag = scanOpenTag(html, lt);
    i = textStart = tag.end;
    if (!TAG_NAME_RE.test(tag.name)) continue;
    elementCount++;

    const implied = OPEN_IMPLIES_CLOSE.get(tag.name);
    if (implied) {
      while (stack.length > 0 && implied.has(stack[stack.length - 1]!)) pop();
    }

    const isVoid = VOID_TAGS.has(tag.name);
    const inForeign = foreign.length > 0 && foreign[foreign.length - 1] === true;
    const selfClosed = tag.selfClosing && inForeign;

    if (!isVoid && !selfClosed && !RAW_TEXT_TAGS.has(tag.name) && stack.length >= maxDepth) {
      // Depth cap: close the deepest element and open the new one as its
      // sibling. The close tag the source later writes for the closed
      // element is swallowed.
      const top = stack[stack.length - 1]!;
      pop();
      swallow.set(top, (swallow.get(top) ?? 0) + 1);
    }

    if (tag.name === "html") hasHtml = true;
    if (tag.name === "body") hasBody = true;
    out.push(serializeOpenTag(tag));

    if (RAW_TEXT_TAGS.has(tag.name) && !selfClosed) {
      // The content runs to the first `</name`, so it cannot end the element
      // early; written verbatim, it reads the same as in the source.
      lower ??= html.toLowerCase();
      const closeAt = lower.indexOf(`</${tag.name}`, tag.end);
      const contentEnd = closeAt < 0 ? n : closeAt;
      out.push(html.slice(tag.end, contentEnd), `</${tag.name}>`);
      let end = n;
      if (closeAt >= 0) {
        const gt = html.indexOf(">", closeAt);
        end = gt < 0 ? n : gt + 1;
      }
      i = textStart = end;
      continue;
    }

    if (isVoid) continue;
    if (selfClosed) {
      out.push(`</${tag.name}>`);
      continue;
    }
    push(tag.name);
  }
  if (!truncated) flushText(n);
  return { html: out.join(""), hasHtml, hasBody, elementCount, maxDepth: deepest, truncated };
}

// ── Parsing and text ──────────────────────────────────────────────────────────

/** A parsed page plus what normalization did to it. */
export interface ParsedPage {
  doc: Document;
  /** Elements in the parsed markup (before the html/head/body wrapper). */
  elementCount: number;
  /** Deepest element nesting in the parsed markup. */
  maxDepth: number;
  /** Markup after MAX_ELEMENTS elements was ignored. */
  truncated: boolean;
}

/** Parse HTML (or a fragment, or plain text) and report size information. */
export function parsePage(html: string): ParsedPage {
  const normalized = normalizeHtml(html);
  let source = normalized.html;
  if (!normalized.hasBody) {
    source = `<!doctype html><html><head></head><body>${source}</body></html>`;
  } else if (!normalized.hasHtml) {
    source = `<!doctype html><html>${source}</html>`;
  } else {
    source = `<!doctype html>${source}`;
  }
  return {
    doc: parseHTML(source).document,
    elementCount: normalized.elementCount,
    maxDepth: normalized.maxDepth,
    truncated: normalized.truncated,
  };
}

/** Parse HTML (or a fragment, or plain text) into a full linkedom document. */
export function parseDocument(html: string): Document {
  return parsePage(html).doc;
}

/** Collapse runs of whitespace to one space and trim. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Visible text of a DOM subtree, with block boundaries turned into spaces. */
export function nodeText(root: Node): string {
  const parts: string[] = [];
  // Iterative walk: no recursion, so tree depth cannot overflow the stack.
  // A `null` entry marks the end of a block element.
  const work: Array<Node | null> = [root];
  while (work.length > 0) {
    const node = work.pop();
    if (node === null) {
      parts.push(" ");
      continue;
    }
    if (node === undefined) break;
    if (node.nodeType === TEXT_NODE) {
      parts.push(node.nodeValue ?? "");
      continue;
    }
    if (
      node.nodeType !== ELEMENT_NODE &&
      node.nodeType !== DOCUMENT_NODE &&
      node.nodeType !== DOCUMENT_FRAGMENT_NODE
    ) {
      continue; // comments and other node kinds
    }
    const tag = node.nodeType === ELEMENT_NODE ? (node as Element).tagName.toUpperCase() : "";
    if (HIDDEN_TAGS.has(tag)) continue;
    const block = BLOCK_TAGS.has(tag);
    if (block) {
      parts.push(" ");
      work.push(null);
    }
    const children: Node[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
    for (let k = children.length - 1; k >= 0; k--) work.push(children[k]!);
  }
  return collapseWhitespace(parts.join(""));
}

/** Number of space-separated words in collapsed text. */
export function countWords(collapsed: string): number {
  if (collapsed === "") return 0;
  let words = 1;
  for (let i = collapsed.indexOf(" "); i >= 0; i = collapsed.indexOf(" ", i + 1)) words++;
  return words;
}

/** All visible body text of a parsed document. */
export function documentText(doc: Document): string {
  return doc.body ? nodeText(doc.body) : "";
}

/** Text of the first <title> element, whitespace-collapsed (as `document.title`). */
export function documentTitle(doc: Document): string {
  return collapseWhitespace(doc.querySelector("title")?.textContent ?? "");
}

/** All visible body text of an HTML page. */
export function extractVisibleText(html: string): string {
  if (html.trim() === "") return "";
  try {
    return documentText(parseDocument(html));
  } catch {
    return "";
  }
}

/**
 * Main (article) text of an HTML page, for shingling and séance diffs.
 * Never throws; returns "" when nothing readable is found.
 */
export function extractMainText(html: string): string {
  if (html.trim() === "") return "";
  let page: ParsedPage;
  try {
    page = parsePage(html);
  } catch {
    return "";
  }
  return pageMainText(page);
}

/**
 * Main text of an already parsed page. Readability mutates the document, so
 * read anything else from `page.doc` first. Never throws.
 */
export function pageMainText(page: ParsedPage): string {
  let visible: string;
  try {
    visible = documentText(page.doc);
  } catch {
    return "";
  }
  if (visible === "") return "";
  if (
    page.elementCount > READABILITY_MAX_ELEMENTS ||
    visible.length * Math.max(1, page.maxDepth) > READABILITY_MAX_TEXT_DEPTH
  ) {
    return visible;
  }

  const doc = page.doc;
  try {
    for (const tag of ["script", "style", "noscript", "template"]) {
      for (const el of Array.from(doc.querySelectorAll(tag))) el.remove();
    }
    if (!isProbablyReaderable(doc)) return visible;

    const article = new Readability(doc).parse();
    const content = article?.content;
    if (typeof content !== "string" || content.trim() === "") return visible;

    const text = nodeText(parseDocument(content).body);
    return text === "" ? visible : text;
  } catch {
    return visible;
  }
}
