/**
 * Service origins (core-engine R5.25). A bare origin such as
 * `https://token.actions.githubusercontent.com/` written in code or
 * configuration names a server that a program talks to, not a page a reader
 * opens; many such servers answer 404 at `/`. Its 404 is therefore not
 * judged when no occurrence comes from a document. Browser-safe.
 */

import type { Occurrence } from "../types.js";

/** Extensions of documents: Markdown, MDX, reStructuredText, plain text. */
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".markdown", ".mdx", ".rst", ".txt", ".text"]);

/** Plain-text documents usually written without an extension, lower case. */
const DOCUMENT_NAMES: ReadonlySet<string> = new Set([
  "authors",
  "changelog",
  "changes",
  "contributing",
  "contributors",
  "copying",
  "history",
  "licence",
  "license",
  "news",
  "notice",
  "readme",
]);

function isDocumentFile(file: string): boolean {
  const base = (file.split("/").pop() ?? "").toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return DOCUMENT_NAMES.has(base);
  return DOCUMENT_EXTENSIONS.has(base.slice(dot));
}

/**
 * True when the occurrence is a link in a document: a Markdown link, image or
 * autolink, an HTML `<a>` element (the only kind with `openTagEnd`), or a
 * bare URL in a document file. Code commands, `<link>`, `<script>`, `<img>`,
 * package.json fields and workflow `uses:` are code or configuration.
 */
export function isDocumentOccurrence(o: Occurrence): boolean {
  switch (o.kind) {
    case "inline-link":
    case "image":
    case "autolink":
      return true;
    case "html-href":
      return o.openTagEnd !== undefined;
    case "bare-url":
      return isDocumentFile(o.file);
    case "html-src":
    case "pkg-field":
    case "code-command":
    case "workflow-uses":
      return false;
  }
}

/**
 * True when `canonicalUrl` is a bare origin (path `/`, no query) and every
 * one of at least one occurrence comes from code or configuration. Without
 * occurrences (`checkUrl`) the kind of file is unknown and this is false.
 */
export function isServiceOrigin(canonicalUrl: string, occurrences: readonly Occurrence[]): boolean {
  if (occurrences.length === 0) return false;
  let url: URL;
  try {
    url = new URL(canonicalUrl);
  } catch {
    return false;
  }
  if (url.pathname !== "/" || url.search !== "") return false;
  return !occurrences.some(isDocumentOccurrence);
}
