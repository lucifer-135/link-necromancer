/**
 * The saved result for the demo repository (Requirement 13): its file format,
 * a hand-written validator, the featured comparison for the landing page and
 * the hooks the controller uses to fall back on saved data.
 */

import type { Verdict } from "@link-necromancer/core/pure";
import type { PlanResponse, RecallResponse } from "../api-types";
import { buildComparison, type Comparison } from "../compare/comparison";
import { formatLongDate } from "../compare/now-statement";
import { decodeFinding, findingKey, type WireFinding } from "../wire";
import type { DemoHooks } from "./controller";
import type { SavedData, ScanEvent } from "./state";

export interface SavedScan {
  kind: "saved-scan";
  v: 2;
  savedAt: string;
  featuredKey: string;
  plan: Omit<PlanResponse, "scanToken" | "expiresAt">;
  findings: { finding: WireFinding; checkedAt: string }[];
  recalls: Record<string, RecallResponse>;
}

export class SavedScanError extends Error {
  constructor(field: string) {
    super(`The saved result is not valid: ${field}`);
    this.name = "SavedScanError";
  }
}

const VERDICTS: ReadonlySet<string> = new Set<Verdict>(["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"]);
const LOCK_STATES: ReadonlySet<string> = new Set(["absent", "valid", "invalid", "unsupported"]);

type Obj = Record<string, unknown>;

function obj(v: unknown, field: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new SavedScanError(field);
  return v as Obj;
}

function arr(v: unknown, field: string): unknown[] {
  if (!Array.isArray(v)) throw new SavedScanError(field);
  return v;
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string") throw new SavedScanError(field);
  return v;
}

function num(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new SavedScanError(field);
  return v;
}

function date(v: unknown, field: string): string {
  const s = str(v, field);
  if (Number.isNaN(Date.parse(s))) throw new SavedScanError(field);
  return s;
}

function checkPlan(p: Obj): void {
  const repo = obj(p.repo, "plan.repo");
  for (const k of ["owner", "repo", "ref", "commitSha"]) str(repo[k], `plan.repo.${k}`);
  arr(p.files, "plan.files").forEach((f, i) => {
    const o = obj(f, `plan.files[${i}]`);
    str(o.path, `plan.files[${i}].path`);
    num(o.occurrences, `plan.files[${i}].occurrences`);
  });
  arr(p.occurrences, "plan.occurrences").forEach((x, i) => {
    const o = obj(x, `plan.occurrences[${i}]`);
    for (const k of ["url", "rawUrl", "canonicalUrl", "file", "kind", "linkText"]) str(o[k], `plan.occurrences[${i}].${k}`);
    num(o.line, `plan.occurrences[${i}].line`);
    num(o.col, `plan.occurrences[${i}].col`);
    obj(o.byteRange, `plan.occurrences[${i}].byteRange`);
    obj(o.nodeRange, `plan.occurrences[${i}].nodeRange`);
    if (o.linkedAt !== undefined) date(o.linkedAt, `plan.occurrences[${i}].linkedAt`);
  });
  const commits = obj(p.commits, "plan.commits");
  for (const [k, v] of Object.entries(commits)) str(v, `plan.commits.${k}`);
  arr(p.targets, "plan.targets").forEach((x, i) => {
    const t = obj(x, `plan.targets[${i}]`);
    for (const k of ["key", "url", "hostKey", "tag"]) str(t[k], `plan.targets[${i}].${k}`);
    if (t.linkedAt !== undefined) date(t.linkedAt, `plan.targets[${i}].linkedAt`);
  });
  if (!LOCK_STATES.has(str(p.lock, "plan.lock"))) throw new SavedScanError("plan.lock");
  const limits = obj(p.limits, "plan.limits");
  for (const k of ["filesOverCap", "filesTooLarge", "targetsOverCap", "occurrencesOverCap", "filesWithoutBlame"])
    num(limits[k], `plan.limits.${k}`);
  if (typeof limits.treeTruncated !== "boolean") throw new SavedScanError("plan.limits.treeTruncated");
}

function checkFinding(f: Obj, field: string): string {
  const url = str(f.canonicalUrl, `${field}.canonicalUrl`);
  if (f.fragment !== undefined) str(f.fragment, `${field}.fragment`);
  if (!VERDICTS.has(str(f.verdict, `${field}.verdict`))) throw new SavedScanError(`${field}.verdict`);
  str(f.reasonCode, `${field}.reasonCode`);
  num(f.confidence, `${field}.confidence`);
  if (typeof f.unverified !== "boolean") throw new SavedScanError(`${field}.unverified`);
  if (typeof f.reRegistrationSignal !== "boolean") throw new SavedScanError(`${field}.reRegistrationSignal`);
  const evidence = obj(f.evidence, `${field}.evidence`);
  if (evidence.rdapRegistrationDate !== undefined) date(evidence.rdapRegistrationDate, `${field}.evidence.rdapRegistrationDate`);
  arr(f.occurrences, `${field}.occurrences`);
  arr(f.fixes, `${field}.fixes`);
  arr(f.candidates, `${field}.candidates`);
  return findingKey(url, f.fragment === undefined ? undefined : String(f.fragment));
}

function checkRecall(r: Obj, key: string): void {
  const field = `recalls.${key}`;
  if (str(r.key, `${field}.key`) !== key) throw new SavedScanError(`${field}.key`);
  const want = str(r.want, `${field}.want`);
  if (want !== "both" && want !== "then") throw new SavedScanError(`${field}.want`);
  const archive = obj(r.archive, `${field}.archive`);
  const status = str(archive.status, `${field}.archive.status`);
  if (status !== "ok" && status !== "unavailable") throw new SavedScanError(`${field}.archive.status`);
  if (r.seance !== undefined && typeof obj(r.seance, `${field}.seance`).ran !== "boolean") throw new SavedScanError(`${field}.seance.ran`);
  if (r.then !== undefined && typeof obj(r.then, `${field}.then`).ran !== "boolean") throw new SavedScanError(`${field}.then.ran`);
}

/** Checks every field the app reads; throws `SavedScanError` naming the first mismatch. */
export function validateSavedScan(x: unknown): SavedScan {
  const s = obj(x, "root");
  if (s.kind !== "saved-scan") throw new SavedScanError("kind");
  if (s.v !== 2) throw new SavedScanError("v");
  date(s.savedAt, "savedAt");
  const featuredKey = str(s.featuredKey, "featuredKey");
  checkPlan(obj(s.plan, "plan"));
  const keys = new Set<string>();
  arr(s.findings, "findings").forEach((x2, i) => {
    const item = obj(x2, `findings[${i}]`);
    date(item.checkedAt, `findings[${i}].checkedAt`);
    keys.add(checkFinding(obj(item.finding, `findings[${i}].finding`), `findings[${i}].finding`));
  });
  for (const [key, r] of Object.entries(obj(s.recalls, "recalls"))) checkRecall(obj(r, `recalls.${key}`), key);
  if (!keys.has(featuredKey)) throw new SavedScanError("featuredKey");
  return x as SavedScan;
}

/** The saved result in the browser's own types, with dates revived. */
export function toSavedData(saved: SavedScan): SavedData {
  return {
    savedAt: saved.savedAt,
    plan: saved.plan,
    findings: saved.findings.map((f) => ({ finding: decodeFinding(f.finding), checkedAt: f.checkedAt })),
    recalls: saved.recalls,
  };
}

/** The landing page's comparison: the featured finding, labelled saved. Server component path. */
export function loadFeatured(saved: SavedScan): Comparison {
  const item = saved.findings.find((f) => findingKey(f.finding.canonicalUrl, f.finding.fragment ?? undefined) === saved.featuredKey);
  if (!item) throw new SavedScanError("featuredKey");
  const recall = saved.recalls[saved.featuredKey];
  return buildComparison(
    {
      key: saved.featuredKey,
      finding: decodeFinding(item.finding),
      checkedAt: item.checkedAt,
      provenance: { source: "saved", savedAt: saved.savedAt },
      recall,
      recallStatus: recall ? "done" : "none",
      overBudget: false,
    },
    saved.plan,
  );
}

/** "From the demo repository owner/repo, saved 10 January 2026 at commit abc1234" */
export function savedLine(saved: Pick<SavedScan, "plan" | "savedAt">): string {
  const { owner, repo, commitSha } = saved.plan.repo;
  return `From the demo repository ${owner}/${repo}, saved ${formatLongDate(new Date(saved.savedAt))} at commit ${commitSha.slice(0, 7)}`;
}

/** True when owner/repo is the demo repository named by `NEXT_PUBLIC_DEMO_REPO`. */
export function isDemoRepo(owner: string, repo: string, demoRepo: string | undefined): boolean {
  if (!demoRepo) return false;
  return `${owner}/${repo}`.toLowerCase() === demoRepo.trim().toLowerCase();
}

/**
 * Hooks for the demo scan. The saved file is loaded at once (it is needed for
 * the 20 s recall fallback) and dispatched only when `showSaved` is called.
 */
export function createDemoHooks(
  load: () => Promise<SavedScan>,
  dispatch: (e: ScanEvent) => void,
  offer: () => void,
): DemoHooks {
  let loaded: SavedScan | undefined;
  const ready = load().then(
    (s) => {
      loaded = s;
      return s;
    },
    () => undefined,
  );
  let shown = false;
  return {
    showSaved() {
      if (shown) return;
      shown = true;
      void ready.then((s) => {
        if (s) dispatch({ type: "saved-loaded", saved: toSavedData(s) });
      });
    },
    offerSaved: offer,
    savedRecall(key) {
      const response = loaded?.recalls[key];
      return response && loaded ? { response, savedAt: loaded.savedAt } : undefined;
    },
  };
}
