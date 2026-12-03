/**
 * Aligns the then text and the now text into marked runs: the then side gets
 * `same` and `removed` runs, the now side `same` and `added` runs.
 */

import { diffWordsWithSpace } from "diff";
import { LIMITS } from "../config";

export type Run = { text: string; change: "same" | "removed" | "added" };
export type Alignment =
  { status: "aligned"; then: Run[]; now: Run[] } | { status: "too-different" };

/** Most edits (in tokens) the diff may make before giving up; large rewrites read as "too different". */
export const MAX_EDIT_LENGTH = 10_000;

export interface AlignLimits {
  maxChars: number;
  timeoutMs: number;
  absorbSameWords: number;
  maxEditLength?: number;
}

const DEFAULT_LIMITS: AlignLimits = { ...LIMITS.align, maxEditLength: MAX_EDIT_LENGTH };

// `\S+` with the global flag scans once from left to right: linear time.
function wordCount(s: string): number {
  return s.match(/\S+/g)?.length ?? 0;
}

function pushRun(side: Run[], text: string, change: Run["change"]): void {
  if (text === "") return;
  const last = side[side.length - 1];
  // Changed runs merge with their neighbour; same runs stay one per diff part
  // so both sides keep the same sequence of same runs.
  if (last && last.change === change && change !== "same") last.text += text;
  else side.push({ text, change });
}

export function alignTexts(
  thenText: string,
  nowText: string,
  limits: AlignLimits = DEFAULT_LIMITS,
): Alignment {
  if (thenText.length > limits.maxChars || nowText.length > limits.maxChars)
    return { status: "too-different" };
  const parts = diffWordsWithSpace(thenText, nowText, {
    timeout: limits.timeoutMs,
    maxEditLength: limits.maxEditLength ?? MAX_EDIT_LENGTH,
  });
  if (parts === undefined) return { status: "too-different" };

  const isChange = (k: number) =>
    k >= 0 && k < parts.length && (parts[k].added || parts[k].removed);
  const then: Run[] = [];
  const now: Run[] = [];
  parts.forEach((p, k) => {
    if (p.removed) pushRun(then, p.value, "removed");
    else if (p.added) pushRun(now, p.value, "added");
    else if (isChange(k - 1) && isChange(k + 1) && wordCount(p.value) <= limits.absorbSameWords) {
      // A short same run between two changes joins the change on both sides.
      pushRun(then, p.value, "removed");
      pushRun(now, p.value, "added");
    } else {
      pushRun(then, p.value, "same");
      pushRun(now, p.value, "same");
    }
  });
  return { status: "aligned", then, now };
}
