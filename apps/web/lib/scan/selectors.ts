/**
 * Derived views of the scan state: ledger rows in the order of Requirement
 * 4.2, header counters, filters and their query string, progress, partial
 * causes and the comparison of one entry.
 */

import type { Occurrence, Verdict } from "@link-necromancer/core/pure";
import type { PlanTarget } from "../api-types";
import { buildComparison, type Comparison, type ComparisonInput, type PlanView, type Provenance } from "../compare/comparison";
import { RUNS_CODE_LABELS, runsCodeLabel } from "../compare/unbreakable";
import type { WireOccurrence } from "../wire";
import { findingKey } from "../wire";
import type { Entry, SavedPlan, ScanState, UncheckedReason } from "./state";

/** Ledger verdict order (Requirement 4.2). Unchecked rows sit with `unknown`. */
export const LEDGER_ORDER: readonly Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "unknown", "alive"];

export type CounterKey = Verdict | "unchecked" | "pending";
export const COUNTER_KEYS: readonly CounterKey[] = [...LEDGER_ORDER, "unchecked", "pending"];

export type RowStatus = "decided" | "unchecked" | "pending";

export interface LedgerRow {
  key: string;
  status: RowStatus;
  /** The finding's verdict; `unknown` for unchecked and pending rows, which are never dead. */
  verdict: Verdict;
  counter: CounterKey;
  url: string;
  location?: { file: string; line: number };
  /** How many other places link the same URL. */
  more: number;
  files: string[];
  runsCode?: string;
  confidence?: number;
  uncheckedReason?: UncheckedReason;
  provenance?: Provenance;
  entry?: Entry;
}

export interface LedgerFilters {
  verdicts: CounterKey[];
  file?: string;
}

export interface LedgerQuery extends LedgerFilters {
  link?: string;
}

const NO_FILTERS: LedgerFilters = { verdicts: [] };
const EMPTY_PLAN: PlanView = { occurrences: [], commits: {}, targets: [] };

export function planView(s: ScanState): PlanView {
  return s.plan ?? s.savedPlan ?? EMPTY_PLAN;
}

const occurrenceIndex = new WeakMap<object, Map<string, WireOccurrence[]>>();

function planOccurrences(plan: PlanView | SavedPlan, key: string): WireOccurrence[] {
  let index = occurrenceIndex.get(plan);
  if (!index) {
    index = new Map();
    for (const o of plan.occurrences) {
      const k = findingKey(o.canonicalUrl, o.fragment ?? undefined);
      const list = index.get(k);
      if (list) list.push(o);
      else index.set(k, [o]);
    }
    occurrenceIndex.set(plan, index);
  }
  return index.get(key) ?? [];
}

export function earliestLinkedAt(occurrences: readonly Pick<Occurrence, "linkedAt">[]): Date | undefined {
  let best: Date | undefined;
  for (const { linkedAt } of occurrences)
    if (linkedAt && !Number.isNaN(linkedAt.getTime()) && (!best || linkedAt.getTime() < best.getTime())) best = linkedAt;
  return best;
}

function placeFields(occurrences: readonly Pick<Occurrence, "file" | "line" | "execution">[]) {
  const first = occurrences[0];
  const files = [...new Set(occurrences.map((o) => o.file))];
  const label = occurrences.map((o) => (o.execution === undefined ? undefined : RUNS_CODE_LABELS[o.execution])).find((l) => l !== undefined);
  return {
    location: first ? { file: first.file, line: first.line } : undefined,
    more: Math.max(occurrences.length - 1, 0),
    files,
    runsCode: label,
  };
}

function decidedRow(e: Entry): LedgerRow {
  const occ = e.finding.occurrences;
  const place = placeFields(occ);
  const fromFinding = e.finding.runsCode?.[0];
  const runsCode = occ.map(runsCodeLabel).find((l) => l !== undefined) ?? (fromFinding ? RUNS_CODE_LABELS[fromFinding] : undefined);
  const row: LedgerRow = {
    key: e.key,
    status: "decided",
    verdict: e.finding.verdict,
    counter: e.finding.verdict,
    url: occ[0]?.url ?? e.finding.canonicalUrl,
    more: place.more,
    files: place.files,
    confidence: e.finding.confidence,
    provenance: e.provenance,
    entry: e,
  };
  if (place.location) row.location = place.location;
  if (runsCode !== undefined) row.runsCode = runsCode;
  return row;
}

function undecidedRow(key: string, plan: PlanView, target: PlanTarget | undefined, reason: UncheckedReason | undefined): LedgerRow {
  const occ = planOccurrences(plan, key);
  const place = placeFields(occ);
  const row: LedgerRow = {
    key,
    status: reason ? "unchecked" : "pending",
    verdict: "unknown",
    counter: reason ? "unchecked" : "pending",
    url: target?.url ?? occ[0]?.url ?? key,
    more: place.more,
    files: place.files,
  };
  if (place.location) row.location = place.location;
  if (place.runsCode !== undefined) row.runsCode = place.runsCode;
  if (reason) row.uncheckedReason = reason;
  return row;
}

/** Every row in plan order, unsorted and unfiltered. */
export function rowsOf(s: ScanState): LedgerRow[] {
  const plan = planView(s);
  const targets = new Map(plan.targets.map((t) => [t.key, t]));
  const keys = new Set<string>([...targets.keys(), ...s.entries.keys(), ...s.unchecked.keys(), ...s.pending]);
  const rows: LedgerRow[] = [];
  for (const key of keys) {
    const entry = s.entries.get(key);
    rows.push(entry ? decidedRow(entry) : undecidedRow(key, plan, targets.get(key), s.unchecked.get(key)));
  }
  return rows;
}

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Requirement 4.2: verdict, links that run code, confidence descending, first file:line. Pending rows last, in plan order. */
export function compareRows(a: LedgerRow, b: LedgerRow): number {
  const pa = a.status === "pending";
  const pb = b.status === "pending";
  if (pa || pb) return pa === pb ? 0 : pa ? 1 : -1;
  const ra = a.runsCode !== undefined;
  const rb = b.runsCode !== undefined;
  return (
    LEDGER_ORDER.indexOf(a.verdict) - LEDGER_ORDER.indexOf(b.verdict) ||
    Number(rb) - Number(ra) ||
    (b.confidence ?? -1) - (a.confidence ?? -1) ||
    text(a.location?.file ?? "", b.location?.file ?? "") ||
    (a.location?.line ?? 0) - (b.location?.line ?? 0) ||
    text(a.key, b.key)
  );
}

function matches(row: LedgerRow, filters: LedgerFilters): boolean {
  if (filters.verdicts.length > 0 && !filters.verdicts.includes(row.counter)) return false;
  if (filters.file !== undefined && !row.files.includes(filters.file)) return false;
  return true;
}

export function ledgerRows(s: ScanState, filters: LedgerFilters = NO_FILTERS): LedgerRow[] {
  return rowsOf(s)
    .sort(compareRows)
    .filter((r) => matches(r, filters));
}

/** Decided entries in ledger order. */
export function ledgerOrder(entries: Iterable<Entry>): Entry[] {
  return [...entries]
    .map(decidedRow)
    .sort(compareRows)
    .map((r) => r.entry)
    .filter((e): e is Entry => e !== undefined);
}

export function counters(s: ScanState): Record<CounterKey, number> {
  const out = Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0])) as Record<CounterKey, number>;
  for (const r of rowsOf(s)) out[r.counter]++;
  return out;
}

export interface Progress {
  decided: number;
  unchecked: number;
  pending: number;
  total: number;
}

export function progress(s: ScanState): Progress {
  const c = counters(s);
  const decided = LEDGER_ORDER.reduce((n, v) => n + c[v], 0);
  return { decided, unchecked: c.unchecked, pending: c.pending, total: decided + c.unchecked + c.pending };
}

/** Files with at least one decided finding, for the file filter. */
export function filesWithFindings(s: ScanState): string[] {
  const files = new Set<string>();
  for (const e of s.entries.values()) for (const o of e.finding.occurrences) files.add(o.file);
  return [...files].sort(text);
}

export function toggleCounter(filters: LedgerFilters, key: CounterKey): LedgerFilters {
  const verdicts = filters.verdicts.includes(key) ? filters.verdicts.filter((v) => v !== key) : [...filters.verdicts, key];
  return { ...filters, verdicts };
}

const COUNTER_SET: ReadonlySet<string> = new Set(COUNTER_KEYS);

function isCounterKey(v: string): v is CounterKey {
  return COUNTER_SET.has(v);
}

/** Reads `v`, `file` and `link` from a query string; unknown verdicts and empty values are dropped. */
export function filtersFromQuery(search: string | URLSearchParams): LedgerQuery {
  const params = typeof search === "string" ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search) : search;
  const verdicts = (params.get("v") ?? "").split(",").filter(isCounterKey);
  const q: LedgerQuery = { verdicts: [...new Set(verdicts)] };
  const file = params.get("file");
  const link = params.get("link");
  if (file) q.file = file;
  if (link) q.link = link;
  return q;
}

export function filtersToQuery(q: LedgerQuery): string {
  const params = new URLSearchParams();
  if (q.verdicts.length > 0) params.set("v", q.verdicts.join(","));
  if (q.file) params.set("file", q.file);
  if (q.link) params.set("link", q.link);
  return params.toString();
}

function hasLinkedAt(s: ScanState, e: Entry): boolean {
  const t = planView(s).targets.find((x) => x.key === e.key);
  return t?.linkedAt !== undefined || earliestLinkedAt(e.finding.occurrences) !== undefined;
}

export function comparisonInput(s: ScanState, e: Entry): ComparisonInput {
  const input: ComparisonInput = {
    key: e.key,
    finding: e.finding,
    checkedAt: e.checkedAt,
    provenance: e.recall.status === "done" && e.recall.provenance.source === "saved" ? e.recall.provenance : e.provenance,
    recallStatus: e.recall.status,
    overBudget: s.recallPlanned && e.recall.status === "none" && hasLinkedAt(s, e),
  };
  if (e.previousVerdict !== undefined) input.previousVerdict = e.previousVerdict;
  if (e.recall.status === "done") input.recall = e.recall.response;
  return input;
}

export function comparisonFor(s: ScanState, key: string): Comparison | undefined {
  const e = s.entries.get(key);
  return e ? buildComparison(comparisonInput(s, e), planView(s)) : undefined;
}

export type PartialCause =
  | "files-over-cap"
  | "files-too-large"
  | "targets-over-cap"
  | "occurrences-over-cap"
  | "files-without-blame"
  | "tree-truncated"
  | "lock-invalid"
  | "unchecked-time-limit"
  | "unchecked-request-failed"
  | "recall-over-budget"
  | "cancelled";

export function partialCauses(s: ScanState): { cause: PartialCause; count: number }[] {
  const out: { cause: PartialCause; count: number }[] = [];
  const add = (cause: PartialCause, count: number) => {
    if (count > 0) out.push({ cause, count });
  };
  const plan = s.plan ?? s.savedPlan;
  if (plan) {
    add("files-over-cap", plan.limits.filesOverCap);
    add("files-too-large", plan.limits.filesTooLarge);
    add("targets-over-cap", plan.limits.targetsOverCap);
    add("occurrences-over-cap", plan.limits.occurrencesOverCap);
    add("files-without-blame", plan.limits.filesWithoutBlame);
    add("tree-truncated", plan.limits.treeTruncated ? 1 : 0);
    add("lock-invalid", plan.lock === "invalid" ? 1 : 0);
  }
  let timeLimit = 0;
  let failed = 0;
  for (const r of s.unchecked.values()) {
    if (r === "time-limit") timeLimit++;
    else failed++;
  }
  add("unchecked-time-limit", timeLimit);
  add("unchecked-request-failed", failed);
  let over = 0;
  for (const e of s.entries.values()) if (s.recallPlanned && e.recall.status === "none" && hasLinkedAt(s, e)) over++;
  add("recall-over-budget", over);
  add("cancelled", s.phase === "cancelled" ? 1 : 0);
  return out;
}

/**
 * True when the scan left a real gap: a target not decided, a file not read,
 * a cap or an invalid lock, or a cancellation (exports are then partial).
 * Links that were checked but not compared with the archive are no gap.
 */
export function isPartial(s: ScanState): boolean {
  const p = progress(s);
  return p.unchecked > 0 || p.pending > 0 || s.phase === "cancelled" || partialCauses(s).some((c) => c.cause !== "recall-over-budget");
}

/** Decided links whose archive comparison came back (not "archive unavailable"). */
export function comparedCount(s: ScanState): number {
  let n = 0;
  for (const e of s.entries.values()) if (e.recall.status === "done" && e.recall.response.reason !== "archive-unavailable") n++;
  return n;
}

/** Live-region text for a selection change: "Showing: Vampire, README.md line 14". */
export function selectionAnnouncement(row: LedgerRow, word: string): string {
  return row.location ? `Showing: ${word}, ${row.location.file} line ${row.location.line}` : `Showing: ${word}, ${row.url}`;
}
