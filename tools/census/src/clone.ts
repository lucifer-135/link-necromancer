/**
 * Shallow, credential-free clone of one public repository (R11.2, R11.3).
 *
 * git runs through `execFile` with `shell: false`, a time limit, a size
 * limit, an empty global config, an empty template directory (so no hook is
 * installed), no system config, no prompts, no LFS smudge and an environment
 * built from an allowlist, so no token reaches git. Only the HTTPS protocol is
 * allowed; tests pass a `file://` base, which alone enables the file protocol.
 *
 * git is started by the absolute path `findGitOnPath` returns, never by the
 * bare name: on Windows a bare name is also looked up in the current folder.
 */

import { execFile as nodeExecFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { findGitOnPath } from "@link-necromancer/core/node";
import { isValidSlug } from "./input.js";

export const DEFAULT_BASE = "https://github.com/";
export const CLONE_TIMEOUT_MS = 600_000;
/** Largest clone kept on disk; a bigger one is killed and removed. */
export const MAX_CLONE_BYTES = 1024 * 1024 * 1024;
const SIZE_POLL_MS = 2_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Environment variables copied from the parent process; nothing else is. */
const ENV_ALLOWLIST = new Set(["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"]);

export interface ExecFileOptionsLike {
  shell: false;
  timeout: number;
  env: Record<string, string>;
  windowsHide: boolean;
  maxBuffer: number;
  killSignal: "SIGKILL";
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsLike,
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => { kill(): boolean };

export type CloneErrorKind = "exit" | "timeout" | "size" | "no-git" | "aborted";

const CLONE_MESSAGES: Record<CloneErrorKind, string> = {
  exit: "git clone failed",
  timeout: "clone timed out",
  size: "clone exceeded the size limit",
  "no-git": "git was not found on PATH",
  aborted: "clone stopped",
};

/** A failed clone. The message never names the repository or quotes git output. */
export class CloneError extends Error {
  readonly kind: CloneErrorKind;

  constructor(kind: CloneErrorKind) {
    super(CLONE_MESSAGES[kind]);
    this.name = "CloneError";
    this.kind = kind;
  }

  /** The `RepoResult.failure` value for this error. */
  get failure(): "clone" | "timeout" {
    return this.kind === "timeout" ? "timeout" : "clone";
  }
}

export interface CloneOptions {
  /** Defaults to `https://github.com/`. Tests pass a `file://` URL ending in `/`. */
  base?: string;
  execFile?: ExecFileFn;
  /** Source of the allowlisted variables; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
  maxBytes?: number;
  sizePollMs?: number;
  dirSize?: (dir: string) => Promise<number>;
  /**
   * Absolute path of git. Defaults to `findGitOnPath`, skipping PATH entries
   * inside the current folder or the clone's parent folder; null means none.
   */
  gitPath?: string | null;
  /** Aborting kills git and removes the partial clone. */
  signal?: AbortSignal;
}

function checkBase(base: string): "https" | "file" {
  if (!base.endsWith("/")) throw new TypeError("clone base must end with '/'");
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new TypeError("clone base is not a URL");
  }
  if (url.protocol === "https:") return "https";
  if (url.protocol === "file:") return "file";
  throw new TypeError("clone base must be https: or file:");
}

/** The git arguments for one clone. The URL is built from the validated slug only. */
export function cloneArgs(slug: string, dest: string, base: string = DEFAULT_BASE): string[] {
  if (!isValidSlug(slug)) throw new TypeError("invalid repository slug");
  const scheme = checkBase(base);
  return [
    "-c", "credential.helper=",
    "-c", "core.symlinks=false",
    // Windows refuses paths over 260 characters without this; other systems ignore it.
    "-c", "core.longpaths=true",
    "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always",
    ...(scheme === "file" ? ["-c", "protocol.file.allow=always"] : []),
    "clone", "--depth=1", "--single-branch", "--no-tags", "--no-recurse-submodules",
    "--filter=blob:limit=1m",
    "--",
    `${base}${slug}.git`,
    dest,
  ];
}

/** The environment git runs with: allowlisted process variables plus fixed git settings. */
export function cloneEnv(
  configFile: string,
  templateDir: string,
  home: string,
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && ENV_ALLOWLIST.has(key.toUpperCase())) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: configFile,
    GIT_TEMPLATE_DIR: templateDir,
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
  };
}

/** Total bytes of regular files under `dir`, without following symlinks. */
export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) {
        try {
          total += (await lstat(path)).size;
        } catch {
          // Removed while measuring.
        }
      }
    }
  }
  return total;
}

const defaultExecFile: ExecFileFn = (file, args, options, callback) =>
  nodeExecFile(file, [...args], options, (error, stdout, stderr) =>
    callback(error, String(stdout), String(stderr)),
  );

function isKilled(error: Error): boolean {
  const e = error as Error & { killed?: unknown; signal?: unknown };
  return e.killed === true || (typeof e.signal === "string" && e.signal !== "");
}

/**
 * The git program to start: the given path, or the first git on PATH that
 * is not inside the current folder or the folder the clone goes into. A
 * relative or missing path gives null.
 */
function gitProgram(option: string | null | undefined, dest: string): string | null {
  const file = option === undefined ? findGitOnPath({ cwd: [process.cwd(), dirname(dest)] }) : option;
  return file !== null && isAbsolute(file) ? file : null;
}

/**
 * Clone `slug` into `dest`, which must not exist. On any failure `dest` is
 * removed and a `CloneError` is thrown.
 */
export async function cloneRepo(slug: string, dest: string, options: CloneOptions = {}): Promise<void> {
  const args = cloneArgs(slug, dest, options.base ?? DEFAULT_BASE);
  if (existsSync(dest)) throw new Error("clone destination already exists");
  const signal = options.signal;
  if (signal?.aborted) throw new CloneError("aborted");
  const git = gitProgram(options.gitPath, dest);
  if (git === null) throw new CloneError("no-git");
  const exec = options.execFile ?? defaultExecFile;
  const timeout = options.timeoutMs ?? CLONE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_CLONE_BYTES;
  const measure = options.dirSize ?? dirSize;

  const scratch = await mkdtemp(join(tmpdir(), "census-git-"));
  try {
    const configFile = join(scratch, "gitconfig");
    const templateDir = join(scratch, "templates");
    await writeFile(configFile, "");
    await mkdir(templateDir);
    await mkdir(dirname(dest), { recursive: true });
    const env = cloneEnv(configFile, templateDir, scratch, options.env ?? process.env);

    let tooBig = false;
    let aborted = false;
    const outcome = await new Promise<Error | null>((resolve) => {
      let polling = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      let onAbort: (() => void) | undefined;
      const child = exec(
        git,
        args,
        { shell: false, timeout, env, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, killSignal: "SIGKILL" },
        (error) => {
          if (timer !== undefined) clearInterval(timer);
          if (onAbort) signal?.removeEventListener("abort", onAbort);
          resolve(error);
        },
      );
      onAbort = () => {
        aborted = true;
        child.kill();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setInterval(() => {
        if (polling || tooBig) return;
        polling = true;
        measure(dest)
          .then((size) => {
            if (size > maxBytes && !tooBig) {
              tooBig = true;
              child.kill();
            }
          })
          .catch(() => undefined)
          .finally(() => {
            polling = false;
          });
      }, options.sizePollMs ?? SIZE_POLL_MS);
    });

    let failure: CloneErrorKind | undefined;
    if (aborted) failure = "aborted";
    else if (tooBig) failure = "size";
    else if (outcome) failure = isKilled(outcome) ? "timeout" : "exit";
    else if ((await measure(dest)) > maxBytes) failure = "size";

    if (failure) {
      await rm(dest, { recursive: true, force: true });
      throw new CloneError(failure);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
