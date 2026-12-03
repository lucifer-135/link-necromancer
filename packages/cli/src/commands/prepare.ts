/**
 * The command context (root, git, config, ports, cache, scheduler) and the
 * preparation shared by `scan`, `fix` and `baseline`:
 * config → files → line filter → scan → baseline.
 *
 * The config and every file the CLI reads from the repository go through
 * core's containment checks: regular files inside the root, never through a
 * symbolic link. The config, the baseline and `links.lock` are data only.
 */

import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  LOCK_LIMITS,
  LockError,
  NecroError,
  Scheduler,
  createLockReference,
  parseLock,
  scan,
  type Cache,
  type Finding,
  type LockFile,
  type Ports,
  type Runtime,
  type ScanResult,
} from "@link-necromancer/core";
import {
  BASELINE_PATH,
  CONFIG_FILE_NAME,
  MAX_CONFIG_BYTES,
  RepoError,
  applyBaseline,
  changedLines,
  createGit,
  createNodePorts,
  isWorkTree,
  parseBaseline,
  parseConfigText,
  readContained,
  resolveCommit,
  resolveInside,
  selectFiles,
  type Git,
  type SkipReason,
  type SurfaceConfig,
} from "@link-necromancer/core/node";
import type { FailOn } from "../args.js";
import { openResultCache } from "../cache-dir.js";
import type { CliDeps } from "../main.js";
import { sanitizeTerminal } from "../pretty.js";

export const LOCK_FILE = "links.lock";

export interface CommandContext {
  /** Scan_Root: the canonical form of the working directory. */
  root: string;
  deps: CliDeps;
  ports: Ports;
  cache: Cache;
  git: Git | null;
  /** One scheduler for the whole run, shared by the ports and every core call. */
  scheduler: Scheduler;
  /** The config file (or the defaults), before command-line flags. */
  config: SurfaceConfig;
  now(): Date;
  warn(msg: string): void;
}

export interface Prepared {
  config: SurfaceConfig;
  files: string[];
  result: ScanResult;
  visible: Finding[];
  hiddenOccurrences: number;
}

export interface PrepareOptions {
  paths: string[];
  changedSince?: string;
  seance: boolean;
  failOn?: FailOn;
  baseline: boolean;
}

/** Writes one sanitised diagnostic line to stderr. */
export function writeDiagnostic(stderr: NodeJS.WritableStream, msg: string): void {
  stderr.write(`${sanitizeTerminal(msg)}\n`);
}

/** True when `rel` exists under root (as anything, including a symbolic link). */
async function exists(root: string, rel: string): Promise<boolean> {
  try {
    await lstat(path.join(root, rel));
    return true;
  } catch {
    return false;
  }
}

const SKIP_TEXT: Record<SkipReason, string> = {
  "outside-root": "it resolves outside the scan root",
  symlink: "it is a symbolic link",
  "symlinked-directory": "it is inside a symbolically linked directory",
  "not-regular-file": "it is not a regular file",
  "unsupported-type": "its type is not scanned",
  "too-large": "it is too large",
  binary: "it looks binary",
  unreadable: "it could not be read",
};

/**
 * Reads `rel` when it exists; `undefined` when it does not. A file that
 * exists but is refused (symlink, outside root, too large) is an error.
 */
export async function readRepoFile(
  root: string,
  rel: string,
  maxBytes: number,
  fail: (why: string) => Error,
): Promise<Buffer | undefined> {
  if (!(await exists(root, rel))) return undefined;
  const read = await readContained(root, rel, { maxBytes, rejectBinary: false });
  if (read.status !== "ok") throw fail(SKIP_TEXT[read.reason]);
  return read.content;
}

async function loadConfig(root: string, warn: (msg: string) => void): Promise<SurfaceConfig> {
  const bytes = await readRepoFile(
    root,
    CONFIG_FILE_NAME,
    MAX_CONFIG_BYTES,
    (why) => new NecroError(`${CONFIG_FILE_NAME}: not read because ${why}`, "INVALID_CONFIG"),
  );
  const { config, warnings } = parseConfigText(bytes === undefined ? "{}" : bytes.toString("utf8"), CONFIG_FILE_NAME);
  for (const w of warnings) warn(`necro: warning: ${w}`);
  return config;
}

/** os.homedir(), or undefined when the system cannot name one. */
function userHome(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}

export async function createContext(deps: CliDeps): Promise<CommandContext> {
  const warn = (msg: string): void => writeDiagnostic(deps.stderr, msg);
  let root: string;
  try {
    root = await resolveInside(deps.cwd, ".");
  } catch {
    throw new RepoError("the current directory does not exist", "NOT_FOUND");
  }
  const config = await loadConfig(root, warn);

  let git: Git | null;
  if (deps.git !== undefined) {
    git = deps.git;
  } else {
    const candidate = createGit(root);
    git = (await isWorkTree(candidate)) ? candidate : null;
  }

  const scheduler = new Scheduler({
    globalConcurrency: config.concurrency.global,
    perHostConcurrency: config.concurrency.perHost,
  });
  const token = deps.env.GITHUB_TOKEN;
  const ports =
    deps.ports ??
    createNodePorts({ ...(token !== undefined && token !== "" ? { githubToken: token } : {}), git, scheduler });
  const cache =
    deps.cache ??
    (await openResultCache(
      root,
      { platform: deps.platform ?? process.platform, env: deps.env, homedir: deps.homedir ?? userHome() },
      warn,
    ));
  const now = deps.now ?? (() => new Date());
  return { root, deps, ports, cache, git, scheduler, config, now, warn };
}

/** Config with command-line flags applied over the file's values. */
export function withFlags(config: SurfaceConfig, flags: { seance?: boolean; failOn?: FailOn }): SurfaceConfig {
  return {
    ...config,
    seance: { ...config.seance, ...(flags.seance === false ? { enabled: false } : {}) },
    fix: { ...config.fix },
    concurrency: { ...config.concurrency },
    ...(flags.failOn !== undefined ? { failOn: flags.failOn } : {}),
  };
}

/** Each path argument must exist inside the root; the error names it. */
async function checkPathArgs(root: string, paths: readonly string[]): Promise<void> {
  for (const p of paths) {
    try {
      await resolveInside(root, p);
    } catch (err) {
      if (err instanceof RepoError) throw new RepoError(`${JSON.stringify(p)}: ${err.message}`, err.code);
      throw err;
    }
  }
}

/** Candidate files for `paths` (default `.`), reporting skipped files as warnings. */
export async function selectCandidates(ctx: CommandContext, paths: readonly string[], config: SurfaceConfig): Promise<string[]> {
  await checkPathArgs(ctx.root, paths);
  return selectFiles(ctx.root, paths, { include: config.include, exclude: config.exclude }, ctx.git, {
    onSkip: (file, reason) => {
      // Every file that matches no include glob is reported as unsupported-type; that is not news.
      if (reason === "unsupported-type") return;
      ctx.warn(`necro: skipped ${JSON.stringify(file)}: ${SKIP_TEXT[reason]}`);
    },
  });
}

/** Reads a file to scan through the containment checks; throws when it is refused. */
export function containedReader(root: string): (abs: string) => Promise<Buffer> {
  return async (abs) => {
    const rel = path.relative(root, abs);
    const read = await readContained(root, rel);
    if (read.status !== "ok") throw new RepoError(`${JSON.stringify(rel)} skipped: ${read.reason}`, "INVALID_PATH");
    return read.content;
  };
}

/** Parsed `links.lock`, or null when there is none. Throws LockError for a bad file. */
export async function loadLock(ctx: CommandContext): Promise<{ lock: LockFile | null; bytes: Buffer | null }> {
  const bytes = await readRepoFile(
    ctx.root,
    LOCK_FILE,
    LOCK_LIMITS.maxBytes,
    (why) => new LockError(`not read because ${why}`, "$", why === SKIP_TEXT["too-large"] ? "size" : "file"),
  );
  if (bytes === undefined) return { lock: null, bytes: null };
  return { lock: parseLock(bytes, ctx.now()), bytes };
}

/** Runtime for core calls: the run's cache and scheduler, the root, and the lock reference. */
export async function runtimeFor(ctx: CommandContext): Promise<Runtime> {
  const { lock } = await loadLock(ctx);
  return {
    cache: ctx.cache,
    scheduler: ctx.scheduler,
    rootDir: ctx.root,
    readFile: containedReader(ctx.root),
    ...(lock !== null ? { lockReference: createLockReference(lock) } : {}),
  };
}

async function loadBaseline(root: string): Promise<Set<string> | undefined> {
  const bytes = await readRepoFile(
    root,
    BASELINE_PATH,
    16 * 1024 * 1024,
    (why) => new RepoError(`${BASELINE_PATH} not read because ${why}`, "BAD_BASELINE"),
  );
  if (bytes === undefined) return undefined;
  try {
    return parseBaseline(bytes.toString("utf8"));
  } catch (err) {
    if (err instanceof RepoError) throw new RepoError(`${BASELINE_PATH}: ${err.message}`, err.code);
    throw err;
  }
}

export async function prepare(opts: PrepareOptions, ctx: CommandContext): Promise<Prepared> {
  const config = withFlags(ctx.config, {
    seance: opts.seance,
    ...(opts.failOn !== undefined ? { failOn: opts.failOn } : {}),
  });

  // Everything that can be refused offline is checked before any request.
  const files = await selectCandidates(ctx, opts.paths, config);
  let lineFilter: Set<string> | undefined;
  if (opts.changedSince !== undefined) {
    if (ctx.git === null) throw new RepoError("--changed-since needs a git work tree", "NOT_A_REPO");
    const sha = await resolveCommit(ctx.git, opts.changedSince);
    lineFilter = await changedLines(ctx.git, sha, "worktree");
  }
  const baseline = opts.baseline ? await loadBaseline(ctx.root) : undefined;
  const runtime = await runtimeFor(ctx);

  const result = await scan(files, config, ctx.ports, runtime, lineFilter);
  const { visible, hiddenOccurrences } =
    baseline === undefined ? { visible: result.findings, hiddenOccurrences: 0 } : applyBaseline(result.findings, baseline);
  return { config, files, result, visible, hiddenOccurrences };
}
