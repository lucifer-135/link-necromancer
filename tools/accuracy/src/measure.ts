/** Accuracy figures from a labelled list and the verdicts checkUrls returned for it. */

import { VERDICT_PRECEDENCE, type Finding, type ReasonCode, type Verdict } from "@link-necromancer/core";
import type { LabelledLink } from "./labels.js";

/** The part of a Finding the figures need. */
export type Result = Pick<Finding, "verdict" | "reasonCode">;

export interface VerdictShare {
  verdict: Verdict;
  /** Results with this verdict. */
  results: number;
  /** Of those, results whose label is the same verdict. */
  matched: number;
  /** matched / results; null when no result had this verdict. */
  share: number | null;
}

export interface Mismatch {
  url: string;
  expected: Verdict;
  got: Verdict;
  reasonCode: ReasonCode;
}

export interface Measures {
  total: number;
  aliveLabelled: number;
  /** Entries labelled alive that came back ghost, zombie or vampire. */
  falseDead: number;
  /** falseDead / aliveLabelled; null when no entry is labelled alive. */
  falseDeadRate: number | null;
  /** One row per verdict, in precedence order. */
  perVerdict: VerdictShare[];
  mismatches: Mismatch[];
}

const DEAD: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie"]);

/** `results[i]` is the result for `entries[i]`. */
export function measure(entries: readonly LabelledLink[], results: readonly Result[]): Measures {
  if (entries.length !== results.length) {
    throw new Error(`measure: ${entries.length} entries but ${results.length} results`);
  }
  let aliveLabelled = 0;
  let falseDead = 0;
  const counts = new Map<Verdict, { results: number; matched: number }>(
    VERDICT_PRECEDENCE.map((v) => [v, { results: 0, matched: 0 }]),
  );
  const mismatches: Mismatch[] = [];

  entries.forEach((entry, i) => {
    const result = results[i] as Result;
    if (entry.expected === "alive") {
      aliveLabelled += 1;
      if (DEAD.has(result.verdict)) falseDead += 1;
    }
    const count = counts.get(result.verdict);
    if (count) {
      count.results += 1;
      if (result.verdict === entry.expected) count.matched += 1;
    }
    if (result.verdict !== entry.expected) {
      mismatches.push({ url: entry.url, expected: entry.expected, got: result.verdict, reasonCode: result.reasonCode });
    }
  });

  return {
    total: entries.length,
    aliveLabelled,
    falseDead,
    falseDeadRate: aliveLabelled === 0 ? null : falseDead / aliveLabelled,
    perVerdict: VERDICT_PRECEDENCE.map((verdict) => {
      const { results: n, matched } = counts.get(verdict) ?? { results: 0, matched: 0 };
      return { verdict, results: n, matched, share: n === 0 ? null : matched / n };
    }),
    mismatches,
  };
}
