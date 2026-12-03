/**
 * Path containment, contained reads and file selection.
 *
 * Rules (the stricter of the cli-and-action and mcp-and-power specs):
 * - Path input with a NUL byte, over 4,096 characters, a `\\?\` or `\\.\`
 *   prefix, or (on Windows) a reserved device name or `:` stream suffix is
 *   rejected before any file system call.
 * - A path that is lexically outside the root is rejected before any file
 *   system call, so these helpers cannot be used to probe outside the root.
 * - Every symbolic link or junction below the root is refused, whether it
 *   points inside or outside, and the canonical path must stay inside the
 *   canonical root.
 * - Error messages never contain the canonical target.
 */

import fs from "node:fs";
import path from "node:path";
import { RepoError } from "./errors.js";
import type { Git } from "./git.js";
import { isScannableFile } from "../scannable.js";
import { matchesAny } from "./glob.js";

export const MAX_PATH_INPUT = 4096;
/** Files larger than this are skipped (mcp-and-power R5.5). */
export const MAX_FILE_BYTES = 1024 * 1024;
/** A NUL byte in this many leading bytes marks a file as binary. */
export const BINARY_SNIFF_BYTES = 8 * 1024;
/** Directories never entered by the walk (mcp-and-power R5.4). */
export const WALK_SKIPPED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", ".necromancer"]);

export type SkipReason =
  | "outside-root"
  | "symlink"
  | "symlinked-directory"
  | "not-regular-file"
  | "unsupported-type"
  | "too-large"
  | "binary"
  | "unreadable";

const WIN_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

/** True when `target` is `root` or a descendant. Both should be canonical. */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep));
}

/** Throws INVALID_PATH for input no caller should ever pass to the file system. */
export function checkPathInput(input: string): void {
  const bad = (rule: string): never => {
    throw new RepoError(`invalid path: ${rule}`, "INVALID_PATH");
  };
  if (input.includes("\0")) bad("contains a NUL byte");
  if (input.length > MAX_PATH_INPUT) bad(`longer than ${MAX_PATH_INPUT} characters`);
  if (/^[\\/]{2}[?.][\\/]/.test(input)) bad("device or extended-length prefix");
  if (process.platform === "win32") {
    const colon = input.indexOf(":", /^[A-Za-z]:/.test(input) ? 2 : 0);
    if (colon >= 0) bad("':' is only allowed after a drive letter");
    for (const seg of input.split(/[\\/]/)) {
      if (WIN_DEVICE.test(seg) || WIN_DEVICE.test(seg.replace(/[. ]+$/, ""))) bad("reserved Windows device name");
    }
  }
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join("/");
}

function sameRel(a: string, b: string): boolean {
  return CASE_INSENSITIVE ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function errCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null ? (err as NodeJS.ErrnoException).code : undefined;
}

async function canonicalRoot(root: string): Promise<string> {
  try {
    return await fs.promises.realpath(path.resolve(root));
  } catch {
    throw new RepoError("root does not exist", "NOT_FOUND");
  }
}

type ComponentCheck = { kind: "ok"; stat: fs.Stats } | { kind: "symlink" } | { kind: "missing" };

/** lstat every component from `realRoot` (exclusive) down to `abs`. */
async function checkComponents(realRoot: string, abs: string): Promise<ComponentCheck> {
  const parts = path.relative(realRoot, abs).split(path.sep).filter((p) => p !== "");
  let cur = realRoot;
  let stat: fs.Stats | undefined;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      stat = await fs.promises.lstat(cur);
    } catch {
      return { kind: "missing" };
    }
    if (stat.isSymbolicLink()) return { kind: "symlink" };
  }
  return { kind: "ok", stat: stat ?? (await fs.promises.lstat(realRoot)) };
}

async function resolveWithin(root: string, input: string): Promise<{ realRoot: string; real: string }> {
  checkPathInput(input);
  const lexRoot = path.resolve(root);
  const abs = path.resolve(lexRoot, input);
  if (!isInside(lexRoot, abs)) throw new RepoError("path is outside the root", "OUTSIDE_ROOT");

  const realRoot = await canonicalRoot(lexRoot);
  const wanted = path.relative(lexRoot, abs);
  const check = await checkComponents(realRoot, path.join(/* turbopackIgnore: true */ realRoot, wanted));
  if (check.kind === "missing") throw new RepoError("path does not exist", "NOT_FOUND");
  if (check.kind === "symlink") throw new RepoError("path goes through a symbolic link", "SYMLINK");

  let real: string;
  try {
    real = await fs.promises.realpath(abs);
  } catch {
    throw new RepoError("path does not exist", "NOT_FOUND");
  }
  if (!isInside(realRoot, real)) throw new RepoError("path resolves outside the root", "OUTSIDE_ROOT");
  if (!sameRel(path.relative(realRoot, real), wanted)) {
    throw new RepoError("path goes through a symbolic link", "SYMLINK");
  }
  return { realRoot, real };
}

/**
 * Canonical absolute path of `rel` inside `root`. `rel` may also be an
 * absolute path inside root. Throws INVALID_PATH, OUTSIDE_ROOT, SYMLINK or
 * NOT_FOUND.
 */
export async function resolveInside(root: string, rel: string): Promise<string> {
  return (await resolveWithin(root, rel)).real;
}

export interface ResolvedTarget {
  /** Canonical root that contains the target. */
  root: string;
  /** Canonical absolute target. */
  target: string;
  /** POSIX path relative to `root`; `.` for the root itself. */
  rel: string;
  kind: "file" | "directory";
}

/**
 * Picks the root for `input` (the first root for a relative input, the first
 * root lexically containing an absolute one) and resolves it there.
 * No file system call is made when no root lexically contains the input.
 */
export async function resolveTarget(roots: readonly string[], input: string): Promise<ResolvedTarget> {
  checkPathInput(input);
  const root = path.isAbsolute(input)
    ? roots.find((r) => isInside(path.resolve(r), path.resolve(input)))
    : roots[0];
  if (root === undefined) throw new RepoError("path is outside the workspace roots", "OUTSIDE_ROOT");
  const { realRoot, real } = await resolveWithin(root, input);
  const st = await fs.promises.stat(real);
  const kind = st.isDirectory() ? "directory" : st.isFile() ? "file" : null;
  if (kind === null) throw new RepoError("path is not a regular file or directory", "NOT_FOUND");
  return { root: realRoot, target: real, rel: toPosix(path.relative(realRoot, real)) || ".", kind };
}

export type ContainedRead = { status: "ok"; content: Buffer } | { status: "skipped"; reason: SkipReason };

export interface ReadContainedOptions {
  /** Default MAX_FILE_BYTES. */
  maxBytes?: number;
  /** Skip files with a NUL byte in the first 8 KiB. Default true. */
  rejectBinary?: boolean;
}

async function readUpTo(fh: fs.promises.FileHandle, limit: number): Promise<Buffer> {
  const buf = Buffer.alloc(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await fh.read(buf, total, limit - total, null);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buf.subarray(0, total);
}

/**
 * Reads a file only if it is a regular file inside `root`, reached without
 * any symbolic link, and still the same file (device and inode) after it was
 * opened. Never throws for file problems; returns a skip reason instead.
 */
export async function readContained(root: string, file: string, opts: ReadContainedOptions = {}): Promise<ContainedRead> {
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const skip = (reason: SkipReason): ContainedRead => ({ status: "skipped", reason });
  let realRoot: string;
  try {
    realRoot = await canonicalRoot(root);
  } catch {
    return skip("unreadable");
  }
  const abs = path.resolve(realRoot, file);
  if (!isInside(realRoot, abs)) return skip("outside-root");
  const check = await checkComponents(realRoot, abs);
  if (check.kind === "missing") return skip("unreadable");
  if (check.kind === "symlink") return skip("symlink");
  if (!check.stat.isFile()) return skip("not-regular-file");

  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  let fh: fs.promises.FileHandle;
  try {
    // The ignore comments keep the Next.js build from tracing the whole project.
    fh = await fs.promises.open(/* turbopackIgnore: true */ abs, fs.constants.O_RDONLY | noFollow);
  } catch (err) {
    const code = errCode(err);
    return skip(code === "ELOOP" ? "symlink" : code === "EISDIR" ? "not-regular-file" : "unreadable");
  }
  try {
    const st = await fh.stat({ bigint: true });
    if (!st.isFile()) return skip("not-regular-file");
    let again: string;
    let againStat: fs.BigIntStats;
    try {
      again = await fs.promises.realpath(/* turbopackIgnore: true */ abs);
      againStat = await fs.promises.stat(again, { bigint: true });
    } catch {
      return skip("unreadable");
    }
    if (!isInside(realRoot, again) || againStat.dev !== st.dev || againStat.ino !== st.ino) {
      return skip("outside-root");
    }
    if (st.size > BigInt(maxBytes)) return skip("too-large");
    const content = await readUpTo(fh, maxBytes + 1);
    if (content.length > maxBytes) return skip("too-large");
    if ((opts.rejectBinary ?? true) && content.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return skip("binary");
    return { status: "ok", content };
  } catch {
    return skip("unreadable");
  } finally {
    await fh.close();
  }
}

export interface Selection {
  include: readonly string[];
  exclude: readonly string[];
}

export interface SelectFilesOptions {
  /** Default MAX_FILE_BYTES. */
  maxBytes?: number;
  /**
   * Called for each file left out for a reason other than `exclude` or, for
   * a listed file, not matching `include`. Paths are POSIX, relative to root.
   */
  onSkip?: (path: string, reason: SkipReason) => void;
}

/** Why a candidate (POSIX, relative to realRoot) cannot be scanned, or null. */
async function vet(realRoot: string, rel: string, maxBytes: number): Promise<SkipReason | null> {
  const abs = path.join(realRoot, ...rel.split("/"));
  if (!isInside(realRoot, abs)) return "outside-root";
  const check = await checkComponents(realRoot, abs);
  if (check.kind === "missing") return "unreadable";
  if (check.kind === "symlink") return "symlink";
  if (!check.stat.isFile()) return "not-regular-file";
  let real: string;
  try {
    real = await fs.promises.realpath(abs);
  } catch {
    return "unreadable";
  }
  if (!isInside(realRoot, real)) return "outside-root";
  if (!sameRel(path.relative(realRoot, real), path.relative(realRoot, abs))) return "symlink";
  if (check.stat.size > maxBytes) return "too-large";
  return null;
}

async function walk(
  realRoot: string,
  start: string,
  exclude: readonly string[],
  onSkip: (p: string, r: SkipReason) => void,
): Promise<string[]> {
  const out: string[] = [];
  const stack = [start];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let handle: fs.Dir;
    try {
      handle = await fs.promises.opendir(dir);
    } catch {
      onSkip(toPosix(path.relative(realRoot, dir)) || ".", "unreadable");
      continue;
    }
    for await (const entry of handle) {
      const abs = path.join(dir, entry.name);
      const rel = toPosix(path.relative(realRoot, abs));
      if (entry.isDirectory()) {
        if (!WALK_SKIPPED_DIRS.has(entry.name)) stack.push(abs);
      } else if (entry.isSymbolicLink()) {
        if (matchesAny(rel, exclude)) continue;
        let toDir = false;
        try {
          toDir = (await fs.promises.stat(abs)).isDirectory();
        } catch {
          toDir = false;
        }
        onSkip(rel, toDir ? "symlinked-directory" : "symlink");
      } else if (entry.isFile()) {
        out.push(rel);
      } else if (!matchesAny(rel, exclude)) {
        onSkip(rel, "not-regular-file");
      }
    }
  }
  return out;
}

async function gitList(git: Git, realRoot: string, dir: string): Promise<string[]> {
  let gitCwd: string;
  try {
    gitCwd = await fs.promises.realpath(path.resolve(git.cwd));
  } catch {
    throw new RepoError("git working directory does not exist", "NOT_FOUND");
  }
  const spec = toPosix(path.relative(gitCwd, dir)) || ".";
  const r = await git.run(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", spec]);
  if (r.code !== 0) {
    throw new RepoError(`git ls-files failed: ${r.stderr.split(/\r?\n/, 1)[0].slice(0, 300)}`, "GIT_FAILED");
  }
  const out: string[] = [];
  for (const p of r.stdout.toString("utf8").split("\0")) {
    if (p === "" || p.endsWith("/")) continue;
    const abs = path.resolve(gitCwd, p);
    if (!isInside(realRoot, abs)) continue;
    out.push(toPosix(path.relative(realRoot, abs)));
  }
  return out;
}

/**
 * Candidate files for a scan: sorted, unique POSIX paths relative to root.
 *
 * A directory argument is listed with `git ls-files --cached --others
 * --exclude-standard` when `git` is given (so `.gitignore` applies), or by a
 * walk that never enters `.git`, `node_modules`, `.necromancer` or any
 * symbolic link. Listed files must match `include` and not `exclude`; those
 * that match no `include` pattern are left out without an `onSkip` report.
 * A file argument bypasses `include` but not `exclude`; when it matches no
 * `include` pattern and `isScannableFile` rejects it, it is left out and
 * reported as `unsupported-type`. Arguments default to `.` and throw
 * INVALID_PATH, OUTSIDE_ROOT, SYMLINK or NOT_FOUND.
 */
export async function selectFiles(
  root: string,
  args: readonly string[],
  sel: Selection,
  git: Git | null,
  opts: SelectFilesOptions = {},
): Promise<string[]> {
  const realRoot = await canonicalRoot(root);
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const onSkip = opts.onSkip ?? ((): void => undefined);
  const out = new Set<string>();

  const consider = async (rel: string, explicit: boolean): Promise<void> => {
    if (out.has(rel) || matchesAny(rel, sel.exclude)) return;
    if (!matchesAny(rel, sel.include)) {
      // A listed file outside `include` is simply not a candidate. A named
      // file bypasses `include`, unless core has no extractor for its type.
      if (!explicit) return;
      if (!isScannableFile(rel)) {
        onSkip(rel, "unsupported-type");
        return;
      }
    }
    const reason = await vet(realRoot, rel, maxBytes);
    if (reason === null) out.add(rel);
    else onSkip(rel, reason);
  };

  for (const arg of args.length > 0 ? args : ["."]) {
    const abs = await resolveInside(realRoot, arg);
    const st = await fs.promises.stat(abs);
    if (st.isFile()) {
      await consider(toPosix(path.relative(realRoot, abs)), true);
      continue;
    }
    if (!st.isDirectory()) throw new RepoError("path is not a regular file or directory", "NOT_FOUND");
    const candidates = git ? await gitList(git, realRoot, abs) : await walk(realRoot, abs, sel.exclude, onSkip);
    for (const rel of candidates) await consider(rel, false);
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
