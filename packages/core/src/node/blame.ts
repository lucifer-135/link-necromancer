/**
 * BlameProvider backed by `git blame --porcelain`.
 *
 * Lines are dated by their commit's `author-time`. Boundary commits (the
 * cut-off of a shallow clone) and the all-zero SHA (uncommitted changes)
 * give `null`, as do untracked files and any git failure.
 *
 * git blame also marks root commits as `boundary` unless `--root` is given.
 * In a full clone the provider passes `--root`, so lines from the first
 * commit are dated. In a shallow clone it does not, because the cut-off
 * commit looks like a root; there every boundary line is null, including
 * lines from a true root commit within the fetched depth.
 */

import type { BlameProvider } from "../ports/blame.js";
import { Semaphore } from "../scheduler/semaphore.js";
import { checkPathInput } from "./files.js";
import type { Git } from "./git.js";

export const BLAME_CONCURRENCY = 4;

const ENTRY_HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/;
const ZERO_SHA = /^0+$/;

interface CommitInfo {
  time: Date | null;
  boundary: boolean;
}

/** Line number -> author time; null for boundary commits and the all-zero SHA. */
export function parseBlamePorcelain(out: Buffer): Map<number, Date | null> {
  const result = new Map<number, Date | null>();
  const commits = new Map<string, CommitInfo>();
  let sha: string | null = null;
  let finalLine = 0;

  for (const raw of out.toString("utf8").split("\n")) {
    if (sha === null) {
      const m = ENTRY_HEADER.exec(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
      if (!m) continue;
      sha = m[1];
      finalLine = Number(m[2]);
      if (!commits.has(sha)) commits.set(sha, { time: null, boundary: false });
      continue;
    }

    const info = commits.get(sha);
    if (raw.startsWith("\t")) {
      const dated = info && !info.boundary && !ZERO_SHA.test(sha) ? info.time : null;
      result.set(finalLine, dated);
      sha = null;
    } else if (info && raw.startsWith("author-time ")) {
      const seconds = Number(raw.slice("author-time ".length).trim());
      info.time = Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
    } else if (info && (raw === "boundary" || raw === "boundary\r")) {
      info.boundary = true;
    }
  }
  return result;
}

function isSafeRelative(file: string): boolean {
  try {
    checkPathInput(file);
  } catch {
    return false;
  }
  if (file === "" || file.startsWith("/") || file.includes("\\") || /^[A-Za-z]:/.test(file)) return false;
  return !file.split("/").some((s) => s === ".." || s === "");
}

/**
 * One `git blame --porcelain --no-textconv [--root] --end-of-options -- <file>` per file, memoised,
 * with at most BLAME_CONCURRENCY running at once. `file` is a POSIX path
 * relative to `git.cwd`; it always comes after `--`. `--end-of-options` is
 * required too: without it git blame misreads a path such as `-n.md` after
 * `--` as a revision.
 */
export function createGitBlameProvider(git: Git): BlameProvider {
  const limit = new Semaphore(BLAME_CONCURRENCY);
  const memo = new Map<string, Promise<Map<number, Date | null>>>();
  let shallow: Promise<boolean> | undefined;

  /** True unless git says the repository is not shallow. */
  async function isShallow(): Promise<boolean> {
    try {
      const r = await git.run(["rev-parse", "--is-shallow-repository"]);
      return !(r.code === 0 && r.stdout.toString("utf8").trim() === "false");
    } catch {
      return true;
    }
  }

  async function blameFile(file: string): Promise<Map<number, Date | null>> {
    shallow ??= isShallow();
    const root = (await shallow) ? [] : ["--root"];
    await limit.acquire();
    try {
      const r = await git.run(["blame", "--porcelain", "--no-textconv", ...root, "--end-of-options", "--", file]);
      return r.code === 0 ? parseBlamePorcelain(r.stdout) : new Map();
    } catch {
      return new Map();
    } finally {
      limit.release();
    }
  }

  return {
    async getLinkedAt(file: string, line: number): Promise<Date | null> {
      if (!isSafeRelative(file)) return null;
      let pending = memo.get(file);
      if (!pending) {
        pending = blameFile(file);
        memo.set(file, pending);
      }
      return (await pending).get(line) ?? null;
    },
  };
}

/** For callers without git (walk mode, tools that check single URLs). */
export const nullBlameProvider: BlameProvider = {
  async getLinkedAt(): Promise<Date | null> {
    return null;
  },
};
