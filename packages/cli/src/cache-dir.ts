/**
 * Where the CLI keeps its result cache.
 *
 * Cache entries are trusted: a cached "alive" result is reported without a
 * request. So the cache must never come from the scanned repository, where a
 * hostile commit could plant entries. It lives in the user's own cache
 * folder, in a folder named `link-necromancer`:
 *
 *   Windows   %LOCALAPPDATA%\link-necromancer
 *   macOS     ~/Library/Caches/link-necromancer
 *   elsewhere $XDG_CACHE_HOME/link-necromancer, else ~/.cache/link-necromancer
 *
 * Relative locations are ignored, because they would resolve against the
 * working directory, which is the scanned repository. When there is no
 * usable folder, when it would lie inside the scanned repository, or when it
 * cannot be created, the run uses an in-memory cache and says so once.
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { DiskCache, InMemoryCache, type Cache } from "@link-necromancer/core";

export const CACHE_FOLDER_NAME = "link-necromancer";

export interface CacheLocationInput {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** The user's home folder; undefined when it is not known. */
  homedir: string | undefined;
}

function absolute(p: string | undefined): string | undefined {
  return p !== undefined && p !== "" && path.isAbsolute(p) ? p : undefined;
}

/** The user cache folder for this platform, or undefined when there is none. */
export function userCacheDir(input: CacheLocationInput): string | undefined {
  const home = absolute(input.homedir);
  let base: string | undefined;
  if (input.platform === "win32") {
    base = absolute(input.env.LOCALAPPDATA);
  } else if (input.platform === "darwin") {
    base = home === undefined ? undefined : path.join(home, "Library", "Caches");
  } else {
    base = absolute(input.env.XDG_CACHE_HOME) ?? (home === undefined ? undefined : path.join(home, ".cache"));
  }
  return base === undefined ? undefined : path.join(path.resolve(base), CACHE_FOLDER_NAME);
}

/** True when `dir` is `root` or lies under it. Case-insensitive where the file system usually is. */
function isInside(root: string, dir: string, platform: NodeJS.Platform): boolean {
  const fold = (p: string): string => (platform === "win32" || platform === "darwin" ? p.toLowerCase() : p);
  const rel = path.relative(fold(root), fold(dir));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function realpathOr(p: string): Promise<string> {
  try {
    return await fsp.realpath(p);
  } catch {
    return path.resolve(p);
  }
}

const IN_MEMORY = "results are cached in memory for this run only";

function where(platform: NodeJS.Platform): string {
  if (platform === "win32") return "LOCALAPPDATA is not set to an absolute path";
  if (platform === "darwin") return "the home folder is not known";
  return "neither XDG_CACHE_HOME nor the home folder is set to an absolute path";
}

/**
 * The run's result cache: a DiskCache in the user cache folder, or an
 * InMemoryCache (after one `notice`) when that folder cannot be used.
 * Never a folder inside `root`, the scanned repository.
 */
export async function openResultCache(
  root: string,
  input: CacheLocationInput,
  notice: (msg: string) => void,
): Promise<Cache> {
  const memory = (why: string): Cache => {
    notice(`necro: notice: ${why}; ${IN_MEMORY}.`);
    return new InMemoryCache();
  };
  const dir = userCacheDir(input);
  if (dir === undefined) return memory(`no user cache folder was found (${where(input.platform)})`);

  const realRoot = await realpathOr(root);
  const inside = `the user cache folder ${dir} is inside the scanned repository`;
  // Checked before creating anything, so no folder is made inside the repository.
  if (isInside(realRoot, dir, input.platform)) return memory(inside);
  try {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return memory(`the user cache folder ${dir} could not be created${code !== undefined ? ` (${code})` : ""}`);
  }
  // Checked again after symbolic links are resolved.
  const realDir = await realpathOr(dir);
  if (isInside(realRoot, realDir, input.platform)) return memory(inside);
  return new DiskCache(realDir);
}
