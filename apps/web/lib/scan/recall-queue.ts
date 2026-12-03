/**
 * Which findings get a recall, in what order, and which one runs next
 * (Requirements 7.1–7.3). Recalls run one at a time per scan.
 */

import { runsCode, type Finding } from "@link-necromancer/core/pure";
import type { PlanTarget } from "../api-types";
import { LIMITS } from "../config";
import type { Entry } from "./state";

/** Both sides only when the page answers 200; otherwise the then side alone. */
export function recallMode(f: Finding): "both" | "then" {
  return f.evidence.httpStatus === 200 ? "both" : "then";
}

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Up to `budget` eligible keys (target has `linkedAt`, recall never ran),
 * ordered by runs-code, re-registration signal, oldest `linkedAt`, then key.
 */
export function pickRecalls(entries: Map<string, Entry>, targets: PlanTarget[], budget: number = LIMITS.recallAuto): string[] {
  const eligible: { key: string; runs: boolean; rereg: boolean; linkedAt: string }[] = [];
  for (const t of targets) {
    const e = entries.get(t.key);
    if (t.linkedAt === undefined || !e || e.recall.status !== "none") continue;
    eligible.push({ key: t.key, runs: runsCode(e.finding), rereg: e.finding.reRegistrationSignal, linkedAt: t.linkedAt });
  }
  eligible.sort(
    (a, b) =>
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
