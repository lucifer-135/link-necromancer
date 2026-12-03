/** One accuracy run: a single checkUrls call over the labelled list. */

import { checkUrls, type CheckTarget, type Ports, type Runtime } from "@link-necromancer/core";
import type { LabelledLink } from "./labels.js";
import { measure, type Measures, type Result } from "./measure.js";

export type GateResult = { ok: true; draft: boolean } | { ok: false; message: string };

/**
 * Decides whether a run may print figures. Unconfirmed entries are refused
 * unless the run is a draft; a draft run marks every figure as draft.
 */
export function gate(entries: readonly LabelledLink[], options: { draft: boolean }): GateResult {
  if (entries.length === 0) return { ok: false, message: "links.json has no entries." };
  const unconfirmed = entries.filter((e) => !e.confirmed).length;
  if (unconfirmed > 0 && !options.draft) {
    return {
      ok: false,
      message:
        `${unconfirmed} of ${entries.length} entries are not confirmed by hand, so no rate is printed. ` +
        "Confirm each entry (set confirmed: true), or run with --draft for figures marked as draft.",
    };
  }
  return { ok: true, draft: options.draft };
}

export type CheckFn = (targets: CheckTarget[], ports: Ports, runtime: Runtime) => Promise<Result[]>;

export interface RunOptions {
  draft: boolean;
  ports: Ports;
  runtime?: Runtime;
  commit: string;
  /** Wall clock for the run date. */
  now?: () => Date;
  /** Monotonic milliseconds for the run time. */
  clock?: () => number;
  /** Replaces core's checkUrls (tests only). */
  check?: CheckFn;
}

export interface AccuracyReport {
  draft: boolean;
  linkCount: number;
  runTimeMs: number;
  /** ISO timestamp of the start of the run. */
  date: string;
  commit: string;
  results: Result[];
  measures: Measures;
}

const coreCheck: CheckFn = (targets, ports, runtime) => checkUrls(targets, {}, ports, runtime);

export async function runAccuracy(entries: readonly LabelledLink[], options: RunOptions): Promise<AccuracyReport> {
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const check = options.check ?? coreCheck;
  const targets: CheckTarget[] = entries.map((entry) =>
    entry.linkedAt !== undefined ? { url: entry.url, linkedAt: new Date(entry.linkedAt) } : { url: entry.url },
  );

  const date = now().toISOString();
  const started = clock();
  const findings = await check(targets, options.ports, options.runtime ?? {});
  const runTimeMs = clock() - started;
  const results: Result[] = findings.map((f) => ({ verdict: f.verdict, reasonCode: f.reasonCode }));

  return {
    draft: options.draft,
    linkCount: entries.length,
    runTimeMs,
    date,
    commit: options.commit,
    results,
    measures: measure(entries, results),
  };
}
