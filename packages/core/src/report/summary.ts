/**
 * Fixed wording that every report attaches to a finding: the `Runs code`
 * label, the GitHub owner warning, the hijack sentence, the drift source and the missing-history
 * sentence. Values from the scanned repository or the network are passed
 * through unchanged; each formatter escapes them for its own format.
 *
 * Browser-safe: no Node built-ins.
 */

import { NO_HISTORY_SENTENCE } from "../history.js";
import type { Finding } from "../types.js";
import { runsCodeOf } from "./order.js";
import { hijackSentence } from "../seance/hijack.js";

/** `Runs code: pipe-to-shell, git-clone`, or undefined for an ordinary link. */
export function runsCodeLabel(
  finding: Pick<Finding, "runsCode" | "occurrences">,
): string | undefined {
  const kinds = runsCodeOf(finding);
  return kinds.length === 0 ? undefined : `Runs code: ${kinds.join(", ")}`;
}

/** The R8.5 warning for vampire/namespace-available. */
export function namespaceSentence(
  finding: Pick<Finding, "evidence" | "reasonCode">,
): string | undefined {
  const owner = finding.evidence.githubOwner;
  if (finding.reasonCode !== "namespace-available" || owner === undefined) return undefined;
  return `The GitHub owner name \`${owner.name}\` no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified.`;
}

/**
 * The plain sentence for vampire/page-hijacked, naming the spam category and
 * never quoting the page: `The page now shows gambling content that the
 * archived copy did not have.`
 */
export function hijackNote(finding: Pick<Finding, "evidence" | "reasonCode">): string | undefined {
  const hijack = finding.evidence.hijack;
  if (finding.reasonCode !== "page-hijacked" || hijack === undefined) return undefined;
  return hijackSentence(hijack);
}

/** `YYYYMMDDHHmmss` to `YYYY-MM-DD`, or the input when it is not a timestamp. */
function cdxDay(timestamp: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(timestamp);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : timestamp;
}

/**
 * Where the drift was measured (R3.6): `links.lock (recorded <date>)` or
 * `Wayback snapshot <date>`, with the drift value; undefined when no drift
 * was measured.
 */
export function driftSource(finding: Pick<Finding, "evidence">): string | undefined {
  const { reference, seance } = finding.evidence;
  if (seance !== undefined)
    return `drift ${seance.drift.toFixed(2)} against Wayback snapshot ${cdxDay(seance.snapshotTimestamp)}`;
  if (reference !== undefined)
    return `drift ${reference.drift.toFixed(2)} against links.lock (recorded ${reference.recordedAt})`;
  return undefined;
}

/** NO_HISTORY_SENTENCE when the archive answered that it never captured the page. */
export function historySentence(finding: Pick<Finding, "evidence">): string | undefined {
  return finding.evidence.archiveHistory === "never-captured" ? NO_HISTORY_SENTENCE : undefined;
}

/** Every note for a finding, in a fixed order. */
export function findingNotes(finding: Finding): string[] {
  const notes: string[] = [];
  for (const note of [namespaceSentence(finding), hijackNote(finding), driftSource(finding), historySentence(finding)]) {
    if (note !== undefined) notes.push(note);
  }
  return notes;
}
