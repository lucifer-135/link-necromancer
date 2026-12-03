/**
 * Helpers shared by `pr` and `patrol` mode: reading trusted data from a
 * commit or the working tree, building the ports, and running the scan.
 *
 * Config, baseline and lock files are only ever parsed as data. In `pr`
 * mode they are read from Base_Commit with `git cat-file`, so the pull
 * request cannot change them for its own run (R11.1).
 */

import { mkdir, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  InMemoryCache,
  Scheduler,
  scan,
  type Cache,
  type LockReference,
  type NecroConfig,
  type Ports,
  type ScanResult,
} from "@link-necromancer/core";
import {
  BASELINE_PATH,
  MAX_CONFIG_BYTES,
  MAX_FILE_BYTES,
  RepoError,
  createNodePorts,
  isInside,
  parseBaseline,
  parseConfigText,
  readContained,
  resolveInside,
  type Git,
  type NodePortsOptions,
  type SurfaceConfig,
} from "@link-necromancer/core/node";
import type { ActionContext } from "../runner/context.js";

/** Where a trusted file is read from: a commit SHA, or the checked-out working tree. */
export type Source = string | "worktree";

export type BlobRead = { status: "missing" } | { status: "too-large"; size: number } | { status: "ok"; content: Buffer };

export const MAX_BASELINE_BYTES = 16 * 1024 * 1024;

function gitFailed(what: string, stderr: string): RepoError {
  const detail = stderr.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);
  return new RepoError(`git ${what} failed${detail ? `: ${detail}` : ""}`, "GIT_FAILED");
}

/**
 * Reads `<sha>:<file>` with `git cat-file`. `sha` must already be a
 * resolved commit; `file` is a POSIX path relative to the repository root.
 */
export async function readBlobAt(git: Git, sha: string, file: string, maxBytes: number): Promise<BlobRead> {
  const spec = `${sha}:${file}`;
  const type = await git.run(["cat-file", "-t", "--end-of-options", spec]);
  if (type.code !== 0) return { status: "missing" };
  if (type.stdout.toString("utf8").trim() !== "blob") return { status: "missing" };
  const size = await git.run(["cat-file", "-s", "--end-of-options", spec]);
  if (size.code !== 0) throw gitFailed("cat-file -s", size.stderr);
  const bytes = Number(size.stdout.toString("utf8").trim());
  if (!Number.isSafeInteger(bytes) || bytes > maxBytes) return { status: "too-large", size: bytes };
  const blob = await git.run(["cat-file", "blob", "--end-of-options", spec]);
  if (blob.code !== 0) throw gitFailed("cat-file blob", blob.stderr);
  return { status: "ok", content: blob.stdout };
}

/**
 * Reads a regular, non-symlink file inside the workspace. A missing file
 * gives `missing`; a symlink or other non-regular file throws RepoError.
 */
export async function readWorkspaceFile(workspace: string, file: string, maxBytes: number): Promise<BlobRead> {
  try {
    await resolveInside(workspace, file);
  } catch (err) {
    if (err instanceof RepoError && err.code === "NOT_FOUND") return { status: "missing" };
    throw err;
  }
  const r = await readContained(workspace, file, { maxBytes, rejectBinary: false });
  if (r.status === "ok") return { status: "ok", content: r.content };
  if (r.reason === "too-large") return { status: "too-large", size: maxBytes + 1 };
  throw new RepoError(`${file} cannot be read (${r.reason})`, r.reason === "symlink" ? "SYMLINK" : "INVALID_PATH");
}

export function readTrusted(git: Git, at: Source, workspace: string, file: string, maxBytes: number): Promise<BlobRead> {
  return at === "worktree" ? readWorkspaceFile(workspace, file, maxBytes) : readBlobAt(git, at, file, maxBytes);
}

/** Config from a commit or the working tree; the defaults when the file is missing. */
export async function loadTrustedConfig(
  git: Git,
  at: Source,
  workspace: string,
  configPath: string,
): Promise<{ config: SurfaceConfig; warnings: string[] }> {
  const where = at === "worktree" ? configPath : `${configPath} at ${at.slice(0, 12)}`;
  const r = await readTrusted(git, at, workspace, configPath, MAX_CONFIG_BYTES);
  if (r.status === "missing") return parseConfigText("{}", where);
  // parseConfigText rejects an oversize file with INVALID_CONFIG.
  const text = r.status === "ok" ? r.content.toString("utf8") : " ".repeat(MAX_CONFIG_BYTES + 1);
  return parseConfigText(text, where);
}

/** Baseline fingerprints from a commit or the working tree; empty when missing. */
export async function loadBaseline(git: Git, at: Source, workspace: string): Promise<Set<string>> {
  const r = await readTrusted(git, at, workspace, BASELINE_PATH, MAX_BASELINE_BYTES);
  if (r.status === "missing") return new Set();
  if (r.status === "too-large") throw new RepoError(`${BASELINE_PATH} is larger than 16 MiB`, "BAD_BASELINE");
  return parseBaseline(r.content.toString("utf8"));
}

export interface BuiltPorts {
  ports: Ports;
  scheduler: Scheduler;
}

/** One scheduler with the configured global and per-host concurrency. */
export function schedulerFor(config: Pick<NecroConfig, "concurrency">): Scheduler {
  return new Scheduler({
    ...(config.concurrency?.global !== undefined ? { globalConcurrency: config.concurrency.global } : {}),
    ...(config.concurrency?.perHost !== undefined ? { perHostConcurrency: config.concurrency.perHost } : {}),
  });
}

/**
 * The production ports: core's SSRF-guarded HTTP, DNS, RDAP and Wayback
 * clients, the GitHub port with the Action token, and git blame.
 */
export function buildPorts(
  ctx: Pick<ActionContext, "token" | "apiUrl">,
  git: Git | null,
  config: Pick<NecroConfig, "concurrency">,
  opts: { create?: (o: NodePortsOptions) => Ports } = {},
): BuiltPorts {
  const scheduler = schedulerFor(config);
  const create = opts.create ?? createNodePorts;
  const ports = create({ githubToken: ctx.token, githubBaseUrl: ctx.apiUrl, git, scheduler });
  return { ports, scheduler };
}

/** Runs core `scan` rooted at GITHUB_WORKSPACE, reading files only through `readContained`. */
export async function runScan(
  ctx: Pick<ActionContext, "workspace">,
  files: string[],
  config: NecroConfig,
  ports: Ports,
  opts: { lineFilter?: Set<string>; lockReference?: LockReference; scheduler?: Scheduler; cache?: Cache },
): Promise<ScanResult> {
  const root = path.resolve(ctx.workspace);
  return scan(
    files,
    config,
    ports,
    {
      rootDir: root,
      cache: opts.cache ?? new InMemoryCache(),
      ...(opts.scheduler ? { scheduler: opts.scheduler } : {}),
      ...(opts.lockReference ? { lockReference: opts.lockReference } : {}),
      async readFile(abs: string) {
        const r = await readContained(root, path.relative(root, abs), { maxBytes: MAX_FILE_BYTES });
        if (r.status !== "ok") throw new RepoError(`skipped (${r.reason})`, "INVALID_PATH");
        return r.content;
      },
    },
    opts.lineFilter,
  );
}

/**
 * Writes a file (the SARIF report, a patched file) inside the workspace. The path was
 * checked to be relative; an existing symlink at the target is refused.
 */
export async function writeWorkspaceFile(workspace: string, file: string, data: string | Buffer): Promise<void> {
  const root = path.resolve(workspace);
  const target = path.resolve(root, file);
  if (!isInside(root, target) || target === root) throw new RepoError(`${file} is outside the workspace`, "OUTSIDE_ROOT");
  await mkdir(path.dirname(target), { recursive: true });
  // Throws SYMLINK or OUTSIDE_ROOT when a directory on the way is a link.
  await resolveInside(root, path.relative(root, path.dirname(target)) || ".");
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) throw new RepoError(`${file} is a symbolic link`, "SYMLINK");
  await writeFile(target, data);
}

/** Splits a Line_Filter key `file:line`; file paths may themselves contain `:`. */
export function filesInFilter(filter: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const key of filter) {
    const at = key.lastIndexOf(":");
    if (at > 0) out.add(key.slice(0, at));
  }
  return out;
}

/** File modes of `paths` at HEAD, from `git ls-tree -z`. Only regular file modes are returned. */
export async function fileModes(git: Git, paths: readonly string[]): Promise<Map<string, "100644" | "100755">> {
  const out = new Map<string, "100644" | "100755">();
  if (paths.length === 0) return out;
  const r = await git.run(["ls-tree", "-z", "--full-tree", "--end-of-options", "HEAD", "--", ...paths]);
  if (r.code !== 0) throw gitFailed("ls-tree", r.stderr);
  for (const rec of r.stdout.toString("utf8").split("\0")) {
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type] = rec.slice(0, tab).split(" ");
    if (type === "blob" && (mode === "100644" || mode === "100755")) out.set(rec.slice(tab + 1), mode);
  }
  return out;
}

/** `git rev-parse <rev>` for a fixed, trusted revision expression. */
export async function revParse(git: Git, rev: string): Promise<string> {
  const r = await git.run(["rev-parse", "--verify", "--quiet", "--end-of-options", rev]);
  if (r.code !== 0) throw gitFailed(`rev-parse ${rev}`, r.stderr);
  return r.stdout.toString("utf8").trim();
}
