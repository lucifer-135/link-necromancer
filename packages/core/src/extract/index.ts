/**
 * URL extraction entry point.
 *
 * `extractUrls` dispatches on the file name to the Markdown/MDX, HTML,
 * package.json, workflow (`uses:` lines plus bare URLs) or bare-URL handler
 * and returns the occurrences that need a
 * network check. URLs with a non-http(s) scheme, URLs that do not parse, and
 * URLs matching `ignoreUrls` are left out of that list; use
 * `extractUrlsWithSkipped` to also get them as `unknown/skipped` findings
 * (R2.7, R2.8), built without any network access. URLs with template text
 * (`$NAME`, `${...}`, `{{...}}`, ...; see template.ts) are dropped from both
 * lists (R2.10).
 */

import path from "node:path";
import type { BlameProvider } from "../ports/blame.js";
import type { NecroConfig } from "../config.js";
import { ignoreMatcher } from "../config.js";
import type { Finding, Occurrence } from "../types.js";
import { extractFragment, normalizeUrl } from "../normalize/index.js";
import { extractBareUrls } from "./bare-url.js";
import { extractHtml } from "./html.js";
import { extractMarkdown } from "./markdown.js";
import { extractPackageJson } from "./package-json.js";
import { findWorkflowUses } from "../exec/workflow.js";
import { followedByPlaceholder, hasTemplateText } from "./template.js";
import type { RawHit } from "./source.js";
import { SourceText } from "./source.js";

export { SourceText } from "./source.js";
export type { RawHit } from "./source.js";

export interface ExtractionResult {
  /** http(s) occurrences that go on to classification. */
  occurrences: Occurrence[];
  /** One `unknown/skipped` finding per skipped URL key, in file order. */
  skipped: Finding[];
}

type FileType = "markdown" | "mdx" | "html" | "package-json" | "workflow" | "text";

/** GitHub Actions workflow files: `.github/workflows/*.yml` or `*.yaml`. */
const WORKFLOW_RE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;

/** POSIX path with forward slashes and no leading `./`. */
export function toPosixPath(filePath: string): string {
  const posix = path.posix.normalize(filePath.replace(/\\/g, "/"));
  return posix.replace(/^(?:\.\/)+/, "");
}

function fileTypeOf(file: string): FileType {
  if (WORKFLOW_RE.test(file)) return "workflow";
  const base = path.posix.basename(file).toLowerCase();
  if (base === "package.json") return "package-json";
  const ext = path.posix.extname(base);
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === ".mdx") return "mdx";
  if (ext === ".html" || ext === ".htm") return "html";
  return "text";
}

function looksBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}

function runHandler(type: FileType, src: SourceText): RawHit[] {
  const body = src.body;
  const off = src.bomLength;
  switch (type) {
    case "markdown":
      return extractMarkdown(body, off, false);
    case "mdx":
      return extractMarkdown(body, off, true);
    case "html":
      return extractHtml(body, off, false);
    case "package-json":
      try {
        return extractPackageJson(body, off);
      } catch {
        return extractBareUrls(src.text);
      }
    case "workflow":
      return [...extractBareUrls(src.text), ...workflowHits(src.text)].sort((a, b) => a.urlStart - b.urlStart);
    case "text":
      return extractBareUrls(src.text);
  }
}


/** `uses: owner/repo@ref` lines, recorded as `https://github.com/<owner>/<repo>`. */
function workflowHits(text: string): RawHit[] {
  return findWorkflowUses(text).map((m) => ({
    rawUrl: m.rawUrl,
    url: m.url,
    urlStart: m.start,
    urlEnd: m.end,
    nodeStart: m.start,
    nodeEnd: m.end,
    kind: "workflow-uses",
    linkText: "",
    execution: m.execution,
  }));
}

/**
 * True when a hit is an address built from template text (R2.10): the URL
 * itself has a template form, or the bare URL stops right before a
 * `<name>` placeholder.
 */
function isTemplateHit(h: RawHit, text: string): boolean {
  return (
    hasTemplateText(h.url) ||
    hasTemplateText(h.rawUrl) ||
    followedByPlaceholder(text.slice(h.urlEnd, h.urlEnd + 64))
  );
}

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;

function skippedFinding(
  key: string,
  fragment: string | undefined,
  occurrences: Occurrence[],
): Finding {
  return {
    canonicalUrl: key,
    fragment,
    occurrences,
    verdict: "unknown",
    reasonCode: "skipped",
    confidence: 0,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }],
    reRegistrationSignal: false,
  };
}

/**
 * Extract every URL occurrence from one file, separating the ones that need a
 * network check from the ones recorded as `unknown/skipped`.
 */
export async function extractUrlsWithSkipped(
  content: Buffer,
  filePath: string,
  blame: BlameProvider,
  config: NecroConfig,
): Promise<ExtractionResult> {
  const isIgnored = ignoreMatcher(config.ignoreUrls);
  const file = toPosixPath(filePath);
  if (looksBinary(content)) return { occurrences: [], skipped: [] };

  const src = new SourceText(content);
  // Template addresses are dropped here; every other hit keeps its own
  // offsets, which are computed from the source below, not from neighbours.
  const hits = runHandler(fileTypeOf(file), src).filter((h) => !isTemplateHit(h, src.text));

  // Blame once per line; several links often share a line.
  const blameByLine = new Map<number, Promise<Date | null>>();
  const linkedAtFor = (line: number): Promise<Date | null> => {
    let p = blameByLine.get(line);
    if (!p) {
      p = blame.getLinkedAt(file, line);
      blameByLine.set(line, p);
    }
    return p;
  };

  const built = await Promise.all(
    hits.map(async (h) => {
      const scheme = SCHEME_RE.exec(h.url)?.[1]?.toLowerCase();
      if (scheme === undefined) return undefined; // relative link, not a URL
      // Never percent-decode: `url` is what gets normalized and fetched.
      const url = h.url;
      const { line, col } = src.lineCol(h.urlStart);
      // Byte offsets are computed before any await so they run in file order.
      const byteRange = { start: src.byteOffset(h.urlStart), end: src.byteOffset(h.urlEnd) };
      const nodeRange = { start: src.byteOffset(h.nodeStart), end: src.byteOffset(h.nodeEnd) };
      const openTagEnd = h.openTagEnd === undefined ? undefined : src.byteOffset(h.openTagEnd);
      const linkedAt = (await linkedAtFor(line)) ?? undefined;
      let canonicalUrl: string | undefined;
      if (scheme === "http" || scheme === "https") {
        try {
          canonicalUrl = normalizeUrl(url);
        } catch {
          canonicalUrl = undefined;
        }
      }
      const occurrence: Occurrence = {
        url,
        rawUrl: h.rawUrl,
        canonicalUrl: canonicalUrl ?? url,
        fragment: extractFragment(url),
        file,
        line,
        col,
        byteRange,
        nodeRange,
        kind: h.kind,
        linkText: h.linkText,
        linkedAt,
      };
      if (openTagEnd !== undefined) occurrence.openTagEnd = openTagEnd;
      if (h.execution !== undefined) occurrence.execution = h.execution;
      const skip =
        canonicalUrl === undefined || isIgnored(canonicalUrl);
      return { occurrence, skip };
    }),
  );

  const occurrences: Occurrence[] = [];
  const skippedByKey = new Map<string, Finding>();
  for (const b of built) {
    if (!b) continue;
    if (!b.skip) {
      occurrences.push(b.occurrence);
      continue;
    }
    const o = b.occurrence;
    const key = `${o.canonicalUrl}#${o.fragment ?? ""}`;
    const existing = skippedByKey.get(key);
    if (existing) existing.occurrences.push(o);
    else skippedByKey.set(key, skippedFinding(o.canonicalUrl, o.fragment, [o]));
  }
  return { occurrences, skipped: [...skippedByKey.values()] };
}

/**
 * Extract all http(s) URL occurrences that need a network check from a single
 * file buffer. Takes a Buffer so byte offsets are exact regardless of encoding.
 */
export async function extractUrls(
  content: Buffer,
  filePath: string,
  blame: BlameProvider,
  config: NecroConfig,
): Promise<Occurrence[]> {
  return (await extractUrlsWithSkipped(content, filePath, blame, config)).occurrences;
}
