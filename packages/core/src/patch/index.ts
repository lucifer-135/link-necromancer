/**
 * Patcher: rewrites a file's bytes at the exact URL range of each occurrence.
 *
 * The plans, guards and byte edits live in `./plan.ts`, which is
 * browser-safe so the patch report can use it anywhere. This module adds the
 * Buffer-typed API and file access.
 *
 * Guards (R11.3–R11.6): only `autoApply` candidates at or above
 * `fix.minConfidence` (default 0.9) are used, a candidate on the registrable
 * domain of any `vampire` finding is never written, and `bare-url`
 * occurrences are never touched. Neither is any occurrence whose link runs
 * code (`execution` set), nor any finding with such an occurrence or with
 * the unverified `namespace-available` reason.
 *
 * Files (cli-and-action C1): an occurrence path must be relative, with no
 * `..` segment and no drive letter, or its file is refused before any read.
 * The default file access (`nodeFileIo`, used with `rootDir`) also refuses a
 * path that goes through a symbolic link or junction, resolves outside the
 * root, or is not a regular file. A refused file is not read or written and
 * its fixes count as skipped; the other files are still patched.
 */

import fs from "node:fs";
import type { FixConfig } from "../config.js";
import { RepoError } from "../node/errors.js";
import { resolveInside } from "../node/files.js";
import type { Finding, AppliedFix, PatchRange, PatchSummary } from "../types.js";
import { patchable, patchWithSelections, replaceUrlBytes, selectAll } from "./plan.js";

export { robustLinksAttributes, snapshotDate } from "./robust-links.js";

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Replace the bytes at `range` with `newUrl`.
 *
 * 1. If the bytes at `range` equal `rawUrl`, replace them.
 * 2. Else if the bytes starting at `range.start` already equal `newUrl`,
 *    return the buffer unchanged (already patched).
 * 3. Else throw `NecroError('PATCH_CONFLICT')`.
 */
export function applyPatch(fileBytes: Buffer, range: PatchRange, rawUrl: string, newUrl: string): Buffer {
  const out = replaceUrlBytes(fileBytes, range, rawUrl, newUrl);
  return out === fileBytes ? fileBytes : toBuffer(out);
}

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
  occurrence: Finding["occurrences"][number];
}

/**
 * Apply the best eligible fix of each finding to the occurrences in one file.
 * `findings` may cover other files too; they are used for the vampire-domain
 * guard. Throws `NecroError('PATCH_CONFLICT')` when the file no longer matches.
 */
export function patchFile(content: Buffer, file: string, findings: Finding[], config: FixConfig): PatchFileResult {
  const outcome = patchWithSelections(content, file, selectAll(findings, config), config);
  return {
    content: outcome.changed ? toBuffer(outcome.content) : content,
    changed: outcome.changed,
    applied: outcome.applied,
    skipped: outcome.skipped,
  };
}

/**
 * The edits `applyFixes` would make to one file, in the coordinates of
 * `content` and sorted by start: same selection, same guards, same plans.
 * The patch report formatter builds its diff from these, so its preview is
 * exactly what `applyFixes` writes. Throws `NecroError('PATCH_CONFLICT')`
 * when the file no longer matches.
 */
export function planFileEdits(content: Buffer, file: string, findings: Finding[], config: FixConfig): PlannedEdit[] {
  return patchWithSelections(content, file, selectAll(findings, config), config).edits.map((e) => ({
    ...e,
    bytes: toBuffer(e.bytes),
  }));
}

/** File access used by `applyFixes`; paths are the POSIX `Occurrence.file`. */
export interface PatchIo {
  readFile(file: string): Promise<Buffer>;
  writeFile(file: string, data: Buffer): Promise<void>;
}

/** Options for `applyFixes` (cli-and-action C1). */
export interface ApplyFixesOptions {
  /** Directory that `Occurrence.file` is relative to. Default `process.cwd()`. */
  rootDir?: string;
  /** File access; default `nodeFileIo(rootDir)`. */
  io?: PatchIo;
}

/** Thrown by `nodeFileIo` for a path it will not touch. */
class RefusedPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedPathError";
  }
}

const REFUSED: ReadonlySet<string> = new Set(["OUTSIDE_ROOT", "SYMLINK", "INVALID_PATH"]);

/**
 * True for a path `applyFixes` may hand to its file access: relative, no
 * empty, `.` or `..` segment (with `/` or `\` as separators), no drive
 * letter, no NUL.
 */
export function isPatchablePath(file: string): boolean {
  if (file === "" || file.includes("\0")) return false;
  if (/^[\\/]/.test(file) || /^[A-Za-z]:/.test(file)) return false;
  return file.split(/[\\/]/).every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Canonical path of `file` inside `root`, refusing symbolic links, other roots and non-files. */
async function containedPath(root: string, file: string): Promise<string> {
  if (!isPatchablePath(file)) throw new RefusedPathError("path is not a relative path inside the root");
  let real: string;
  try {
    real = await resolveInside(root, file);
  } catch (err) {
    if (err instanceof RepoError && REFUSED.has(err.code)) throw new RefusedPathError(err.message);
    throw err;
  }
  const st = await fs.promises.lstat(real);
  if (!st.isFile()) throw new RefusedPathError("path is not a regular file");
  return real;
}

/**
 * Reads and writes files relative to `root` (default: the current directory).
 * Refuses a path outside `root`, through a symbolic link or junction, or to
 * anything but a regular file; the check runs again before each write.
 */
export function nodeFileIo(root: string = process.cwd()): PatchIo {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  return {
    async readFile(file) {
      const real = await containedPath(root, file);
      const fh = await fs.promises.open(real, fs.constants.O_RDONLY | noFollow);
      try {
        return await fh.readFile();
      } finally {
        await fh.close();
      }
    },
    async writeFile(file, data) {
      const real = await containedPath(root, file);
      const fh = await fs.promises.open(real, fs.constants.O_WRONLY | noFollow);
      try {
        await fh.truncate(0);
        let written = 0;
        while (written < data.length) {
          const { bytesWritten } = await fh.write(data, written, data.length - written, written);
          written += bytesWritten;
        }
      } finally {
        await fh.close();
      }
    },
  };
}

function isIo(value: PatchIo | ApplyFixesOptions): value is PatchIo {
  return typeof (value as Partial<PatchIo>).readFile === "function";
}

/**
 * Apply fixes to files and return a summary of the files that changed.
 *
 * Every file is patched in memory first; if any file has a conflict, the
 * `PATCH_CONFLICT` error is thrown before anything is written. With
 * `dryRun`, nothing is written and `patchedFiles` and `applied` list what
 * would change. Files with no applicable fix are not read or written.
 *
 * The fourth argument is either a `PatchIo` (as before) or
 * `{ rootDir, io }`. A refused path (see the module comment) is skipped and
 * each of its fixes counts in `skippedFixes`.
 */
export async function applyFixes(
  findings: Finding[],
  config: FixConfig,
  dryRun: boolean,
  ioOrOptions: PatchIo | ApplyFixesOptions = {},
): Promise<PatchSummary> {
  const io = isIo(ioOrOptions) ? ioOrOptions : (ioOrOptions.io ?? nodeFileIo(ioOrOptions.rootDir ?? process.cwd()));
  const selections = selectAll(findings, config);
  const files: string[] = [];
  const fixedOccurrences = new Map<string, number>();
  for (const { finding, fix } of selections) {
    if (!fix) continue;
    for (const o of finding.occurrences) {
      if (!patchable(o)) continue;
      if (!files.includes(o.file)) files.push(o.file);
      fixedOccurrences.set(o.file, (fixedOccurrences.get(o.file) ?? 0) + 1);
    }
  }

  const guardSkipped = new Set(selections.filter((s) => !s.fix).map((s) => s.finding));
  let occurrenceSkips = 0;
  const pending: Array<{ file: string; content: Buffer }> = [];
  const applied: AppliedFix[] = [];
  for (const file of files) {
    let content: Buffer;
    try {
      if (!isPatchablePath(file)) throw new RefusedPathError("path is not a relative path inside the root");
      content = await io.readFile(file);
    } catch (err) {
      if (!(err instanceof RefusedPathError)) throw err;
      occurrenceSkips += fixedOccurrences.get(file) ?? 0;
      continue;
    }
    const outcome = patchWithSelections(content, file, selections, config);
    occurrenceSkips += outcome.occurrenceSkips;
    if (!outcome.changed) continue;
    pending.push({ file, content: toBuffer(outcome.content) });
    for (const { finding, occurrence, fix } of outcome.written) {
      applied.push({
        file,
        line: occurrence.line,
        oldUrl: occurrence.rawUrl,
        newUrl: fix.source === "unlink" ? "" : fix.url,
        source: fix.source,
        confidence: fix.confidence,
        verdict: finding.verdict,
        reasonCode: finding.reasonCode,
      });
    }
  }

  if (!dryRun) {
    for (const p of pending) await io.writeFile(p.file, p.content);
  }
  return {
    patchedFiles: pending.map((p) => p.file),
    skippedFixes: guardSkipped.size + occurrenceSkips,
    applied,
  };
}
