/**
 * Keeps every tool payload within the Response_Budget (requirements R9.1-R9.3).
 *
 * Static caps (100 findings, 5 occurrences, 5 alternatives, 10 hops) are
 * applied by the mappers before this pass. Here, while the serialized payload
 * is over 24,576 bytes, reductions run in this order, each repeated until it
 * no longer changes anything or the payload fits:
 *
 *   1. every tool: keep only the first and last redirect hop;
 *   2. scan_path: one occurrence per finding, then drop findings from the end;
 *      resurrect_link: drop alternatives from the end;
 *      seance: halve the short diff on a line boundary.
 *
 * If the payload still does not fit, it is replaced by its counts-only form.
 * Every reduction sets `truncated: true`.
 */

export const RESPONSE_BUDGET = 24_576;

/**
 * A reduction: changes the payload in place and returns whether it changed
 * anything. `excess` is how many bytes the payload is over the budget; a step
 * may use it to remove several items at once.
 */
export type BudgetStep<T> = (payload: T, excess: number) => boolean;

/** UTF-8 size of the JSON serialization. */
export function byteSize(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

/**
 * Applies `steps` in order to a copy of `payload` until it fits in `budget`
 * bytes, then falls back to `countsOnly`. The input is not modified.
 */
export function fitToBudget<T extends { truncated?: boolean }>(
  payload: T,
  steps: ReadonlyArray<BudgetStep<T>>,
  countsOnly: (payload: T) => T,
  budget: number = RESPONSE_BUDGET,
): T {
  if (byteSize(payload) <= budget) return payload;
  const p = structuredClone(payload);
  for (const step of steps) {
    let size = byteSize(p);
    while (size > budget && step(p, size - budget)) {
      p.truncated = true;
      size = byteSize(p);
    }
    if (size <= budget) return p;
  }
  const reduced = countsOnly(p);
  reduced.truncated = true;
  return reduced;
}

// The shapes the tool payloads must have; output/types.ts satisfies them.

interface Hop {
  url: string;
  status: number;
}

interface LinkShape {
  link: { evidence: { redirectChain?: Hop[] } };
  truncated?: boolean;
}

export type CheckLinkShape = LinkShape;

export interface ResurrectLinkShape extends LinkShape {
  alternatives: unknown[];
}

export interface SeanceShape extends LinkShape {
  diff?: { text: string; truncated: boolean };
  truncated: boolean;
}

export interface ScanPathShape {
  findings: Array<{ occurrences: unknown[] }>;
  truncated: boolean;
  omittedFindings: number;
}

function firstAndLastHop(p: LinkShape): boolean {
  const chain = p.link.evidence.redirectChain;
  if (chain === undefined || chain.length <= 2) return false;
  p.link.evidence.redirectChain = [chain[0], chain[chain.length - 1]];
  return true;
}

function dropChain(p: LinkShape): void {
  delete p.link.evidence.redirectChain;
}

function dropDiff(p: SeanceShape): void {
  delete p.diff;
}

function dropAlternatives(p: ResurrectLinkShape): void {
  p.alternatives.length = 0;
}

function dropFindings(p: ScanPathShape): void {
  p.omittedFindings += p.findings.length;
  p.findings.length = 0;
}
function oneOccurrence(p: ScanPathShape): boolean {
  let changed = false;
  for (const f of p.findings) {
    if (f.occurrences.length > 1) {
      f.occurrences = f.occurrences.slice(0, 1);
      changed = true;
    }
  }
  return changed;
}

/**
 * Drops findings from the end until at least `excess` bytes are gone. Sizes
 * are measured once per call, so the pass stays linear in the payload size.
 */
function dropLastFindings(p: ScanPathShape, excess: number): boolean {
  if (p.findings.length === 0) return false;
  let removed = 0;
  while (p.findings.length > 0 && removed < excess) {
    const last = p.findings.pop();
    // The finding's JSON plus the comma before it.
    removed += byteSize(last) + 1;
    p.omittedFindings++;
  }
  return true;
}

function dropLastAlternative(p: ResurrectLinkShape): boolean {
  return p.alternatives.pop() !== undefined;
}

/** Keeps the first half of the lines, or of the code points for a single line. */
function halveDiff(p: SeanceShape): boolean {
  const diff = p.diff;
  if (diff === undefined || diff.text === "") return false;
  const lines = diff.text.split("\n");
  if (lines.length > 1) {
    diff.text = lines.slice(0, Math.floor(lines.length / 2)).join("\n");
  } else {
    const chars = Array.from(diff.text);
    diff.text = chars.slice(0, Math.floor(chars.length / 2)).join("");
  }
  diff.truncated = true;
  return true;
}

export function fitCheckLink<T extends CheckLinkShape>(payload: T): T {
  return fitToBudget<T>(payload, [firstAndLastHop], (p) => {
    dropChain(p);
    return p;
  });
}

export function fitResurrectLink<T extends ResurrectLinkShape>(payload: T): T {
  return fitToBudget<T>(payload, [firstAndLastHop, dropLastAlternative], (p) => {
    dropChain(p);
    dropAlternatives(p);
    return p;
  });
}

export function fitSeance<T extends SeanceShape>(payload: T): T {
  return fitToBudget<T>(payload, [firstAndLastHop, halveDiff], (p) => {
    dropChain(p);
    dropDiff(p);
    return p;
  });
}

export function fitScanPath<T extends ScanPathShape>(payload: T): T {
  return fitToBudget<T>(payload, [oneOccurrence, dropLastFindings], (p) => {
    dropFindings(p);
    return p;
  });
}
