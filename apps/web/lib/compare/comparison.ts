/**
 * The then-and-now view model for one finding: the header sentence, the then
 * side (archived text, lock facts, or why it is missing), the now side (live
 * text or a plain statement), the passage alignment, the date line, every
 * evidence field and the fix candidates. Pure; runs in the browser and in
 * server components.
 */

import type { Finding, FixCandidate, Occurrence, SeanceEvidence, Verdict } from "@link-necromancer/core/pure";
import type { PlanResponse, RecallResponse } from "../api-types";
import { reasonLabel } from "../ui/reasons";
import { safeHref } from "../ui/safe-href";
import { decodeOccurrence, findingKey } from "../wire";
import { alignTexts, type Alignment } from "./align";
import { noArchiveRecord } from "./archive-facts";
import { formatLongDate, nowStatement, type EvidenceLine, type NowStatement } from "./now-statement";
import { buildTimeline, type MomentGroup, type Provenance } from "./timeline";
import { coreNoRecord, runsCodeLabel, type LockView } from "./unbreakable";

export type { Provenance };

export type MissingWhy =
  "no-date" | "no-capture-near-date" | "no-record" | "archive-unavailable" | "over-budget" | "not-yet";

export type ThenSide =
  | { kind: "text"; capturedAt: string; snapshotUrl: string; text: string }
  | { kind: "lock"; lock: LockView; estimate?: number }
  | { kind: "fetching" }
  | { kind: "missing"; why: MissingWhy };

export type NowSide =
  | { kind: "text"; checkedAt: string; text: string; statement: NowStatement }
  | { kind: "statement"; checkedAt?: string; statement: NowStatement }
  | { kind: "fetching"; statement: NowStatement };

export interface ComparisonHeader {
  verdict: Verdict;
  reason: string;
  confidence: number;
  sentence: string;
  /** The link as written, and its href when it may be clickable (never for a vampire). */
  url: string;
  href: string | null;
  runsCode?: string;
  unverified: boolean;
  changedFrom?: Verdict;
  provenance: Provenance;
}

export interface Comparison {
  key: string;
  header: ComparisonHeader;
  then: ThenSide;
  now: NowSide;
  alignment?: Alignment;
  timeline: MomentGroup[];
  evidence: EvidenceLine[];
  fixes: FixCandidate[];
}

export type RecallStatus = "none" | "queued" | "running" | "done" | "failed";

export interface ComparisonInput {
  key: string;
  finding: Finding;
  checkedAt?: string;
  provenance: Provenance;
  previousVerdict?: Verdict;
  recall?: RecallResponse;
  recallStatus: RecallStatus;
  overBudget: boolean;
}

export type PlanView = Pick<PlanResponse, "occurrences" | "commits" | "targets">;

/** Reasons whose live page text is never shown (Requirement 11.7); a hijacked page gets only its quote (now-statement.ts). */
const HIDDEN_LIVE_TEXT = new Set<Finding["reasonCode"]>(["parked", "hostile-redirect", "page-hijacked"]);

const CDX_TIMESTAMP = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$/;

/** A CDX timestamp as an ISO date-time; the raw value when it does not parse. */
export function cdxToIso(ts: string): string {
  const m = CDX_TIMESTAMP.exec(ts);
  if (!m) return ts;
  const d = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)),
  );
  return Number.isNaN(d.getTime()) ? ts : d.toISOString();
}

/** Occurrences of one key, from the plan when it has them, else those on the finding. */
export function occurrencesFor(key: string, plan: PlanView, f: Finding): Occurrence[] {
  const fromPlan = plan.occurrences
    .filter((o) => findingKey(o.canonicalUrl, o.fragment ?? undefined) === key)
    .map(decodeOccurrence);
  return fromPlan.length > 0 ? fromPlan : f.occurrences;
}

/** The occurrence whose `linkedAt` is earliest, else the first one. */
export function earliestOccurrence(occurrences: readonly Occurrence[]): Occurrence | undefined {
  let best: Occurrence | undefined;
  for (const o of occurrences) {
    if (!o.linkedAt || Number.isNaN(o.linkedAt.getTime())) continue;
    if (!best?.linkedAt || o.linkedAt.getTime() < best.linkedAt.getTime()) best = o;
  }
  return best ?? occurrences[0];
}

function sentenceFor(o: Occurrence | undefined, commit: string | undefined): string {
  if (!o) return "This page is linked from the repository; the date it was added is unknown.";
  const where = `${o.file} line ${o.line}`;
  if (!o.linkedAt) return `${where} links this page; the date it was added is unknown.`;
  const by = commit ? ` (commit ${commit.slice(0, 7)})` : "";
  return `${where} linked this page on ${formatLongDate(o.linkedAt)}${by}.`;
}

// ── Evidence lines ──────────────────────────────────────────────────────────

function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function hostileHost(f: Finding): string | undefined {
  if (f.reasonCode !== "hostile-redirect") return undefined;
  const chain = f.evidence.redirectChain ?? [];
  const last = chain[chain.length - 1];
  return last ? parseUrl(last.url)?.hostname : undefined;
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** Drift with the 0.6 (changed text) and 0.8 (different site) marks stated in words. */
export function driftValue(drift: number): string {
  const marks =
    drift >= 0.8
      ? "above the 60% mark for changed text and the 80% mark for a different site"
      : drift >= 0.6
        ? "above the 60% mark for changed text, below the 80% mark for a different site"
        : "below the 60% mark for changed text";
  return `${pct(drift)} of the text changed (${marks})`;
}

/** Every evidence field present on the finding, in a fixed order (Requirement 5.8). */
export function evidenceLines(f: Finding): EvidenceLine[] {
  const e = f.evidence;
  const hostile = hostileHost(f);
  const line = (label: string, value: string, href: string | null = null): EvidenceLine => ({ label, value, href });
  const out: EvidenceLine[] = [];
  if (e.httpStatus !== undefined && e.httpStatus > 0) out.push(line("HTTP status", String(e.httpStatus)));
  for (const hop of e.redirectChain ?? []) {
    const isHostile = hostile !== undefined && parseUrl(hop.url)?.hostname === hostile;
    out.push(line("Redirect", `${hop.status} ${hop.url}`, safeHref(hop.url, { verdict: f.verdict, hostile: isHostile })));
  }
  if (e.dnsResult !== undefined)
    out.push(line("DNS", e.dnsResult === "nxdomain" ? "No such name (NXDOMAIN)" : "The name resolves"));
  if (e.rdapRegistrationDate !== undefined && !Number.isNaN(e.rdapRegistrationDate.getTime()))
    out.push(line("RDAP registration date", formatLongDate(e.rdapRegistrationDate)));
  if (e.ssrfRejected) out.push(line("SSRF guard", "Refused: the address is private or reserved"));
  if (e.parkingNs) out.push(line("Name servers", "Belong to a domain-parking provider"));
  if (e.pageSignatureMatch) out.push(line("Page", "Matches a known domain-parking page"));
  if (e.softProbeStatus !== undefined)
    out.push(line("Probe status", `A made-up address on this site answered ${e.softProbeStatus}`));
  if (e.softProbeSimilarity !== undefined)
    out.push(line("Probe similarity", `${pct(e.softProbeSimilarity)} the same as this page`));
  if (e.seance !== undefined) out.push(line("Text changed", driftValue(e.seance.drift)));
  if (e.reference !== undefined)
    out.push(
      line(
        "Fingerprint drift",
        `About ${pct(e.reference.drift)} of the text changed (estimate from the links.lock fingerprint recorded ${e.reference.recordedAt})`,
      ),
    );
  if (e.githubOwner !== undefined) out.push(line("GitHub owner", `${e.githubOwner.name} does not exist`));
  if (e.archiveHistory !== undefined)
    out.push(
      line(
        "Archive history",
        e.archiveHistory === "never-captured"
          ? "The Wayback Machine has no capture of this address at any time"
          : "The Wayback Machine has captures of this address",
      ),
    );
  return out;
}

// ── Sides ───────────────────────────────────────────────────────────────────

function seanceOf(input: ComparisonInput): SeanceEvidence | undefined {
  const s = input.recall?.seance;
  if (s?.ran && s.evidence) return s.evidence;
  return input.finding.evidence.seance;
}

function thenSide(
  input: ComparisonInput,
  seance: SeanceEvidence | undefined,
  linked: boolean,
  lock: LockView | undefined,
): ThenSide {
  if (seance) return { kind: "text", capturedAt: cdxToIso(seance.snapshotTimestamp), snapshotUrl: seance.snapshotUrl, text: seance.archiveText };
  const then = input.recall?.then;
  if (then?.ran)
    return { kind: "text", capturedAt: cdxToIso(then.snapshotTimestamp), snapshotUrl: then.snapshotUrl, text: then.archiveText };
  if (input.recallStatus === "running") return { kind: "fetching" };
  if (lock) {
    const estimate = input.recall?.lockEstimate;
    return estimate === undefined ? { kind: "lock", lock } : { kind: "lock", lock, estimate };
  }
  const archive = input.recall?.archive;
  if (noArchiveRecord(input.finding, archive, coreNoRecord(input.finding))) return { kind: "missing", why: "no-record" };
  if (!linked) return { kind: "missing", why: "no-date" };
  if (input.recallStatus === "failed" || input.recall?.reason === "archive-unavailable")
    return { kind: "missing", why: "archive-unavailable" };
  if (input.recall) return { kind: "missing", why: "no-capture-near-date" };
  if (input.overBudget) return { kind: "missing", why: "over-budget" };
  return { kind: "missing", why: "not-yet" };
}

function nowSide(input: ComparisonInput, seance: SeanceEvidence | undefined): NowSide {
  const f = input.finding;
  const statement = nowStatement(f, seance?.liveText);
  if (input.recallStatus === "running" && f.evidence.httpStatus === 200) return { kind: "fetching", statement };
  const liveText = HIDDEN_LIVE_TEXT.has(f.reasonCode) ? undefined : seance?.liveText;
  if (statement.showsText && liveText)
    return { kind: "text", checkedAt: input.checkedAt ?? "", text: liveText, statement };
  return input.checkedAt === undefined ? { kind: "statement", statement } : { kind: "statement", checkedAt: input.checkedAt, statement };
}

export function buildComparison(input: ComparisonInput, plan: PlanView): Comparison {
  const f = input.finding;
  const occurrences = occurrencesFor(input.key, plan, f);
  const first = earliestOccurrence(occurrences);
  const commit = first ? plan.commits[`${first.file}:${first.line}`] : undefined;
  const target = plan.targets.find((t) => t.key === input.key);
  const lock = target?.lock;
  const linked = first?.linkedAt !== undefined || target?.linkedAt !== undefined;

  const runsCode = occurrences.map(runsCodeLabel).find((l) => l !== undefined);
  const url = first?.url ?? f.canonicalUrl;
  const header: ComparisonHeader = {
    verdict: f.verdict,
    reason: reasonLabel(f.reasonCode),
    confidence: f.confidence,
    sentence: sentenceFor(first, commit),
    url,
    href: safeHref(url, { verdict: f.verdict }),
    unverified: f.unverified,
    provenance: input.provenance,
  };
  if (runsCode !== undefined) header.runsCode = runsCode;
  if (input.previousVerdict !== undefined && input.previousVerdict !== f.verdict) header.changedFrom = input.previousVerdict;

  const seance = seanceOf(input);
  const then = thenSide(input, seance, linked, lock);
  const now = nowSide(input, seance);
  const archive = input.recall?.archive;

  const comparison: Comparison = {
    key: input.key,
    header,
    then,
    now,
    timeline: buildTimeline({
      linkedAt: first?.linkedAt,
      linkedCommit: commit,
      lockWrittenAt: lock?.writtenAt,
      newestCapture: archive?.status === "ok" ? archive.newest : undefined,
      finding: f,
      checkedAt: input.checkedAt,
      provenance: input.provenance,
    }),
    // Evidence lines carry facts only, never page text.
    evidence: evidenceLines(f),
    fixes: f.fixes,
  };
  if (then.kind === "text" && now.kind === "text") comparison.alignment = alignTexts(then.text, now.text);
  return comparison;
}

/** Evidence as the landing page shows it: no redirect rows, and the changed share of the text without the marks. */
function landingLines(lines: EvidenceLine[]): EvidenceLine[] {
  return lines
    .filter((l) => l.label !== "Redirect")
    .map((l) => {
      const share = l.label === "Text changed" ? /^\d+% of the text changed/.exec(l.value)?.[0] : undefined;
      return share === undefined ? l : { ...l, value: share };
    });
}

/**
 * The comparison for the landing page, where a first-time visitor has no scan
 * to act on: without "Changed from", the redirect rows, and the words about
 * marks and drift in "Text changed". The scan page keeps all of them.
 */
export function forLanding(c: Comparison): Comparison {
  const header: ComparisonHeader = { ...c.header };
  delete header.changedFrom;
  const now: NowSide = { ...c.now, statement: { ...c.now.statement, evidence: landingLines(c.now.statement.evidence) } };
  return { ...c, header, now, evidence: landingLines(c.evidence) };
}
