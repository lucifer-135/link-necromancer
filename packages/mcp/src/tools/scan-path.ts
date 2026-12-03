/**
 * `scan_path` (requirements R5, R6, R7): scan a file or directory of the
 * workspace.
 *
 * Flow: validate → busy flag → root → containment (core resolveTarget) →
 * workspace config → file selection (core selectFiles) → changed lines →
 * contained read and URL count → core scan → reports → budget.
 *
 * Every file is read once, through core `readContained`; core `scan` gets the
 * same buffers through `Runtime.readFile`, so the containment check and the
 * read that is scanned are the same open. The limits (1,000 files, 500
 * unique URLs) are checked before any network request.
 */
import path from "node:path";
import { extractUrls, type Finding, type Verdict } from "@link-necromancer/core";
import {
  MAX_FILE_BYTES,
  RepoError,
  changedLines,
  matchesAny,
  nullBlameProvider,
  readContained,
  resolveCommit,
  resolveTarget,
  selectFiles,
  workTreeStatus,
  type ResolvedTarget,
  type SkipReason as CoreSkipReason,
} from "@link-necromancer/core/node";
import { ToolError } from "../errors.js";
import { fitScanPath } from "../output/budget.js";
import { DropCounter, MAX_FINDINGS, compareScanFindings, toScanFindingReport } from "../output/report.js";
import { sanitizePath } from "../output/sanitize.js";
import type { ScanFindingReport, ScanPathOutput, SkipReason } from "../output/types.js";
import { loadWorkspaceConfig } from "../config.js";
import type { ToolContext } from "./context.js";
import { validateArgs } from "./validate.js";

export const MAX_SCAN_FILES = 1000;
export const MAX_SCAN_URLS = 500;

/** The file types scan_path reads (R5.5). Fixed: the workspace config's globs do not apply. */
export const MCP_INCLUDE: readonly string[] = Object.freeze([
  "**/package.json",
  "**/*.{md,mdx,markdown,html,htm,txt,rst,adoc}",
]);

const SKIP_MAP: Readonly<Record<CoreSkipReason, SkipReason>> = {
  "outside-root": "outside-workspace",
  symlink: "symlink",
  "symlinked-directory": "symlinked-directory",
  "not-regular-file": "unreadable",
  "unsupported-type": "unsupported-type",
  "too-large": "too-large",
  binary: "binary",
  unreadable: "unreadable",
};

const VERDICT_KEYS: readonly Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"];

function zeroCounts(): Record<Verdict, number> {
  return Object.fromEntries(VERDICT_KEYS.map((v) => [v, 0])) as Record<Verdict, number>;
}

/** Maps a core containment or Git error to a tool error with a fixed message. */
function mapRepoError(err: unknown): unknown {
  if (!(err instanceof RepoError)) return err;
  switch (err.code) {
    case "INVALID_PATH":
      return new ToolError("INVALID_ARGUMENT", `path: ${err.message.replace(/^invalid path: /, "")}`);
    case "OUTSIDE_ROOT":
    case "SYMLINK":
      return new ToolError(
        "PATH_OUTSIDE_WORKSPACE",
        "path is outside the workspace root or goes through a symbolic link or junction",
      );
    case "NOT_FOUND":
      return new ToolError("PATH_NOT_FOUND", "path does not exist in the workspace");
    case "NOT_A_REPO":
      return new ToolError("NOT_A_GIT_REPO", "changed_since needs the workspace root to be inside a Git work tree");
    case "BAD_REF":
    case "MISSING_COMMIT":
      return new ToolError("UNKNOWN_REF", "changed_since does not resolve to a commit in this repository");
    default:
      return new ToolError("INTERNAL", "git failed");
  }
}

async function mapped<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw mapRepoError(err);
  }
}

function emptyResult(rel: string, changedSince: string | undefined, skippedFiles: ScanPathOutput["skippedFiles"]): ScanPathOutput {
  return {
    path: sanitizePath(rel),
    ...(changedSince !== undefined ? { changedSince } : {}),
    filesScanned: 0,
    uniqueUrls: 0,
    counts: zeroCounts(),
    skippedSeanceCount: 0,
    skippedFiles,
    findings: [],
    truncated: false,
    omittedFindings: 0,
    droppedUrls: 0,
  };
}

export async function scanPath(rawArgs: unknown, ctx: ToolContext, signal: AbortSignal): Promise<ScanPathOutput> {
  const args = validateArgs("scan_path", rawArgs);
  return ctx.busy.run(async () => {
    const roots = await ctx.roots.get(signal);
    const target: ResolvedTarget = await mapped(resolveTarget(roots, args.path));
    const config = await loadWorkspaceConfig(target.root);

    const git = ctx.createGit(target.root);
    // A failing git is reported as such for changed_since; without it the scan falls back to a directory walk.
    const status = await workTreeStatus(git);
    const gitAvailable = status.kind === "inside";
    if (args.changedSince !== undefined && status.kind === "git-failed") {
      throw mapRepoError(new RepoError(status.message, "GIT_FAILED"));
    }
    if (args.changedSince !== undefined && !gitAvailable) throw mapRepoError(new RepoError("not a repo", "NOT_A_REPO"));

    const skippedFiles: Partial<Record<SkipReason, number>> = {};
    const skip = (reason: CoreSkipReason): void => {
      const r = SKIP_MAP[reason];
      skippedFiles[r] = (skippedFiles[r] ?? 0) + 1;
    };

    let files: string[];
    if (target.kind === "file" && !matchesAny(target.rel, MCP_INCLUDE)) {
      skip("unsupported-type");
      files = [];
    } else {
      files = await mapped(
        selectFiles(target.root, [target.rel], { include: MCP_INCLUDE, exclude: [] }, gitAvailable ? git : null, {
          maxBytes: MAX_FILE_BYTES,
          onSkip: (_p, reason) => skip(reason),
        }),
      );
    }
    if (files.length > MAX_SCAN_FILES) {
      throw new ToolError(
        "LIMIT_EXCEEDED",
        `the selection has ${files.length} files (limit ${MAX_SCAN_FILES}); unique URLs were not counted (limit ${MAX_SCAN_URLS}). Scan a smaller directory.`,
      );
    }

    let lineFilter: Set<string> | undefined;
    if (args.changedSince !== undefined) {
      const sha = await mapped(resolveCommit(git, args.changedSince));
      lineFilter = await mapped(changedLines(git, sha, "worktree", { paths: [target.rel], signal }));
      if (lineFilter.size === 0) return emptyResult(target.rel, args.changedSince, skippedFiles);
    }

    // One contained read per file; the URL count runs no Git and no network.
    const contents = new Map<string, Buffer>();
    const unique = new Set<string>();
    for (const rel of files) {
      if (signal.aborted) break;
      const read = await readContained(target.root, rel, { maxBytes: MAX_FILE_BYTES });
      if (read.status === "skipped") {
        skip(read.reason);
        continue;
      }
      const occurrences = await extractUrls(read.content, rel, nullBlameProvider, config);
      for (const o of occurrences) {
        if (lineFilter === undefined || lineFilter.has(`${o.file}:${o.line}`)) unique.add(o.canonicalUrl);
      }
      contents.set(path.resolve(target.root, rel), read.content);
    }
    if (unique.size > MAX_SCAN_URLS) {
      throw new ToolError(
        "LIMIT_EXCEEDED",
        `the selection has ${contents.size} files and ${unique.size} unique URLs (limits ${MAX_SCAN_FILES} files, ${MAX_SCAN_URLS} unique URLs). Scan a smaller directory or use changed_since.`,
      );
    }

    const readFile = async (abs: string): Promise<Buffer> => {
      const content = contents.get(path.resolve(abs));
      if (content === undefined) throw new Error("file was not selected");
      return content;
    };
    const result = await ctx.core.scan(
      [...contents.keys()],
      config,
      ctx.scanPorts(gitAvailable ? git : null),
      { ...ctx.shared.forCall(signal), rootDir: target.root, readFile, maxUrls: MAX_SCAN_URLS },
      lineFilter,
    );
    return fitScanPath(toOutput(target.rel, args.changedSince, contents.size, skippedFiles, result.findings, result.skippedSeanceCount));
  });
}

function toOutput(
  rel: string,
  changedSince: string | undefined,
  filesScanned: number,
  skippedFiles: ScanPathOutput["skippedFiles"],
  all: readonly Finding[],
  skippedSeanceCount: number,
): ScanPathOutput {
  const counts = zeroCounts();
  const urls = new Set<string>();
  for (const f of all) {
    counts[f.verdict]++;
    urls.add(f.canonicalUrl);
  }
  const drops = new DropCounter();
  const listed: ScanFindingReport[] = [];
  for (const f of all.filter((x) => x.verdict !== "alive").sort(compareScanFindings)) {
    const report = toScanFindingReport(f, drops);
    if (report !== null) listed.push(report);
  }
  return {
    path: sanitizePath(rel),
    ...(changedSince !== undefined ? { changedSince } : {}),
    filesScanned,
    uniqueUrls: urls.size,
    counts,
    skippedSeanceCount,
    skippedFiles,
    findings: listed.slice(0, MAX_FINDINGS),
    truncated: false,
    omittedFindings: Math.max(0, listed.length - MAX_FINDINGS),
    droppedUrls: drops.count,
  };
}
