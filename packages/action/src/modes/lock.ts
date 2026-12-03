/**
 * `links.lock` in the Action (unbreakable-links R5).
 *
 * In `pr` mode the drift reference is the lock at Base_Commit, so a pull
 * request cannot accept its own drift by editing the lock. The head lock is
 * used only to list changed entries and, with `lock-check`, for the R4.1
 * check. Both are parsed as untrusted data with core `parseLock`.
 */

import {
  LOCK_LIMITS,
  LockError,
  checkLock,
  compareCodeUnits,
  extractUrls,
  lockKeyProblem,
  parseLock,
  serializeLock,
  type BlameProvider,
  type LockEntry,
  type LockFile,
  type LockProblem,
  type NecroConfig,
} from "@link-necromancer/core";
import { readContained, type Git } from "@link-necromancer/core/node";
import { readBlobAt, readWorkspaceFile } from "./shared.js";

export const LOCK_FILE = "links.lock";

function tooLarge(): LockError {
  return new LockError("lock file is larger than 16 MiB", "$", "max-bytes");
}

/** The lock at `baseSha`, or null when that commit has none. Throws LockError when it is invalid. */
export async function readBaseLock(git: Git, baseSha: string, now: Date): Promise<LockFile | null> {
  const r = await readBlobAt(git, baseSha, LOCK_FILE, LOCK_LIMITS.maxBytes);
  if (r.status === "missing") return null;
  if (r.status === "too-large") throw tooLarge();
  return parseLock(r.content, now);
}

/** The lock in the working tree with its bytes, or null when absent. Throws LockError when invalid. */
export async function readHeadLock(workspace: string, now: Date): Promise<{ lock: LockFile; bytes: Buffer } | null> {
  const r = await readWorkspaceFile(workspace, LOCK_FILE, LOCK_LIMITS.maxBytes);
  if (r.status === "missing") return null;
  if (r.status === "too-large") throw tooLarge();
  return { lock: parseLock(r.content, now), bytes: r.content };
}

function entryBytes(key: string, e: LockEntry): string {
  return serializeLock({ lockfileVersion: 1, links: new Map([[key, e]]) });
}

/** Base entries the head lock changes or removes, sorted by code unit. */
export function changedEntries(base: LockFile, head: LockFile | null): string[] {
  const out: string[] = [];
  for (const [key, entry] of base.links) {
    const next = head?.links.get(key);
    if (next === undefined || entryBytes(key, next) !== entryBytes(key, entry)) out.push(key);
  }
  return out.sort(compareCodeUnits);
}

/**
 * Canonical URLs (that can be lock keys) in `files`, with their locations.
 * Statically skipped URLs are not returned by `extractUrls`.
 */
export async function lockSelection(
  workspace: string,
  files: readonly string[],
  config: NecroConfig,
  blame: BlameProvider,
): Promise<Map<string, Array<{ file: string; line: number }>>> {
  const out = new Map<string, Array<{ file: string; line: number }>>();
  for (const file of files) {
    const r = await readContained(workspace, file);
    if (r.status !== "ok") continue;
    for (const o of await extractUrls(r.content, file, blame, config)) {
      if (lockKeyProblem(o.canonicalUrl) !== undefined) continue;
      const list = out.get(o.canonicalUrl) ?? [];
      list.push({ file: o.file, line: o.line });
      out.set(o.canonicalUrl, list);
    }
  }
  return out;
}

/** The R4.1 check of the head lock against the head files; makes no request. */
export async function checkHeadLock(
  workspace: string,
  files: readonly string[],
  config: NecroConfig,
  blame: BlameProvider,
  head: { lock: LockFile; bytes: Buffer } | null,
): Promise<LockProblem[]> {
  const selection = await lockSelection(workspace, files, config, blame);
  return checkLock(head?.lock ?? null, head?.bytes ?? null, selection, { reportUnused: true });
}

/** One plain-text line per problem, for the log and the step summary. */
export function describeLockProblem(p: LockProblem): string {
  switch (p.kind) {
    case "missing": {
      const at = p.occurrences[0];
      return `missing from links.lock: ${p.canonicalUrl}${at ? ` (${at.file}:${at.line})` : ""}`;
    }
    case "unused":
      return `unused links.lock entry: ${p.canonicalUrl}`;
    case "not-canonical":
      return "links.lock is not in canonical form; run `necro lock` to rewrite it";
  }
}
