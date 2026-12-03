/**
 * Patcher: rewrites a file's bytes at the exact URL range of each occurrence.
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
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FixConfig } from "../config.js";
import { NecroError } from "../config.js";
import { registrableDomain } from "../domain.js";
import { runsCode } from "../report/order.js";
import type { Finding, FixCandidate, Occurrence, PatchRange, PatchSummary } from "../types.js";
import { hasRobustLinks, insertionPoint, robustLinksAttributes } from "./robust-links.js";

export { robustLinksAttributes, snapshotDate } from "./robust-links.js";

const DEFAULT_MIN_CONFIDENCE = 0.9;

/** Occurrences the patcher may touch: not bare URLs, and not links that run code. */
function patchable(o: Occurrence): boolean {
  return o.kind !== "bare-url" && o.execution === undefined;
}

// ── applyPatch ───────────────────────────────────────────────────────────────

type ReplaceState = "apply" | "done" | "conflict";

function bytesEqual(buf: Buffer, start: number, expected: Buffer): boolean {
  if (start < 0 || start + expected.length > buf.length) return false;
  return buf.subarray(start, start + expected.length).equals(expected);
}

/**
 * Decide what a URL replacement at `range` should do on `buf`:
 * replace the raw URL, do nothing because the new URL is already there, or
 * report that the bytes match neither.
 *
 * When both match (one URL is a prefix of the other), the longer match wins,
 * so re-applying a fix whose new URL extends the raw URL stays a no-op.
 */
function replaceState(buf: Buffer, range: PatchRange, raw: Buffer, next: Buffer): ReplaceState {
  const rawMatch = range.end - range.start === raw.length && bytesEqual(buf, range.start, raw);
  const newMatch = bytesEqual(buf, range.start, next);
  if (rawMatch && newMatch) return next.length > raw.length || raw.equals(next) ? "done" : "apply";
  if (rawMatch) return "apply";
  if (newMatch) return "done";
  return "conflict";
}

function conflict(what: string, at: number): NecroError {
  return new NecroError(
    `${what} at byte ${at} no longer matches the scanned file`,
    "PATCH_CONFLICT",
  );
}

/**
 * Replace the bytes at `range` with `newUrl`.
 *
 * 1. If the bytes at `range` equal `rawUrl`, replace them.
 * 2. Else if the bytes starting at `range.start` already equal `newUrl`,
 *    return the buffer unchanged (already patched).
 * 3. Else throw `NecroError('PATCH_CONFLICT')`.
 */
export function applyPatch(
  fileBytes: Buffer,
  range: PatchRange,
  rawUrl: string,
  newUrl: string,
): Buffer {
  const raw = Buffer.from(rawUrl, "utf8");
  const next = Buffer.from(newUrl, "utf8");
  const state = replaceState(fileBytes, range, raw, next);
  if (state === "conflict") throw conflict("URL", range.start);
  if (state === "done") return fileBytes;
  return Buffer.concat([fileBytes.subarray(0, range.start), next, fileBytes.subarray(range.end)]);
}

// ── Candidate selection and guards ───────────────────────────────────────────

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
function selectFix(
  finding: Finding,
  minConfidence: number,
  vampires: Set<string>,
): FixCandidate | undefined {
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

// ── Plans ────────────────────────────────────────────────────────────────────

interface Edit {
  start: number;
  end: number;
  bytes: Buffer;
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
  evaluate(buf: Buffer, shift: number): Outcome;
}

const LT = 0x3c;
const GT = 0x3e;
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
function closeBracket(buf: Buffer, open: number, limit: number): number {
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

function markdownShape(buf: Buffer, node: PatchRange): MdShape {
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
function fitsContext(
  buf: Buffer,
  occ: Occurrence,
  url: Buffer,
  start: number,
  node: PatchRange,
): boolean {
  if (!MARKDOWN_KINDS.has(occ.kind)) return true;
  if (buf[start - 1] === LT) return true; // <angle> destination or autolink
  const s = url.toString("utf8");
  if (markdownShape(buf, node) === "literal") {
    // GFM would trim trailing punctuation off a literal autolink.
    return !/[.,:;!?*_~)]$/.test(s) && parensBalanced(s);
  }
  return parensBalanced(s);
}

function replacePlan(occ: Occurrence, newUrl: string): Plan {
  const raw = Buffer.from(occ.rawUrl, "utf8");
  const next = Buffer.from(newUrl, "utf8");
  const delta = next.length - raw.length;
  return {
    span: occ.byteRange,
    evaluate(buf, shift) {
      const r = shifted(occ.byteRange, shift);
      const state = replaceState(buf, r, raw, next);
      if (state === "conflict") return { state, error: conflict(`URL in ${occ.file}`, r.start) };
      if (state === "done") return { state, delta };
      if (!fitsContext(buf, occ, next, r.start, shifted(occ.nodeRange, shift)))
        return { state: "skip" };
      return { state, edits: [{ start: r.start, end: r.end, bytes: next }], delta };
    },
  };
}

function annotateText(snapshotUrl: string): string {
  return ` ([archived](${snapshotUrl}))`;
}

function annotatePlan(occ: Occurrence, snapshotUrl: string): Plan {
  const raw = Buffer.from(occ.rawUrl, "utf8");
  const suffix = Buffer.from(annotateText(snapshotUrl), "utf8");
  return {
    span: { start: occ.byteRange.start, end: occ.nodeRange.end },
    evaluate(buf, shift) {
      const r = shifted(occ.byteRange, shift);
      if (!bytesEqual(buf, r.start, raw))
        return { state: "conflict", error: conflict(`URL in ${occ.file}`, r.start) };
      const at = occ.nodeRange.end + shift;
      if (bytesEqual(buf, at, suffix)) return { state: "done", delta: suffix.length };
      if (!parensBalanced(snapshotUrl)) return { state: "skip" };
      return {
        state: "apply",
        edits: [{ start: at, end: at, bytes: suffix }],
        delta: suffix.length,
      };
    },
  };
}

function robustLinksPlan(
  occ: Occurrence,
  openTagEnd: number,
  snapshotUrl: string,
  attrs: string,
): Plan {
  const raw = Buffer.from(occ.rawUrl, "utf8");
  const next = Buffer.from(snapshotUrl, "utf8");
  const attrBytes = Buffer.from(attrs, "utf8");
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
      if (
        state === "done" &&
        buf[withAttrs] === GT &&
        hasRobustLinks(buf.subarray(tagStart, withAttrs).toString("utf8"))
      ) {
        tagEnd = withAttrs;
      }
      if (buf[tagEnd] !== GT)
        return { state: "conflict", error: conflict(`<a> tag in ${occ.file}`, tagEnd) };
      const present = hasRobustLinks(buf.subarray(tagStart, tagEnd).toString("utf8"));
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
function markdownInner(buf: Buffer, node: PatchRange, urlStart: number): PatchRange | undefined {
  const shape = markdownShape(buf, node);
  if (shape !== "inline" && shape !== "image") return undefined;
  if (buf[node.end - 1] !== CLOSE_PAREN) return undefined;
  let p = urlStart - 1;
  if (buf[p] === LT) p--;
  while (
    p > node.start &&
    (buf[p] === 0x20 || buf[p] === 0x09 || buf[p] === 0x0a || buf[p] === 0x0d)
  )
    p--;
  if (buf[p] !== OPEN_PAREN || buf[p - 1] !== CLOSE_BRACKET) return undefined;
  return { start: node.start + (shape === "image" ? 2 : 1), end: p - 1 };
}

/** Range of the content of an HTML `<a ...>content</a>` element. */
function htmlInner(buf: Buffer, node: PatchRange, openTagEnd: number): PatchRange | undefined {
  const head = buf
    .subarray(node.start, node.start + 3)
    .toString("latin1")
    .toLowerCase();
  if (!/^<a[\s>/]/.test(head)) return undefined;
  const close = buf.lastIndexOf("</", node.end - 1, "latin1");
  if (close <= openTagEnd || close < node.start) return undefined;
  const tail = buf.subarray(close, node.end).toString("latin1").toLowerCase();
  if (!/^<\/a\s*>$/.test(tail)) return undefined;
  return { start: openTagEnd + 1, end: close };
}

function unlinkPlan(occ: Occurrence): Plan {
  const raw = Buffer.from(occ.rawUrl, "utf8");
  return {
    span: occ.nodeRange,
    evaluate(buf, shift) {
      const node = shifted(occ.nodeRange, shift);
      const url = shifted(occ.byteRange, shift);
      if (!bytesEqual(buf, url.start, raw)) {
        // Already unlinked if the link syntax is gone from the node start.
        const gone =
          occ.kind === "html-href"
            ? !/^<a[\s>/]/i.test(buf.subarray(node.start, node.start + 3).toString("latin1"))
            : buf[node.start] !== OPEN_BRACKET && buf[node.start] !== BANG;
        if (gone) return { state: "done", delta: undefined };
        return { state: "conflict", error: conflict(`link in ${occ.file}`, node.start) };
      }
      const inner =
        occ.kind === "html-href" && occ.openTagEnd !== undefined
          ? htmlInner(buf, node, occ.openTagEnd + shift)
          : markdownInner(buf, node, url.start);
      if (!inner) return { state: "skip" };
      const bytes = Buffer.from(buf.subarray(inner.start, inner.end));
      return {
        state: "apply",
        edits: [{ start: node.start, end: node.end, bytes }],
        delta: bytes.length - (node.end - node.start),
      };
    },
  };
}

function planFor(
  occ: Occurrence,
  fix: FixCandidate,
  style: "replace" | "annotate",
  content: Buffer,
): Plan | undefined {
  if (fix.source === "unlink") {
    const ok =
      occ.kind === "inline-link" ||
      occ.kind === "image" ||
      (occ.kind === "html-href" && occ.openTagEnd !== undefined);
    return ok ? unlinkPlan(occ) : undefined;
  }
  if (!isWritableUrl(fix.url)) return undefined;
  if (fix.source === "snapshot-pin") {
    if (occ.kind === "html-href" && occ.openTagEnd !== undefined) {
      const attrs = robustLinksAttributes(occ.rawUrl, fix.url);
      if (attrs) return robustLinksPlan(occ, occ.openTagEnd, fix.url, attrs);
    }
    const annotatable =
      style === "annotate" &&
      MARKDOWN_KINDS.has(occ.kind) &&
      markdownShape(content, occ.nodeRange) !== "definition";
    if (annotatable) return annotatePlan(occ, fix.url);
  }
  return replacePlan(occ, fix.url);
}

// ── File patching ────────────────────────────────────────────────────────────

export interface PatchFileResult {
  content: Buffer;
  changed: boolean;
  /** Occurrence edits written (or already present) in this file. */
  applied: number;
  /** Findings with no eligible fix plus occurrence edits that could not be made. */
  skipped: number;
}

/** One byte edit in the coordinates of the scanned file, with the occurrence it fixes. */
export interface PlannedEdit {
  start: number;
  end: number;
  bytes: Buffer;
  finding: Finding;
  occurrence: Occurrence;
}

interface FileOutcome extends PatchFileResult {
  guardSkipped: Set<Finding>;
  occurrenceSkips: number;
  /** The edits applied to the scanned bytes, sorted by start. */
  edits: PlannedEdit[];
}

interface Selection {
  finding: Finding;
  fix: FixCandidate | undefined;
}

function selectAll(findings: Finding[], config: FixConfig): Selection[] {
  const min = config.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const vampires = vampireDomains(findings);
  return findings
    .filter((f) => f.fixes.length > 0 && f.occurrences.some(patchable))
    .map((finding) => ({ finding, fix: selectFix(finding, min, vampires) }));
}

function patchWithSelections(
  content: Buffer,
  file: string,
  selections: Selection[],
  config: FixConfig,
): FileOutcome {
  const style = config.style ?? "replace";
  const guardSkipped = new Set<Finding>();
  let occurrenceSkips = 0;
  const accepted: Array<Plan & { finding: Finding; occurrence: Occurrence }> = [];

  for (const { finding, fix } of selections) {
    const occs = finding.occurrences.filter((o) => o.file === file && patchable(o));
    if (occs.length === 0) continue;
    if (!fix) {
      guardSkipped.add(finding);
      continue;
    }
    for (const occ of occs) {
      const plan = planFor(occ, fix, fix.style ?? style, content);
      const clash =
        plan && accepted.some((p) => p.span.start < plan.span.end && plan.span.start < p.span.end);
      if (!plan || clash) occurrenceSkips++;
      else accepted.push(Object.assign(plan, { finding, occurrence: occ }));
    }
  }

  // Pass 1, start to end: where is each plan now, and what does it need?
  accepted.sort((a, b) => a.span.start - b.span.start);
  const edits: PlannedEdit[] = [];
  let shift = 0;
  let shiftKnown = true;
  let applied = 0;
  for (const plan of accepted) {
    const outcome = plan.evaluate(content, shift);
    if (outcome.state === "conflict") {
      // After an unlink of unknown size, later positions cannot be trusted.
      throw shiftKnown
        ? outcome.error
        : conflict("Position after an earlier unlink", plan.span.start);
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
    } else if (outcome.delta === undefined) {
      shiftKnown = false;
    } else {
      // Already in the file: everything after it has moved by `delta`.
      shift += outcome.delta;
    }
  }

  // Pass 2, end to start: earlier offsets stay valid while later bytes move.
  edits.sort((a, b) => b.start - a.start || b.end - b.start - (a.end - a.start));
  let out = content;
  for (const e of edits) {
    out = Buffer.concat([out.subarray(0, e.start), e.bytes, out.subarray(e.end)]);
  }
  const changed = !out.equals(content);
  return {
    content: changed ? out : content,
    changed,
    applied,
    skipped: guardSkipped.size + occurrenceSkips,
    guardSkipped,
    occurrenceSkips,
    edits: [...edits].sort((a, b) => a.start - b.start || a.end - b.end),
  };
}

/**
 * Apply the best eligible fix of each finding to the occurrences in one file.
 * `findings` may cover other files too; they are used for the vampire-domain
 * guard. Throws `NecroError('PATCH_CONFLICT')` when the file no longer matches.
 */
export function patchFile(
  content: Buffer,
  file: string,
  findings: Finding[],
  config: FixConfig,
): PatchFileResult {
  const {
    guardSkipped: _g,
    occurrenceSkips: _o,
    edits: _e,
    ...result
  } = patchWithSelections(content, file, selectAll(findings, config), config);
  return result;
}

/**
 * The edits `applyFixes` would make to one file, in the coordinates of
 * `content` and sorted by start: same selection, same guards, same plans.
 * The patch report formatter builds its diff from these, so its preview is
 * exactly what `applyFixes` writes. Throws `NecroError('PATCH_CONFLICT')`
 * when the file no longer matches.
 */
export function planFileEdits(
  content: Buffer,
  file: string,
  findings: Finding[],
  config: FixConfig,
): PlannedEdit[] {
  return patchWithSelections(content, file, selectAll(findings, config), config).edits;
}

// ── applyFixes ───────────────────────────────────────────────────────────────

/** File access used by `applyFixes`; paths are the POSIX `Occurrence.file`. */
export interface PatchIo {
  readFile(file: string): Promise<Buffer>;
  writeFile(file: string, data: Buffer): Promise<void>;
}

/** Reads and writes files relative to `root` (default: the current directory). */
export function nodeFileIo(root: string = process.cwd()): PatchIo {
  return {
    readFile: (file) => readFile(path.resolve(root, file)),
    writeFile: (file, data) => writeFile(path.resolve(root, file), data),
  };
}

/**
 * Apply fixes to files and return a summary of the files that changed.
 *
 * Every file is patched in memory first; if any file has a conflict, the
 * `PATCH_CONFLICT` error is thrown before anything is written. With
 * `dryRun`, nothing is written and `patchedFiles` lists what would change.
 * Files with no applicable fix are not read or written.
 */
export async function applyFixes(
  findings: Finding[],
  config: FixConfig,
  dryRun: boolean,
  io: PatchIo = nodeFileIo(),
): Promise<PatchSummary> {
  const selections = selectAll(findings, config);
  const files: string[] = [];
  for (const { finding, fix } of selections) {
    if (!fix) continue;
    for (const o of finding.occurrences) {
      if (patchable(o) && !files.includes(o.file)) files.push(o.file);
    }
  }

  const guardSkipped = new Set(selections.filter((s) => !s.fix).map((s) => s.finding));
  let occurrenceSkips = 0;
  const pending: Array<{ file: string; content: Buffer }> = [];
  for (const file of files) {
    const outcome = patchWithSelections(await io.readFile(file), file, selections, config);
    occurrenceSkips += outcome.occurrenceSkips;
    if (outcome.changed) pending.push({ file, content: outcome.content });
  }

  if (!dryRun) {
    for (const p of pending) await io.writeFile(p.file, p.content);
  }
  return {
    patchedFiles: pending.map((p) => p.file),
    skippedFixes: guardSkipped.size + occurrenceSkips,
  };
}
