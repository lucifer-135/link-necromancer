/**
 * Browser scan state and its reducer. Merge rules (design, State):
 * - a live finding replaces a saved one for the same key; a saved one never
 *   replaces a live one; a repeated identical event is a no-op;
 * - fix events may arrive in any order relative to their finding;
 * - a both-sides recall that ran goes through core `applySeance`, and the
 *   earlier verdict is kept when it changes;
 * - until the user selects a row, the selection follows the top ledger row
 *   that is not alive; a Selected event always wins and ends the following.
 */

import { applySeance, type Finding, type FixCandidate, type Verdict } from "@link-necromancer/core/pure";
import type { PlanResponse, RecallResponse } from "../api-types";
import type { Provenance } from "../compare/comparison";
import { WEB_CONFIG } from "../config";
import { decodeOccurrence, findingKey } from "../wire";
import { compareRows, earliestLinkedAt, rowsOf } from "./selectors";

export type RecallState =
  | { status: "none" | "queued" | "running" }
  | { status: "done"; response: RecallResponse; provenance: Provenance }
  | { status: "failed" };

export type FixesState = "pending" | "done" | "timeout";

export interface Entry {
  key: string;
  finding: Finding;
  checkedAt: string;
  provenance: Provenance;
  recall: RecallState;
  fixes: FixesState;
  previousVerdict?: Verdict;
}

export type Phase = "idle" | "planning" | "checking" | "recalling" | "done" | "cancelled" | "error" | "rate-limited";

export type UncheckedReason = "time-limit" | "request-failed";

export type SavedPlan = Omit<PlanResponse, "scanToken" | "expiresAt">;

/** Saved data in the browser's own types (see `lib/scan/demo.ts` for the file). */
export interface SavedData {
  savedAt: string;
  plan: SavedPlan;
  findings: { finding: Finding; checkedAt: string }[];
  recalls: Record<string, RecallResponse>;
}

export interface ScanError {
  code: string;
  message: string;
  retryAfterS?: number;
}

interface FixRecord {
  fixes?: FixCandidate[];
  timeout: boolean;
}

export interface ScanState {
  phase: Phase;
  plan?: PlanResponse;
  /** The plan of the saved result, when saved data is shown. */
  savedPlan?: SavedPlan;
  entries: Map<string, Entry>;
  unchecked: Map<string, UncheckedReason>;
  pending: Set<string>;
  selected?: string;
  autoSelected: boolean;
  /** Who made the current selection: the page once, or the user. */
  selectedBy?: "auto" | "user";
  error?: ScanError;
  savedBanner?: { savedAt: string; commitSha: string };
  /** Fix events by key, kept apart so they can arrive before their finding. */
  fixLog: Map<string, FixRecord>;
  /** True once the automatic recall budget has been handed out. */
  recallPlanned: boolean;
  /** Recalls started from the automatic budget (25 per scan), not counting the user's selections. */
  autoRecalls: number;
  /** Of `autoRecalls`, those that went to ghosts (at most 10 while checks run, `recall-queue.ts`). */
  autoGhostRecalls: number;
}

export type ScanEvent =
  | { type: "plan-started" }
  | { type: "plan-ready"; plan: PlanResponse }
  | { type: "finding"; key: string; finding: Finding; checkedAt: string; provenance: Provenance }
  | { type: "fixes"; key: string; fixes: FixCandidate[] }
  | { type: "fix-timeout"; key: string }
  | { type: "unchecked"; key: string; reason: UncheckedReason }
  | { type: "recall-queued"; keys: string[] }
  | { type: "recall-started"; key: string; auto?: boolean }
  | { type: "recall-done"; key: string; response: RecallResponse; provenance: Provenance }
  | { type: "recall-failed"; key: string }
  | { type: "selected"; key: string }
  | { type: "phase"; phase: "checking" | "recalling" | "done" }
  | { type: "cancelled" }
  | { type: "failed"; error: ScanError }
  | { type: "rate-limited"; error: ScanError }
  | { type: "saved-loaded"; saved: SavedData };

/** Verdicts the server runs `resurrect` for. */
const FIXABLE: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie", "wanderer"]);

export function initialScanState(): ScanState {
  return {
    phase: "idle",
    entries: new Map(),
    unchecked: new Map(),
    pending: new Set(),
    autoSelected: false,
    fixLog: new Map(),
    recallPlanned: false,
    autoRecalls: 0,
    autoGhostRecalls: 0,
  };
}

function planOf(s: ScanState): SavedPlan | undefined {
  return s.plan ?? s.savedPlan;
}

function occurrencesOf(plan: SavedPlan | undefined, key: string): Finding["occurrences"] | undefined {
  if (!plan) return undefined;
  const found = plan.occurrences.filter((o) => findingKey(o.canonicalUrl, o.fragment ?? undefined) === key);
  return found.length > 0 ? found.map(decodeOccurrence) : undefined;
}

function fixesState(f: Finding, record: FixRecord | undefined, provenance: Provenance): FixesState {
  if (record?.fixes) return "done";
  if (record?.timeout) return "timeout";
  if (provenance.source === "saved" || f.fixes.length > 0 || !FIXABLE.has(f.verdict)) return "done";
  return "pending";
}

function withFixes(f: Finding, record: FixRecord | undefined): Finding {
  return record?.fixes ? { ...f, fixes: record.fixes } : f;
}

/** A recall result applied to an entry: `applySeance` for a both-sides recall that ran. */
function applyRecall(entry: Entry, response: RecallResponse, provenance: Provenance): Entry {
  const next: Entry = { ...entry, recall: { status: "done", response, provenance } };
  const seance = response.seance;
  if (response.want !== "both" || !seance?.ran) return next;
  const updated = applySeance(entry.finding, seance, WEB_CONFIG);
  next.finding = updated;
  if (updated.verdict !== entry.finding.verdict) {
    const before = entry.previousVerdict ?? entry.finding.verdict;
    if (before === updated.verdict) delete next.previousVerdict;
    else next.previousVerdict = before;
  }
  return next;
}

/**
 * Until the user selects a row, the comparison follows the top ledger row:
 * the most severe finding so far. An alive top row is not followed; the
 * oldest alive link is chosen when the scan ends with only alive findings.
 */
function followTop(s: ScanState): ScanState {
  if (s.selectedBy === "user") return s;
  // A row that rose to vampire after its comparison stays on screen until the user chooses.
  if (s.selected !== undefined && isRisenVampire(s.entries.get(s.selected))) return s;
  const top = rowsOf(s).sort(compareRows)[0];
  if (!top || top.status !== "decided" || top.verdict === "alive" || top.key === s.selected) return s;
  return { ...s, selected: top.key, autoSelected: true, selectedBy: "auto" };
}

function isRisenVampire(e: Entry | undefined): boolean {
  return e !== undefined && e.finding.verdict === "vampire" && e.previousVerdict !== undefined && e.previousVerdict !== "vampire";
}

/** True when the recall of `key` just turned its verdict into vampire. */
function risenToVampire(before: ScanState, after: ScanState, key: string): boolean {
  return before.entries.get(key)?.finding.verdict !== "vampire" && isRisenVampire(after.entries.get(key));
}

/** Shows the row whose verdict rose to vampire, unless the user chose a row. */
function showRisen(s: ScanState, key: string): ScanState {
  if (s.selectedBy === "user" || s.selected === key) return s;
  return { ...s, selected: key, autoSelected: true, selectedBy: "auto" };
}

/** With every decided finding alive, selects the oldest linked one so a comparison shows. */
function selectOldestAlive(s: ScanState): ScanState {
  if (s.autoSelected || s.entries.size === 0) return s;
  const entries = [...s.entries.values()];
  if (entries.some((e) => e.finding.verdict !== "alive")) return s;
  let best: Entry | undefined;
  let bestTime = Infinity;
  for (const e of entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const t = earliestLinkedAt(e.finding.occurrences)?.getTime() ?? Infinity;
    if (best === undefined || t < bestTime) {
      best = e;
      bestTime = t;
    }
  }
  return best ? { ...s, selected: best.key, autoSelected: true, selectedBy: "auto" } : s;
}

function mergeFinding(
  s: ScanState,
  key: string,
  incoming: Finding,
  checkedAt: string,
  provenance: Provenance,
  select = true,
): ScanState {
  const existing = s.entries.get(key);
  if (existing) {
    if (existing.provenance.source === "live" && provenance.source === "saved") return s;
    if (existing.provenance.source === provenance.source && existing.checkedAt === checkedAt) return s;
  }
  const record = s.fixLog.get(key);
  const occurrences = occurrencesOf(planOf(s), key) ?? incoming.occurrences;
  const f = withFixes({ ...incoming, occurrences }, record);
  let entry: Entry = { key, finding: f, checkedAt, provenance, recall: { status: "none" }, fixes: fixesState(f, record, provenance) };
  // A newer finding of the same provenance keeps its recall; live replacing saved starts over.
  if (existing && existing.provenance.source === provenance.source) {
    entry =
      existing.recall.status === "done"
        ? applyRecall(entry, existing.recall.response, existing.recall.provenance)
        : { ...entry, recall: existing.recall };
  }
  const entries = new Map(s.entries).set(key, entry);
  const pending = new Set(s.pending);
  pending.delete(key);
  const unchecked = new Map(s.unchecked);
  unchecked.delete(key);
  const next = { ...s, entries, pending, unchecked };
  return select ? followTop(next) : next;
}

function updateEntry(s: ScanState, key: string, change: (e: Entry) => Entry): ScanState {
  const e = s.entries.get(key);
  if (!e) return s;
  return { ...s, entries: new Map(s.entries).set(key, change(e)) };
}

function setRecall(s: ScanState, key: string, recall: RecallState, when: (r: RecallState) => boolean): ScanState {
  const e = s.entries.get(key);
  if (!e || !when(e.recall)) return s;
  return updateEntry(s, key, (x) => ({ ...x, recall }));
}

function recordFixes(s: ScanState, key: string, change: (r: FixRecord) => FixRecord): ScanState {
  const before = s.fixLog.get(key) ?? { timeout: false };
  const record = change(before);
  const fixLog = new Map(s.fixLog).set(key, record);
  const next = { ...s, fixLog };
  return updateEntry(next, key, (e) => {
    const f = withFixes(e.finding, record);
    return { ...e, finding: f, fixes: fixesState(f, record, e.provenance) };
  });
}

/** A recall may be queued when it never ran, failed, or came back with the archive unavailable ("Try again"). */
export function canQueue(r: RecallState): boolean {
  return r.status === "none" || r.status === "failed" || (r.status === "done" && r.response.reason === "archive-unavailable");
}

export function scanReducer(s: ScanState, e: ScanEvent): ScanState {
  switch (e.type) {
    case "plan-started":
      return { ...s, phase: "planning", error: undefined };
    case "plan-ready": {
      const pending = new Set<string>();
      for (const t of e.plan.targets) {
        const entry = s.entries.get(t.key);
        if (entry?.provenance.source !== "live") pending.add(t.key);
      }
      return { ...s, plan: e.plan, phase: "checking", pending, error: undefined };
    }
    case "finding":
      return mergeFinding(s, e.key, e.finding, e.checkedAt, e.provenance);
    case "fixes":
      return recordFixes(s, e.key, (r) => ({ ...r, fixes: e.fixes }));
    case "fix-timeout":
      return recordFixes(s, e.key, (r) => ({ ...r, timeout: true }));
    case "unchecked": {
      if (s.entries.get(e.key)?.provenance.source === "live") return s;
      if (s.unchecked.get(e.key) === e.reason && !s.pending.has(e.key)) return s;
      const unchecked = new Map(s.unchecked).set(e.key, e.reason);
      const pending = new Set(s.pending);
      pending.delete(e.key);
      return { ...s, unchecked, pending };
    }
    case "recall-queued": {
      let next: ScanState = { ...s, recallPlanned: true };
      for (const key of e.keys)
        next = setRecall(next, key, { status: "queued" }, canQueue);
      return next;
    }
    case "recall-started": {
      const next = setRecall(s, e.key, { status: "running" }, (r) => r.status !== "running");
      if (!e.auto || next === s) return next;
      const ghost = next.entries.get(e.key)?.finding.verdict === "ghost";
      return { ...next, autoRecalls: next.autoRecalls + 1, autoGhostRecalls: next.autoGhostRecalls + (ghost ? 1 : 0) };
    }
    case "recall-done": {
      const next = updateEntry(s, e.key, (x) => applyRecall(x, e.response, e.provenance));
      return risenToVampire(s, next, e.key) ? showRisen(next, e.key) : followTop(next);
    }
    case "recall-failed":
      return setRecall(s, e.key, { status: "failed" }, (r) => r.status !== "done");
    case "selected":
      return s.selected === e.key && s.selectedBy === "user" ? s : { ...s, selected: e.key, autoSelected: true, selectedBy: "user" };
    case "phase": {
      const next = { ...s, phase: e.phase };
      return e.phase === "done" ? selectOldestAlive(next) : next;
    }
    case "cancelled": {
      const entries = new Map(s.entries);
      for (const [key, entry] of entries)
        if (entry.recall.status === "running") entries.set(key, { ...entry, recall: { status: "queued" } });
      return { ...s, phase: "cancelled", entries };
    }
    case "failed":
      return { ...s, phase: "error", error: e.error };
    case "rate-limited":
      return { ...s, phase: "rate-limited", error: e.error };
    case "saved-loaded": {
      let next: ScanState = {
        ...s,
        savedPlan: e.saved.plan,
        savedBanner: { savedAt: e.saved.savedAt, commitSha: e.saved.plan.repo.commitSha },
      };
      const provenance: Provenance = { source: "saved", savedAt: e.saved.savedAt };
      for (const { finding, checkedAt } of e.saved.findings) {
        const key = findingKey(finding.canonicalUrl, finding.fragment);
        next = mergeFinding(next, key, finding, checkedAt, provenance, false);
        const entry = next.entries.get(key);
        const response = e.saved.recalls[key];
        if (entry && entry.provenance.source === "saved" && response && entry.recall.status !== "done")
          next = updateEntry(next, key, (x) => applyRecall(x, response, provenance));
      }
      return followTop(next);
    }
  }
}
