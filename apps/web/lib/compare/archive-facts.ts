/**
 * Whether the screen may say "No record that this page ever existed."
 * (Requirement 8.5). Only proof produces the sentence: a dead verdict plus
 * either the core archive-history flag or a successful Wayback query that
 * returned no capture. A failed or rate-limited query never does.
 */

import type { Finding } from "@link-necromancer/core/pure";
import type { Verdict } from "@link-necromancer/core/pure";
import type { ArchiveFacts } from "../api-types";

const DEAD: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie"]);

export function isDeadVerdict(verdict: Verdict): boolean {
  return DEAD.has(verdict);
}

/**
 * @param archive  The recall's newest-capture facts; undefined when no recall ran.
 * @param coreFlag Core's own answer (`coreNoRecord`); when present it wins over
 *                 an empty web query, but never over a failed query or a capture.
 */
export function noArchiveRecord(f: Finding, archive: ArchiveFacts | undefined, coreFlag?: boolean): boolean {
  if (!isDeadVerdict(f.verdict)) return false;
  if (archive?.status === "unavailable") return false;
  if (archive?.status === "ok" && archive.newest !== undefined) return false;
  if (coreFlag !== undefined) return coreFlag;
  return archive?.status === "ok";
}
