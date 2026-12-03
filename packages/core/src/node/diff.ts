/**
 * Unified diff parsing and changed-line filters for `--changed-since`
 * (CLI), PR mode (Action) and `changed_since` (MCP).
 */

import fs from "node:fs";
import { RepoError } from "./errors.js";
import { checkPathInput, resolveInside } from "./files.js";
import { COMMIT_SHA, type Git } from "./git.js";

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const C_ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

/**
 * Decodes a git C-quoted name (`"..."` with backslash escapes and octal
 * bytes). Input and output are byte strings (one char per byte).
 */
function unquote(s: string): string {
  let out = "";
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (c === '"') return out;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const next = s[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(s.slice(i + 1))?.[0] ?? next;
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      i += oct.length;
    } else {
      out += C_ESCAPES[next] ?? next;
      i++;
    }
  }
  return out;
}

/** The new path named by a `+++ ` header, or null for /dev/null. */
function headerPath(rest: string): string | null {
  let bytes: string;
  if (rest.startsWith('"')) {
    bytes = unquote(rest);
  } else {
    const tab = rest.indexOf("\t");
    bytes = tab >= 0 ? rest.slice(0, tab) : rest;
    if (bytes === "/dev/null") return null;
  }
  if (bytes.startsWith("b/")) bytes = bytes.slice(2);
  return Buffer.from(bytes, "latin1").toString("utf8");
}

/**
 * Added line numbers (new-file coordinates) per new POSIX path.
 * Handles C-quoted paths, renames (new path), /dev/null adds and deletes,
 * binary files and mode-only changes (no lines). Only paths with at least
 * one added line appear in the result.
 */
export function parseUnifiedDiff(patch: Buffer): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const lines = patch.toString("latin1").split("\n");
  let current: string | null = null;
  let remOld = 0;
  let remNew = 0;
  let newLine = 0;

  const record = (n: number): void => {
    if (current === null) return;
    const list = result.get(current);
    if (list) list.push(n);
    else result.set(current, [n]);
  };

  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;

    if (remOld > 0 || remNew > 0) {
      const ch = line[0];
      if (ch === "+") {
        record(newLine++);
        remNew--;
      } else if (ch === "-") {
        remOld--;
      } else if (ch === "\\") {
        // "\ No newline at end of file"
      } else {
        newLine++;
        remOld--;
        remNew--;
      }
      continue;
    }

    if (line.startsWith("diff --git ")) {
      current = null;
    } else if (line.startsWith("+++ ")) {
      current = headerPath(line.slice(4));
    } else if (line.startsWith("@@ ")) {
      const m = HUNK.exec(line);
      if (!m) continue;
      remOld = m[2] === undefined ? 1 : Number(m[2]);
      remNew = m[4] === undefined ? 1 : Number(m[4]);
      newLine = Number(m[3]);
    }
  }
  return result;
}

/** `"file:line"` keys in the form of core `scan()`'s `lineFilter`. */
export function toLineFilter(added: Map<string, number[]>): Set<string> {
  const out = new Set<string>();
  for (const [file, lines] of added) for (const n of lines) out.add(`${file}:${n}`);
  return out;
}

async function countLines(abs: string): Promise<number> {
  let count = 0;
  let size = 0;
  let last = -1;
  for await (const chunk of fs.createReadStream(abs)) {
    const buf = chunk as Buffer;
    if (buf.length === 0) continue;
    for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, i + 1)) count++;
    size += buf.length;
    last = buf[buf.length - 1];
  }
  return size > 0 && last !== 10 ? count + 1 : count;
}

function splitZ(out: Buffer): string[] {
  return out
    .toString("utf8")
    .split("\0")
    .filter((s) => s !== "");
}

function gitFailed(what: string, stderr: string): RepoError {
  return new RepoError(`${what} failed: ${stderr.split(/\r?\n/, 1)[0].slice(0, 300)}`, "GIT_FAILED");
}

export interface ChangedLinesOptions {
  /** Limit to these paths (relative to `git.cwd`); passed after `--`. */
  paths?: readonly string[];
  signal?: AbortSignal;
}

/**
 * Lines added or modified between `baseSha` and `head`, keyed `"file:line"`
 * with POSIX paths relative to `git.cwd`.
 *
 * `head === 'worktree'` compares against the working tree (staged and
 * unstaged) and also adds every line of untracked, not-ignored files.
 * Both SHAs must already be resolved (see `resolveCommit`).
 */
export async function changedLines(
  git: Git,
  baseSha: string,
  head: string | "worktree",
  opts: ChangedLinesOptions = {},
): Promise<Set<string>> {
  if (!COMMIT_SHA.test(baseSha)) throw new RepoError("base must be a resolved commit SHA", "BAD_REF");
  if (head !== "worktree" && !COMMIT_SHA.test(head)) {
    throw new RepoError("head must be 'worktree' or a resolved commit SHA", "BAD_REF");
  }
  const paths = opts.paths ?? [];
  for (const p of paths) checkPathInput(p);
  const runOpts = opts.signal ? { signal: opts.signal } : {};

  const diff = await git.run(
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "-U0",
      "-M",
      "--relative",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--end-of-options",
      baseSha,
      ...(head === "worktree" ? [] : [head]),
      "--",
      ...paths,
    ],
    runOpts,
  );
  if (diff.code !== 0) throw gitFailed("git diff", diff.stderr);
  const keys = toLineFilter(parseUnifiedDiff(diff.stdout));

  if (head === "worktree") {
    const ls = await git.run(["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths], runOpts);
    if (ls.code !== 0) throw gitFailed("git ls-files", ls.stderr);
    for (const rel of splitZ(ls.stdout)) {
      let abs: string;
      try {
        abs = await resolveInside(git.cwd, rel);
        if (!(await fs.promises.lstat(abs)).isFile()) continue;
      } catch {
        continue;
      }
      const n = await countLines(abs);
      for (let i = 1; i <= n; i++) keys.add(`${rel}:${i}`);
    }
  }
  return keys;
}
