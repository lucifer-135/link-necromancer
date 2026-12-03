/**
 * Hardened git runner.
 *
 * A scanned repository is untrusted input. Git is started with `execFile`, an
 * argument array and `shell: false`. A fixed prefix turns off everything a
 * repository's config could use to start another program or reach the
 * network: pager, fsmonitor, hooks and every transport. Callers add
 * `--no-ext-diff` and `--no-textconv` to diff and blame, put
 * `--end-of-options` before refs and `--` before paths, and read path lists
 * with `-z`. `--literal-pathspecs` stops `*`, `:` and `!` in file names from
 * acting as pathspec magic.
 *
 * Git is started by an absolute path, never by the bare name: on Windows the
 * process lookup searches the child's cwd (the untrusted repository) before
 * PATH, so a planted `git.exe` would run. `findGitOnPath` walks PATH itself
 * once per process.
 */

import { execFile as nodeExecFile, type ExecFileOptionsWithBufferEncoding } from "node:child_process";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { devNull } from "node:os";
import path from "node:path";
import { Semaphore } from "../scheduler/semaphore.js";
import { RepoError } from "./errors.js";

export const GIT_PREFIX: readonly string[] = Object.freeze([
  "--no-pager",
  "--literal-pathspecs",
  "-c",
  "core.quotePath=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${devNull}`,
  "-c",
  "protocol.allow=never",
]);

/** Per-call limits (mcp-and-power R7.4; the stricter of the two specs). */
export const GIT_TIMEOUT_MS = 30_000;
export const GIT_MAX_BUFFER = 16 * 1024 * 1024;
/** Most git processes running at once, across every Git instance in the process. */
export const GIT_MAX_PROCESSES = 4;

/** Variables removed from the child environment (compared case-insensitively). */
const REMOVED_ENV = new Set([
  "GIT_EXTERNAL_DIFF",
  "GIT_PAGER",
  "PAGER",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_EDITOR",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "INPUT_TOKEN",
]);

const ADDED_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
};

export type ExecFileCallback = (error: Error | null, stdout: Buffer, stderr: Buffer) => void;

/** The `execFile` overload used here; tests inject a spy with this shape. */
export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithBufferEncoding,
  callback: ExecFileCallback,
) => unknown;

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface GitRunOptions {
  signal?: AbortSignal;
}

export interface Git {
  readonly cwd: string;
  run(args: readonly string[], options?: GitRunOptions): Promise<GitResult>;
}

export interface CreateGitOptions {
  execFile?: ExecFileLike;
  /** Base environment; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * Absolute path of the git program, or null when none was found. Defaults
   * to `findGitOnPath()` for this process, computed once.
   */
  gitPath?: string | null;
}

export interface FindGitOptions {
  /** PATH value to walk; defaults to `process.env.PATH`. */
  path?: string | undefined;
  /**
   * Directories inside this one (or inside any of these) are skipped;
   * defaults to `process.cwd()`. A file system root skips nothing.
   */
  cwd?: string | readonly string[];
}

const IS_WINDOWS = process.platform === "win32";
const GIT_FILE = IS_WINDOWS ? "git.exe" : "git";
const NOT_FOUND = "git was not found on PATH";

function canonical(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function isGitProgram(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!IS_WINDOWS) accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the PATH entry `dir` lies inside one of `folders`. A folder that
 * is a file system root (`/`, `C:\`, `\\server\share\`) is ignored: every
 * entry lies inside it, so the rule would reject all of PATH. Both arguments
 * are absolute; `p` selects Windows or POSIX path rules.
 */
export function isSkippedPathEntry(
  dir: string,
  folders: readonly string[],
  p: path.PlatformPath = path,
): boolean {
  const target = p.resolve(dir);
  return folders.some((folder) => {
    const root = p.resolve(folder);
    if (p.parse(root).root === root) return false;
    const rel = p.relative(root, target);
    return rel === "" || (!p.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + p.sep));
  });
}

/**
 * Walks PATH for the git program. Empty and relative entries are skipped, as
 * is every entry inside `cwd` unless `cwd` is a file system root. On Windows
 * only `git.exe` is accepted (never `.cmd` or `.bat`, which run through
 * cmd.exe); elsewhere only an executable regular file named `git`. Returns
 * null when no entry qualifies.
 */
export function findGitOnPath(opts: FindGitOptions = {}): string | null {
  const value = "path" in opts ? opts.path : process.env.PATH;
  if (!value) return null;
  const given = opts.cwd ?? process.cwd();
  const folders = (typeof given === "string" ? [given] : given).map(canonical);
  for (const raw of value.split(path.delimiter)) {
    const entry = IS_WINDOWS ? raw.trim().replace(/^"(.*)"$/, "$1") : raw;
    if (entry === "" || !path.isAbsolute(entry)) continue;
    if (IS_WINDOWS && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/?.])/.test(entry)) continue;
    if (isSkippedPathEntry(canonical(entry), folders)) continue;
    const file = path.join(path.normalize(entry), GIT_FILE);
    if (isGitProgram(file)) return file;
  }
  return null;
}

let processGit: string | null | undefined;

/**
 * The git for a run in `cwd`. The PATH walk for the process folder is done
 * once; when its result lies inside `cwd`, PATH is walked again skipping
 * entries inside either folder.
 */
function defaultGitPath(cwd: string): string | null {
  if (processGit === undefined) processGit = findGitOnPath();
  if (processGit === null || !isSkippedPathEntry(canonical(processGit), [canonical(cwd)])) return processGit;
  return findGitOnPath({ cwd: [process.cwd(), cwd] });
}

const processLimit = new Semaphore(GIT_MAX_PROCESSES);

function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (REMOVED_ENV.has(upper) || upper in ADDED_ENV) continue;
    env[key] = value;
  }
  return { ...env, ...ADDED_ENV };
}

interface ChildError extends Error {
  code?: unknown;
  killed?: boolean;
  signal?: unknown;
}

function firstLine(s: string): string {
  return s.split(/\r?\n/, 1)[0].slice(0, 300);
}

export function createGit(cwd: string, opts: CreateGitOptions = {}): Git {
  const exec: ExecFileLike = opts.execFile ?? nodeExecFile;
  const env = childEnv(opts.env ?? process.env);

  /** The program to start, refused when it is relative or lies inside the repository (unless that is a root). */
  function program(): string {
    const file = opts.gitPath === undefined ? defaultGitPath(cwd) : opts.gitPath;
    if (file === null || !path.isAbsolute(file) || isSkippedPathEntry(canonical(file), [canonical(cwd)])) {
      throw new RepoError(NOT_FOUND, "GIT_FAILED");
    }
    return file;
  }

  return {
    cwd,
    async run(args, runOpts = {}): Promise<GitResult> {
      const file = program();
      await processLimit.acquire();
      try {
        return await new Promise<GitResult>((resolve, reject) => {
          const options: ExecFileOptionsWithBufferEncoding = {
            cwd,
            env,
            shell: false,
            encoding: "buffer",
            windowsHide: true,
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: GIT_MAX_BUFFER,
            ...(runOpts.signal ? { signal: runOpts.signal } : {}),
          };
          exec(file, [...GIT_PREFIX, ...args], options, (error, stdout, stderr) => {
            const err = error as ChildError | null;
            const stderrText = stderr.toString("utf8");
            if (err === null) {
              resolve({ code: 0, stdout, stderr: stderrText });
              return;
            }
            if (runOpts.signal?.aborted) {
              reject(runOpts.signal.reason ?? err);
              return;
            }
            if (typeof err.code === "number" && !err.killed) {
              resolve({ code: err.code, stdout, stderr: stderrText });
              return;
            }
            const reason =
              err.code === "ENOENT"
                ? NOT_FOUND
                : err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
                  ? `git output exceeded ${GIT_MAX_BUFFER} bytes`
                  : err.killed || err.signal
                    ? `git was stopped after ${GIT_TIMEOUT_MS} ms`
                    : `git failed: ${firstLine(err.message)}`;
            reject(new RepoError(reason, "GIT_FAILED"));
          });
        });
      } finally {
        processLimit.release();
      }
    },
  };
}

/**
 * Whether the runner's cwd is inside a git work tree, or git itself failed.
 * `git-failed` covers git missing, not starting, timing out, refusing the
 * repository (safe.directory) or not answering `git version`; `message` is
 * a short reason without paths computed from user input.
 */
export type WorkTreeStatus = { kind: "inside" } | { kind: "outside" } | { kind: "git-failed"; message: string };

/**
 * Tells "not a work tree" apart from "git failed". A non-zero rev-parse is
 * read as "outside" only when `git version` still answers, since git's
 * own "not a git repository" message is translated. Never throws.
 */
export async function workTreeStatus(git: Git): Promise<WorkTreeStatus> {
  let r: GitResult;
  try {
    r = await git.run(["rev-parse", "--is-inside-work-tree"]);
  } catch (err) {
    return { kind: "git-failed", message: err instanceof RepoError ? err.message : "git failed" };
  }
  if (r.code === 0) return { kind: r.stdout.toString("utf8").trim() === "true" ? "inside" : "outside" };
  const failed: WorkTreeStatus = { kind: "git-failed", message: `git failed: ${firstLine(r.stderr)}` };
  // The config key in git's hint is not translated.
  if (r.stderr.includes("safe.directory")) return failed;
  try {
    const v = await git.run(["version"]);
    return v.code === 0 ? { kind: "outside" } : failed;
  } catch {
    return failed;
  }
}

/** True when the runner's cwd is inside a git work tree. Never throws; see `workTreeStatus` to tell a git failure apart. */
export async function isWorkTree(git: Git): Promise<boolean> {
  return (await workTreeStatus(git)).kind === "inside";
}

/** Refs accepted from users (mcp-and-power R7.2): no leading `-`, a small character set, at most 200 characters. */
const SAFE_REF = /^[A-Za-z0-9._/@{}~^-]{1,200}$/;
export const COMMIT_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function isSafeRef(ref: string): boolean {
  return SAFE_REF.test(ref) && !ref.startsWith("-");
}

/**
 * Resolves a user-supplied ref to a commit SHA. The ref is checked before git
 * starts; afterwards only the SHA is used.
 *
 * Throws BAD_REF for an unsafe or unknown ref, MISSING_COMMIT for a full SHA
 * that is not in the repository (for example a shallow clone),
 * NOT_A_REPO outside a work tree and GIT_FAILED when git itself fails.
 */
export async function resolveCommit(git: Git, ref: string): Promise<string> {
  if (!isSafeRef(ref)) {
    throw new RepoError("ref must match [A-Za-z0-9._/@{}~^-]{1,200} and must not start with '-'", "BAD_REF");
  }
  const status = await workTreeStatus(git);
  if (status.kind === "git-failed") throw new RepoError(status.message, "GIT_FAILED");
  if (status.kind === "outside") {
    throw new RepoError("not inside a git work tree", "NOT_A_REPO");
  }
  const r = await git.run(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  const sha = r.stdout.toString("utf8").trim();
  if (r.code === 0 && COMMIT_SHA.test(sha)) return sha;
  if (COMMIT_SHA.test(ref.toLowerCase())) {
    throw new RepoError("commit is not in the local repository; fetch more history", "MISSING_COMMIT");
  }
  throw new RepoError("ref does not resolve to a commit", "BAD_REF");
}
