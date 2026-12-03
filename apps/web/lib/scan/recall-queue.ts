/**
 * Which findings get a recall, in what order, and which one runs next
 * (Requirements 7.1–7.3). Recalls run in their own lane beside the checks:
 * the selected row first, then the findings where a comparison can change
 * the verdict.
 *
 * Order: zombies and pages with a re-registration signal (a comparison can
 * turn them into vampires), then vampires, then ghosts (a 404 keeps its
 * verdict whatever the archive says), then the rest. While checks run only
 * the first three groups are taken, and ghosts at most 10 times, so places
 * remain for zombies decided later.
 */

import { runsCode, type Finding } from "@link-necromancer/core/pure";
import type { PlanTarget } from "../api-types";
import { LIMITS } from "../config";
import { LEDGER_ORDER } from "./selectors";
import type { Entry } from "./state";

/** Both sides only when the page answers 200; otherwise the then side alone. */
export function recallMode(f: Finding): "both" | "then" {
  return f.evidence.httpStatus === 200 ? "both" : "then";
}

/** 0: zombie or re-registration signal (not a ghost); 1: vampire; 2: ghost; 3: the rest. */
export function recallGroup(f: Finding): 0 | 1 | 2 | 3 {
  if (f.verdict === "ghost") return 2;
  if (f.verdict === "zombie" || f.reRegistrationSignal) return 0;
  return f.verdict === "vampire" ? 1 : 3;
}

/** While checks run: groups 0–2, ghosts only until `ghostsUsed` reaches `LIMITS.recallGhostsWhileChecking`. */
export function acceptWhileChecking(ghostsUsed: number): (e: Entry) => boolean {
  return (e) => {
    const group = recallGroup(e.finding);
    return group < 2 || (group === 2 && ghostsUsed < LIMITS.recallGhostsWhileChecking);
  };
}

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Up to `budget` eligible keys (target has `linkedAt`, recall never ran or is
 * queued, `accept` passes) in recall group order, then ledger verdict order,
 * runs-code, re-registration signal, oldest `linkedAt`, then key.
 */
export function pickRecalls(
  entries: Map<string, Entry>,
  targets: PlanTarget[],
  budget: number = LIMITS.recallAuto,
  accept: (e: Entry) => boolean = () => true,
): string[] {
  const eligible: { key: string; group: number; severity: number; runs: boolean; rereg: boolean; linkedAt: string }[] = [];
  for (const t of targets) {
    const e = entries.get(t.key);
    if (t.linkedAt === undefined || !e || !waiting(e) || !accept(e)) continue;
    eligible.push({
      key: t.key,
      group: recallGroup(e.finding),
      severity: LEDGER_ORDER.indexOf(e.finding.verdict),
      runs: runsCode(e.finding),
      rereg: e.finding.reRegistrationSignal,
      linkedAt: t.linkedAt,
    });
  }
  eligible.sort(
    (a, b) =>
      a.group - b.group ||
      a.severity - b.severity ||
      Number(b.runs) - Number(a.runs) ||
      Number(b.rereg) - Number(a.rereg) ||
      Date.parse(a.linkedAt) - Date.parse(b.linkedAt) ||
      text(a.key, b.key),
  );
  return eligible.slice(0, Math.max(budget, 0)).map((x) => x.key);
}

function waiting(e: Entry | undefined): boolean {
  return e !== undefined && (e.recall.status === "none" || e.recall.status === "queued");
}

/**
 * The next recall: the selected key first when it still needs one (outside
 * the budget), then the queue in order. `eligible` rules out keys that cannot
 * be recalled, such as targets without a link date.
 */
export function nextRecall(
  queue: string[],
  selected: string | undefined,
  entries: Map<string, Entry>,
  eligible: (key: string) => boolean = () => true,
): string | undefined {
  if (selected !== undefined && waiting(entries.get(selected)) && eligible(selected)) return selected;
  return queue.find((k) => waiting(entries.get(k)) && eligible(k));
}
