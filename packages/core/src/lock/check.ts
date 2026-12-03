/**
 * Offline check of `links.lock` against the Selection (R4.1–R4.3).
 * Makes no network request and writes nothing.
 */

import { compareCodeUnits } from "./serialize.js";
import type { LockFile, LockProblem } from "./types.js";
import { isCanonical } from "./validate.js";

/**
 * Problems in order: missing URLs (sorted), unused entries (sorted, only when
 * `reportUnused`), then `not-canonical`. A null `lock` means the file is
 * absent, so every Selection URL is missing.
 */
export function checkLock(
  lock: LockFile | null,
  bytes: Uint8Array | null,
  inSelection: ReadonlyMap<string, Array<{ file: string; line: number }>>,
  opts: { reportUnused: boolean },
): LockProblem[] {
  const problems: LockProblem[] = [];
  const selected = [...inSelection.keys()].sort(compareCodeUnits);
  for (const url of selected) {
    if (lock === null || !lock.links.has(url)) {
      const occurrences = (inSelection.get(url) ?? []).map((o) => ({ file: o.file, line: o.line }));
      problems.push({ kind: "missing", canonicalUrl: url, occurrences });
    }
  }
  if (lock === null) return problems;
  if (opts.reportUnused) {
    for (const url of [...lock.links.keys()].sort(compareCodeUnits)) {
      if (!inSelection.has(url)) problems.push({ kind: "unused", canonicalUrl: url });
    }
  }
  if (bytes !== null && !isCanonical(bytes, lock)) problems.push({ kind: "not-canonical" });
  return problems;
}
