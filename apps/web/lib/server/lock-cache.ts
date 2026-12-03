/**
 * Reading `links.lock` at a pinned commit, and a small per-scan cache of the
 * result for the recall route.
 *
 * The lock comes from the scanned repository and is hostile input: it is read
 * with the 2 MB cap, validated by the core validator and used only as data.
 * Any problem gives `null`, so a lock the plan marked invalid yields nothing
 * here either: the same bytes at the same commit fail the same checks.
 */

import { parseLock, type LockFile } from "@link-necromancer/core/pure";
import { LIMITS } from "../config";
import type { RawRef } from "../ports/raw";

/** The lock is read only from the repository root. */
export const LOCK_PATH = "links.lock";

/** Scans whose lock is kept in memory at once. */
export const LOCK_CACHE_MAX = 50;

export type ReadRepoFile = (ref: RawRef, path: string, maxBytes: number, signal: AbortSignal) => Promise<Buffer>;

/**
 * The validated lock at `ref`, or null when it is missing, too large,
 * unreadable or invalid. Rejects only when `signal` aborted, so a cache does
 * not keep the answer of a cancelled read.
 */
export async function readLockAt(
  readFile: ReadRepoFile,
  ref: RawRef,
  now: number,
  signal: AbortSignal,
): Promise<LockFile | null> {
  try {
    const bytes = await readFile(ref, LOCK_PATH, LIMITS.lockMaxBytes, signal);
    if (bytes.length > LIMITS.lockMaxBytes) return null;
    return parseLock(bytes, new Date(now));
  } catch (err) {
    if (signal.aborted) throw err;
    return null;
  }
}

export interface LockCache {
  /**
   * The lock for scan `sid`, loading it once. Concurrent calls share one
   * load; a load that rejects is not kept and gives null.
   */
  get(sid: string, load: () => Promise<LockFile | null>): Promise<LockFile | null>;
  size(): number;
}

export function createLockCache(max = LOCK_CACHE_MAX): LockCache {
  const entries = new Map<string, Promise<LockFile | null>>();
  return {
    async get(sid, load) {
      const cached = entries.get(sid);
      if (cached !== undefined) return cached;
      const pending = load();
      entries.set(sid, pending);
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      try {
        return await pending;
      } catch {
        if (entries.get(sid) === pending) entries.delete(sid);
        return null;
      }
    },
    size: () => entries.size,
  };
}

/** One cache per server instance; the recall route uses it by default. */
export const sharedLockCache: LockCache = createLockCache();
