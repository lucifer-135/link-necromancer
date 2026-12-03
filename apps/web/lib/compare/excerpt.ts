/**
 * A short excerpt of page text for the landing page: the first `words`
 * words, cut at the end of a word. Marked runs keep their marks; the run in
 * which the cut falls is shortened.
 */

import type { Run } from "./align";

export interface Excerpt {
  runs: Run[];
  /** True when text was left out, so the caller shows an ellipsis. */
  cut: boolean;
}

const WORD = /\S+/g;

export function excerptRuns(runs: readonly Run[], words: number): Excerpt {
  let left = Math.max(0, words);
  const out: Run[] = [];
  // True when the text so far ends inside a word, so a run that starts with a letter continues it.
  let inWord = false;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    let end = -1;
    WORD.lastIndex = 0;
    for (let m = WORD.exec(r.text); m !== null; m = WORD.exec(r.text)) {
      if (!(m.index === 0 && inWord)) {
        if (left === 0) {
          end = m.index;
          break;
        }
        left--;
      }
    }
    if (end === -1) {
      out.push({ text: r.text, change: r.change });
      if (r.text !== "") inWord = /\S$/.test(r.text);
      continue;
    }
    const kept = r.text.slice(0, end).trimEnd();
    if (kept !== "") out.push({ text: kept, change: r.change });
    else trimLast(out);
    return { runs: out, cut: true };
  }
  return { runs: out, cut: false };
}

/** Drops the whitespace a cut left at the end of the earlier runs. */
function trimLast(out: Run[]): void {
  while (out.length > 0) {
    const last = out[out.length - 1];
    const trimmed = last.text.trimEnd();
    if (trimmed !== "") {
      out[out.length - 1] = { text: trimmed, change: last.change };
      return;
    }
    out.pop();
  }
}
