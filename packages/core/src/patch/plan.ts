/**
 * Patch planner: the byte edits for each occurrence's fix, on plain
 * Uint8Array so it also runs in a browser (the patch report uses it there).
 * `src/patch/index.ts` wraps it with Buffer types and file access.
 *
 * Every fix for an occurrence becomes a "plan" positioned in the coordinates
 * the Extractor recorded. Plans are first evaluated from the start of the
 * file to the end, so each one knows how far earlier, already-applied plans
 * have moved it; then their edits are applied from the end of the file to the
 * start, so applying an edit never moves a position that is still to be used.
 *
 * Guards (R11.3–R11.6): only `autoApply` candidates at or above
 * `fix.minConfidence` (default 0.9) are used, a candidate on the registrable
 * domain of any `vampire` finding is never written, and `bare-url`
 * occurrences are never touched. Neither is any occurrence whose link runs
 * code (`execution` set), nor any finding with such an occurrence or with
 * the unverified `namespace-available` reason.
 *
 * Browser-safe: no Node built-ins, no Buffer.
 */

import type { FixConfig } from "../config.js";
import { NecroError } from "../config.js";
import { registrableDomain } from "../domain.js";
import { runsCode } from "../report/order.js";
import type { Finding, FixCandidate, Occurrence, PatchRange } from "../types.js";
import { bytesAt, bytesEqual, concatBytes, decodeLatin1, decodeUtf8, encodeUtf8, lastIndexOfPair } from "./bytes.js";
import { hasRobustLinks, insertionPoint, robustLinksAttributes } from "./robust-links.js";

const DEFAULT_MIN_CONFIDENCE = 0.9;

/** Occurrences the patcher may touch: not bare URLs, and not links that run code. */
export function patchable(o: Occurrence): boolean {
  return o.kind !== "bare-url" && o.execution === undefined;
}

type ReplaceState = "apply" | "done" | "conflict";

/**
 * Decide what a URL replacement at `range` should do on `buf`:
 * replace the raw URL, do nothing because the new URL is already there, or
 * report that the bytes match neither.
 *
 * When both match (one URL is a prefix of the other), the longer match wins,
 * so re-applying a fix whose new URL extends the raw URL stays a no-op.
 */
function replaceState(buf: Uint8Array, range: PatchRange, raw: Uint8Array, next: Uint8Array): ReplaceState {
  const rawMatch = range.end - range.start === raw.length && bytesAt(buf, range.start, raw);
  const newMatch = bytesAt(buf, range.start, next);
  if (rawMatch && newMatch) return next.length > raw.length || bytesEqual(raw, next) ? "done" : "apply";
  if (rawMatch) return "apply";
  if (newMatch) return "done";
  return "conflict";
}

function conflict(what: string, at: number): NecroError {
  return new NecroError(`${what} at byte ${at} no longer matches the scanned file`, "PATCH_CONFLICT");
}

/**
 * Replace the bytes at `range` with `newUrl`; `fileBytes` itself when the new
 * URL is already there. Throws `NecroError('PATCH_CONFLICT')` when the bytes
 * match neither URL.
 */
export function replaceUrlBytes(fileBytes: Uint8Array, range: PatchRange, rawUrl: string, newUrl: string): Uint8Array {
  const raw = encodeUtf8(rawUrl);
  const next = encodeUtf8(newUrl);
  const state = replaceState(fileBytes, range, raw, next);
  if (state === "conflict") throw conflict("URL", range.start);
  if (state === "done") return fileBytes;
  return concatBytes([fileBytes.subarray(0, range.start), next, fileBytes.subarray(range.end)]);
}

// Private suffixes (github.io, ...) count, so one vampire site does not block its neighbours.

function hostOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** Registrable domains of every finding whose verdict is `vampire`. */
function vampireDomains(findings: Finding[]): Set<string> {
  const out = new Set<string>();
  for (const f of findings) {
    if (f.verdict !== "vampire") continue;
    const host = hostOf(f.canonicalUrl);
    if (host) out.add(registrableDomain(host));
  }
  return out;
}

/**
 * A replacement URL must be http(s) and must not contain characters that
 * would change the meaning of the surrounding Markdown, HTML or JSON.
 */
function isWritableUrl(url: string): boolean {
  if (hostOf(url) === undefined) return false;
  if (/[\s"'<>`\\\u0000-\u001f\u007f]/.test(url)) return false;
  // An entity reference would be decoded by Markdown and HTML parsers.
  return !/&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/.test(url);
}

function onVampireDomain(url: string, vampires: Set<string>): boolean {
  const host = hostOf(url);
  return host === undefined || vampires.has(registrableDomain(host));
}

/** The highest-confidence candidate that passes every guard. */
function selectFix(finding: Finding, minConfidence: number, vampires: Set<string>): FixCandidate | undefined {
  // A link that people run is never rewritten automatically (R9.3), and an
  // unverified owner warning is never acted on alone.
  if (runsCode(finding) || finding.reasonCode === "namespace-available") return undefined;
  let best: FixCandidate | undefined;
  for (const c of finding.fixes) {
    if (!c.autoApply || !(c.confidence >= minConfidence)) continue;
    if (c.source !== "unlink" && onVampireDomain(c.url, vampires)) continue;
    if (!best || c.confidence > best.confidence) best = c;
  }
  return best;
}

interface Edit {
  start: number;
  end: number;
  bytes: Uint8Array;
}

type Outcome =
  | { state: "apply"; edits: Edit[]; delta: number }
  | { state: "done"; delta: number | undefined }
  | { state: "skip" }
  | { state: "conflict"; error: NecroError };

interface Plan {
  /** Bytes this plan may touch, in scanned-file coordinates. */
  span: PatchRange;
  /** Evaluate on the current buffer, where this plan has moved by `shift`. */
  evaluate(buf: Uint8Array, shift: number): Outcome;
}

const LT = 0x3c;
const GT = 0x3e;
const SLASH = 0x2f;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;
const BANG = 0x21;
const BACKSLASH = 0x5c;
const COLON = 0x3a;

function shifted(r: PatchRange, shift: number): PatchRange {
  return { start: r.start + shift, end: r.end + shift };
}

/** Index of the `]` matching the `[` at `open`, honouring backslash escapes. */
function closeBracket(buf: Uint8Array, open: number, limit: number): number {
  let depth = 0;
  for (let i = open; i < limit; i++) {
    const b = buf[i];
    if (b === BACKSLASH) i++;
    else if (b === OPEN_BRACKET) depth++;
    else if (b === CLOSE_BRACKET && --depth === 0) return i;
  }
  return -1;
}

type MdShape = "inline" | "image" | "definition" | "autolink" | "literal";

function markdownShape(buf: Uint8Array, node: PatchRange): MdShape {
  const first = buf[node.start];
  if (first === BANG) return "image";
  if (first === LT) return "autolink";
  if (first !== OPEN_BRACKET) return "literal";
  const close = closeBracket(buf, node.start, node.end);
  return close !== -1 && buf[close + 1] === COLON ? "definition" : "inline";
}

function parensBalanced(url: string): boolean {
  let depth = 0;
  for (const ch of url) {
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

const MARKDOWN_KINDS = new Set(["inline-link", "image", "autolink"]);

/** Context-specific checks on top of `isWritableUrl`. */
function fitsContext(buf: Uint8Array, occ: Occurrence, url: Uint8Array, start: number, node: PatchRange): boolean {
  if (!MARKDOWN_KINDS.has(occ.kind)) return true;
  if (buf[start - 1] === LT) return true; // <angle> destination or autolink
  const s = decodeUtf8(url);
  if (markdownShape(buf, node) === "literal") {
    // GFM would trim trailing punctuation off a literal autolink.
    return !/[.,:;!?*_~)]$/.test(s) && parensBalanced(s);
  }
  return parensBalanced(s);
}

function replacePlan(occ: Occurrence, newUrl: string): Plan {
  const raw = encodeUtf8(occ.rawUrl);
  const next = encodeUtf8(newUrl);
  const delta = next.length - raw.length;
  return {
    span: occ.byteRange,
    evaluate(buf, shift) {
      const r = shifted(occ.byteRange, shift);
      const state = replaceState(buf, r, raw, next);
      if (state === "conflict") return { state, error: conflict(`URL in ${occ.file}`, r.start) };
      if (state === "done") return { state, delta };
      if (!fitsContext(buf, occ, next, r.start, shifted(occ.nodeRange, shift))) return { state: "skip" };
      return { state, edits: [{ start: r.start, end: r.end, bytes: next }], delta };
    },
  };
}

function annotateText(snapshotUrl: string): string {
  return ` ([archived](${snapshotUrl}))`;
}

function annotatePlan(occ: Occurrence, snapshotUrl: string): Plan {
  const raw = encodeUtf8(occ.rawUrl);
  const suffix = encodeUtf8(annotateText(snapshotUrl));
  return {
    span: { start: occ.byteRange.start, end: occ.nodeRange.end },
    evaluate(buf, shift) {
      const r = shifted(occ.byteRange, shift);
      if (!bytesAt(buf, r.start, raw)) return { state: "conflict", error: conflict(`URL in ${occ.file}`, r.start) };
      const at = occ.nodeRange.end + shift;
      if (bytesAt(buf, at, suffix)) return { state: "done", delta: suffix.length };
      if (!parensBalanced(snapshotUrl)) return { state: "skip" };
      return {
        state: "apply",
        edits: [{ start: at, end: at, bytes: suffix }],
        delta: suffix.length,
      };
    },
  };
}

function robustLinksPlan(occ: Occurrence, openTagEnd: number, snapshotUrl: string, attrs: string): Plan {
  const raw = encodeUtf8(occ.rawUrl);
  const next = encodeUtf8(snapshotUrl);
  const attrBytes = encodeUtf8(attrs);
  const hrefDelta = next.length - raw.length;
  return {
    span: { start: occ.byteRange.start, end: openTagEnd + 1 },
    evaluate(buf, shift) {
      const r = shifted(occ.byteRange, shift);
      const state = replaceState(buf, r, raw, next);
      if (state === "conflict") return { state, error: conflict(`URL in ${occ.file}`, r.start) };
      const tagStart = occ.nodeRange.start + shift;
      let tagEnd = openTagEnd + shift + (state === "done" ? hrefDelta : 0);
      // On a re-run the attributes we inserted sit before the tag's `>`.
      const withAttrs = tagEnd + attrBytes.length;
      if (state === "done" && buf[withAttrs] === GT && hasRobustLinks(decodeUtf8(buf.subarray(tagStart, withAttrs)))) {
        tagEnd = withAttrs;
      }
      if (buf[tagEnd] !== GT) return { state: "conflict", error: conflict(`<a> tag in ${occ.file}`, tagEnd) };
      const present = hasRobustLinks(decodeUtf8(buf.subarray(tagStart, tagEnd)));
      const delta = hrefDelta + attrBytes.length;
      if (state === "done" && present) return { state: "done", delta };
      const edits: Edit[] = [];
      if (!present) {
        const at = insertionPoint(buf, tagEnd);
        edits.push({ start: at, end: at, bytes: attrBytes });
      }
      if (state === "apply") edits.push({ start: r.start, end: r.end, bytes: next });
      return { state: "apply", edits, delta: present ? hrefDelta : delta };
    },
  };
}

/** Range of the link text inside a Markdown `[text](url)` or `![alt](url)`. */
function markdownInner(buf: Uint8Array, node: PatchRange, urlStart: number): PatchRange | undefined {
  const shape = markdownShape(buf, node);
  if (shape !== "inline" && shape !== "image") return undefined;
  if (buf[node.end - 1] !== CLOSE_PAREN) return undefined;
  let p = urlStart - 1;
  if (buf[p] === LT) p--;
  while (p > node.start && (buf[p] === 0x20 || buf[p] === 0x09 || buf[p] === 0x0a || buf[p] === 0x0d)) p--;
  if (buf[p] !== OPEN_PAREN || buf[p - 1] !== CLOSE_BRACKET) return undefined;
  return { start: node.start + (shape === "image" ? 2 : 1), end: p - 1 };
}

/** Range of the content of an HTML `<a ...>content</a>` element. */
function htmlInner(buf: Uint8Array, node: PatchRange, openTagEnd: number): PatchRange | undefined {
  const head = decodeLatin1(buf.subarray(node.start, node.start + 3)).toLowerCase();
  if (!/^<a[\s>/]/.test(head)) return undefined;
  const close = lastIndexOfPair(buf, LT, SLASH, node.end - 1);
  if (close <= openTagEnd || close < node.start) return undefined;
  const tail = decodeLatin1(buf.subarray(close, node.end)).toLowerCase();
  if (!/^<\/a\s*>$/.test(tail)) return undefined;
  return { start: openTagEnd + 1, end: close };
}

function unlinkPlan(occ: Occurrence): Plan {
  const raw = encodeUtf8(occ.rawUrl);
  return {
    span: occ.nodeRange,
    evaluate(buf, shift) {
      const node = shifted(occ.nodeRange, shift);
      const url = shifted(occ.byteRange, shift);
      if (!bytesAt(buf, url.start, raw)) {
        // Already unlinked if the link syntax is gone from the node start.
        const gone =
          occ.kind === "html-href"
            ? !/^<a[\s>/]/i.test(decodeLatin1(buf.subarray(node.start, node.start + 3)))
            : buf[node.start] !== OPEN_BRACKET && buf[node.start] !== BANG;
        if (gone) return { state: "done", delta: undefined };
        return { state: "conflict", error: conflict(`link in ${occ.file}`, node.start) };
      }
      const inner =
        occ.kind === "html-href" && occ.openTagEnd !== undefined
          ? htmlInner(buf, node, occ.openTagEnd + shift)
          : markdownInner(buf, node, url.start);
      if (!inner) return { state: "skip" };
      const bytes = buf.slice(inner.start, inner.end);
      return {
        state: "apply",
        edits: [{ start: node.start, end: node.end, bytes }],
        delta: bytes.length - (node.end - node.start),
      };
    },
  };
}

function planFor(occ: Occurrence, fix: FixCandidate, style: "replace" | "annotate", content: Uint8Array): Plan | undefined {
  if (fix.source === "unlink") {
    const ok =
      occ.kind === "inline-link" || occ.kind === "image" || (occ.kind === "html-href" && occ.openTagEnd !== undefined);
    return ok ? unlinkPlan(occ) : undefined;
  }
  if (!isWritableUrl(fix.url)) return undefined;
  if (fix.source === "snapshot-pin") {
    if (occ.kind === "html-href" && occ.openTagEnd !== undefined) {
      const attrs = robustLinksAttributes(occ.rawUrl, fix.url);
      if (attrs) return robustLinksPlan(occ, occ.openTagEnd, fix.url, attrs);
    }
    const annotatable =
      style === "annotate" && MARKDOWN_KINDS.has(occ.kind) && markdownShape(content, occ.nodeRange) !== "definition";
    if (annotatable) return annotatePlan(occ, fix.url);
  }
  return replacePlan(occ, fix.url);
}

/** One byte edit in the coordinates of the scanned file, with the occurrence it fixes. */
export interface PlannedByteEdit {
  start: number;
  end: number;
  bytes: Uint8Array;
  finding: Finding;
  occurrence: Occurrence;
}

/** An occurrence whose fix this file outcome writes. */
export interface AppliedOccurrence {
  finding: Finding;
  occurrence: Occurrence;
  fix: FixCandidate;
}

export interface FileOutcome {
  content: Uint8Array;
  changed: boolean;
  /** Occurrence edits written (or already present) in this file. */
  applied: number;
  /** Findings with no eligible fix plus occurrence edits that could not be made. */
  skipped: number;
  guardSkipped: Set<Finding>;
  occurrenceSkips: number;
  /** The edits applied to the scanned bytes, sorted by start. */
  edits: PlannedByteEdit[];
  /** Occurrences this outcome writes a fix for (not ones already fixed), in file order. */
  written: AppliedOccurrence[];
}

export interface Selection {
  finding: Finding;
  fix: FixCandidate | undefined;
}

export function selectAll(findings: Finding[], config: FixConfig): Selection[] {
  const min = config.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const vampires = vampireDomains(findings);
  return findings
    .filter((f) => f.fixes.length > 0 && f.occurrences.some(patchable))
    .map((finding) => ({ finding, fix: selectFix(finding, min, vampires) }));
}

export function patchWithSelections(
  content: Uint8Array,
  file: string,
  selections: Selection[],
  config: FixConfig,
): FileOutcome {
  const style = config.style ?? "replace";
  const guardSkipped = new Set<Finding>();
  let occurrenceSkips = 0;
  const accepted: Array<Plan & AppliedOccurrence> = [];

  for (const { finding, fix } of selections) {
    const occs = finding.occurrences.filter((o) => o.file === file && patchable(o));
    if (occs.length === 0) continue;
    if (!fix) {
      guardSkipped.add(finding);
      continue;
    }
    for (const occ of occs) {
      const plan = planFor(occ, fix, fix.style ?? style, content);
      const clash = plan && accepted.some((p) => p.span.start < plan.span.end && plan.span.start < p.span.end);
      if (!plan || clash) occurrenceSkips++;
      else accepted.push(Object.assign(plan, { finding, occurrence: occ, fix }));
    }
  }

  // Pass 1, start to end: where is each plan now, and what does it need?
  accepted.sort((a, b) => a.span.start - b.span.start);
  const edits: PlannedByteEdit[] = [];
  const written: AppliedOccurrence[] = [];
  let shift = 0;
  let shiftKnown = true;
  let applied = 0;
  for (const plan of accepted) {
    const outcome = plan.evaluate(content, shift);
    if (outcome.state === "conflict") {
      // After an unlink of unknown size, later positions cannot be trusted.
      throw shiftKnown ? outcome.error : conflict("Position after an earlier unlink", plan.span.start);
    }
    if (outcome.state === "skip") {
      occurrenceSkips++;
      continue;
    }
    if (outcome.state === "apply" && !shiftKnown) {
      throw conflict("Position after an earlier unlink", plan.span.start);
    }
    applied++;
    if (outcome.state === "apply") {
      // Not applied yet, so later positions in `content` have not moved.
      for (const e of outcome.edits) edits.push({ ...e, finding: plan.finding, occurrence: plan.occurrence });
      written.push({ finding: plan.finding, occurrence: plan.occurrence, fix: plan.fix });
    } else if (outcome.delta === undefined) {
      shiftKnown = false;
    } else {
      // Already in the file: everything after it has moved by `delta`.
      shift += outcome.delta;
    }
  }

  // Pass 2, end to start: earlier offsets stay valid while later bytes move.
  const ordered = [...edits].sort((a, b) => b.start - a.start || b.end - b.start - (a.end - a.start));
  let out = content;
  for (const e of ordered) {
    out = concatBytes([out.subarray(0, e.start), e.bytes, out.subarray(e.end)]);
  }
  const changed = !bytesEqual(out, content);
  return {
    content: changed ? out : content,
    changed,
    applied,
    skipped: guardSkipped.size + occurrenceSkips,
    guardSkipped,
    occurrenceSkips,
    edits: [...edits].sort((a, b) => a.start - b.start || a.end - b.end),
    written,
  };
}

/**
 * The edits `applyFixes` would make to one file, in the coordinates of
 * `content` and sorted by start: same selection, same guards, same plans.
 * Throws `NecroError('PATCH_CONFLICT')` when the file no longer matches.
 */
export function planByteEdits(
  content: Uint8Array,
  file: string,
  findings: Finding[],
  config: FixConfig,
): PlannedByteEdit[] {
  return patchWithSelections(content, file, selectAll(findings, config), config).edits;
}
