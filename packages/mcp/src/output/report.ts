/**
 * Maps core Findings and FixCandidates to tool reports (requirements R1.5,
 * R2.1, R2.3, R2.5, R3.2, R3.3, R3.5, R5.2, R5.3, R8.5-R8.7).
 *
 * Verdict, reason code, confidence and `unverified` are copied unchanged.
 * Only the evidence fields listed in R2.3 are kept, plus `hijack` (the spam
 * category and the matched terms, which core takes from its fixed lists),
 * and no page text, page
 * title, link text or file content is ever read: `liveText`, `archiveText`,
 * `wordDiff`, titles, `linkText`, the GitHub owner name and the lock titles
 * stay behind. Every URL passes through `sanitizeUrl`; one that does not
 * survive is dropped and counted.
 */
import { icannRegistrableDomain } from "@link-necromancer/core";
import {
  compareVerdicts,
  runsCodeLabel,
  runsCodeOf,
  type Evidence,
  type Finding,
  type FixCandidate,
  type Verdict,
} from "@link-necromancer/core/pure";
import { sanitizePath, sanitizeText, sanitizeUrl } from "./sanitize.js";
import { isHijackCategory, summarizeFinding, type SummaryInput } from "./summaries.js";
import type {
  EvidenceSummary,
  FixReport,
  LinkReport,
  ScanFindingReport,
  ScanOccurrenceReport,
} from "./types.js";

export const MAX_HOPS = 10;
export const MAX_OCCURRENCES = 5;
export const MAX_ALTERNATIVES = 5;
export const MAX_FINDINGS = 100;
/** Terms kept in `evidence.hijack`, as in core. */
export const MAX_HIJACK_TERMS = 5;
/** Longest hijack term kept; core's longest term is under 30 characters. */
export const MAX_HIJACK_TERM_LENGTH = 40;

const WAYBACK_HOST = "web.archive.org";
const DEAD: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie"]);
const SNAPSHOT_PATH = /^\/web\/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:[a-z_]*)\//i;
const CDX_TIMESTAMP = /^\d{14}$/;

/** Counts External_URLs dropped by `sanitizeUrl` (R8.5). */
export class DropCounter {
  count = 0;

  /** The sanitized URL, or null (counted) when it is not usable. */
  url(s: string): string | null {
    const out = sanitizeUrl(s);
    if (out === null) this.count++;
    return out;
  }
}

function isStatus(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 999;
}

function isUnit(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
}

function isoOf(d: Date | undefined): string | undefined {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return undefined;
  const iso = d.toISOString();
  return /^\d{4}-/.test(iso) ? iso : undefined;
}

/** A WHATWG-serialized fragment for `canonicalUrl#fragment`, or undefined. */
function fragmentOf(canonicalUrl: string, fragment: string | undefined): string | undefined {
  if (fragment === undefined || fragment === "") return undefined;
  const href = sanitizeUrl(`${canonicalUrl}#${fragment}`);
  if (href === null) return undefined;
  const hash = new URL(href).hash.slice(1);
  return hash === "" ? undefined : hash;
}

function summaryInput(e: Evidence): SummaryInput {
  const drift = e.seance?.drift ?? e.reference?.drift;
  const category = e.hijack?.category;
  return {
    ...(e.httpStatus !== undefined ? { httpStatus: e.httpStatus } : {}),
    ...(e.rdapRegistrationDate !== undefined ? { rdapRegistrationDate: e.rdapRegistrationDate } : {}),
    ...(drift !== undefined ? { drift } : {}),
    ...(e.redirectChain !== undefined ? { hops: e.redirectChain.length } : {}),
    ...(isHijackCategory(category) ? { hijackCategory: category } : {}),
  };
}

/**
 * `evidence.hijack` with a known category and at most five terms. Core takes
 * the terms from its fixed lists; each is still sanitized, and one that is
 * empty or longer than MAX_HIJACK_TERM_LENGTH is dropped.
 */
function hijackOf(e: Evidence): EvidenceSummary["hijack"] {
  const h = e.hijack;
  if (h === undefined || !isHijackCategory(h.category)) return undefined;
  const terms: string[] = [];
  for (const term of Array.isArray(h.terms) ? h.terms : []) {
    if (typeof term !== "string" || term.length > MAX_HIJACK_TERM_LENGTH) continue;
    const clean = sanitizeText(term, MAX_HIJACK_TERM_LENGTH);
    if (clean !== "" && terms.length < MAX_HIJACK_TERMS) terms.push(clean);
  }
  return { category: h.category, terms };
}

function summaryOf(f: Finding): string {
  return summarizeFinding(f.reasonCode, summaryInput(f.evidence), f.evidence.archiveHistory);
}

/** The R2.3 evidence fields, sanitized and capped. */
export function toEvidenceSummary(f: Finding, drops: DropCounter): EvidenceSummary {
  const e = f.evidence;
  const out: EvidenceSummary = { summary: summaryOf(f) };
  if (isStatus(e.httpStatus)) out.httpStatus = e.httpStatus;
  if (e.redirectChain !== undefined) {
    const hops: Array<{ url: string; status: number }> = [];
    for (const hop of e.redirectChain) {
      const url = drops.url(hop.url);
      if (url === null || !isStatus(hop.status)) continue;
      if (hops.length < MAX_HOPS) hops.push({ url, status: hop.status });
    }
    out.redirectChain = hops;
  }
  if (e.dnsResult === "resolved" || e.dnsResult === "nxdomain") out.dnsResult = e.dnsResult;
  const rdap = isoOf(e.rdapRegistrationDate);
  if (rdap !== undefined) out.rdapRegistrationDate = rdap;
  if (typeof e.ssrfRejected === "boolean") out.ssrfRejected = e.ssrfRejected;
  if (typeof e.parkingNs === "boolean") out.parkingNs = e.parkingNs;
  if (typeof e.pageSignatureMatch === "boolean") out.pageSignatureMatch = e.pageSignatureMatch;
  if (isStatus(e.softProbeStatus)) out.softProbeStatus = e.softProbeStatus;
  if (isUnit(e.softProbeSimilarity)) out.softProbeSimilarity = e.softProbeSimilarity;
  if (e.seance !== undefined) {
    const snapshotUrl = drops.url(e.seance.snapshotUrl);
    if (snapshotUrl !== null && isUnit(e.seance.drift) && CDX_TIMESTAMP.test(e.seance.snapshotTimestamp)) {
      out.seance = {
        drift: e.seance.drift,
        snapshotTimestamp: e.seance.snapshotTimestamp,
        snapshotUrl,
      };
    }
  }
  const hijack = hijackOf(e);
  if (hijack !== undefined) out.hijack = hijack;
  return out;
}

/**
 * The report for one checked URL. `inputUrl` is the caller's URL, already
 * validated; it is re-serialized like every other URL.
 */
export function toLinkReport(inputUrl: string, f: Finding, drops: DropCounter): LinkReport {
  const url = drops.url(inputUrl) ?? "";
  const canonicalUrl = drops.url(f.canonicalUrl) ?? url;
  const fragment = fragmentOf(canonicalUrl, f.fragment);
  return {
    url,
    canonicalUrl,
    ...(fragment !== undefined ? { fragment } : {}),
    verdict: f.verdict,
    reasonCode: f.reasonCode,
    confidence: f.confidence,
    unverified: f.unverified,
    dead: DEAD.has(f.verdict),
    ...(f.evidence.archiveHistory !== undefined ? { archiveHistory: f.evidence.archiveHistory } : {}),
    evidence: toEvidenceSummary(f, drops),
  };
}

/** `YYYY-MM-DDTHH:mm:ssZ` from a `web.archive.org/web/<14 digits>/…` URL, or undefined. */
export function snapshotDateOf(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.hostname.toLowerCase() !== WAYBACK_HOST) return undefined;
  const m = SNAPSHOT_PATH.exec(u.pathname);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== mo - 1 ||
    t.getUTCDate() !== d ||
    t.getUTCHours() !== h ||
    t.getUTCMinutes() !== mi ||
    t.getUTCSeconds() !== s
  )
    return undefined;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

/** The report for one fix, or null (counted) when its URL is not usable. */
export function toFixReport(fix: FixCandidate, drops: DropCounter): FixReport | null {
  const base = { source: fix.source, confidence: fix.confidence, autoApply: fix.autoApply };
  if (fix.source === "unlink") return { action: "unlink", ...base, archived: false };
  const url = drops.url(fix.url);
  if (url === null) return null;
  const archived = fix.source === "snapshot-pin";
  const snapshotDate = archived ? snapshotDateOf(url) : undefined;
  return {
    action: "replace",
    url,
    ...base,
    archived,
    ...(snapshotDate !== undefined ? { snapshotDate } : {}),
  };
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * For a vampire, drops every fix whose host has the same registrable domain
 * (eTLD+1, ICANN suffixes) as the input URL, unless it is a web.archive.org
 * snapshot (R3.5). Other verdicts are returned unchanged.
 */
export function guardVampireFixes(
  inputUrl: string,
  verdict: Verdict,
  fixes: readonly FixCandidate[],
): FixCandidate[] {
  if (verdict !== "vampire") return [...fixes];
  const inputHost = hostOf(inputUrl);
  if (inputHost === null) return [...fixes];
  const inputDomain = icannRegistrableDomain(inputHost);
  return fixes.filter((fix) => {
    if (fix.source === "unlink") return true;
    const host = hostOf(fix.url);
    if (host === null) return true;
    if (host === WAYBACK_HOST) return true;
    return icannRegistrableDomain(host) !== inputDomain;
  });
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * `scan_path` order: links that run code first (unbreakable-links R9.1),
 * then vampire, ghost, zombie, wanderer, alive, unknown, then confidence
 * descending, then canonical URL and fragment (R5.2).
 */
export function compareScanFindings(a: Finding, b: Finding): number {
  const ra = runsCodeOf(a).length > 0;
  const rb = runsCodeOf(b).length > 0;
  if (ra !== rb) return ra ? -1 : 1;
  return (
    compareVerdicts(a.verdict, b.verdict) ||
    b.confidence - a.confidence ||
    compareText(a.canonicalUrl, b.canonicalUrl) ||
    compareText(a.fragment ?? "", b.fragment ?? "")
  );
}

/** The report for one scan finding, or null (counted) when its canonical URL is not usable. */
export function toScanFindingReport(f: Finding, drops: DropCounter): ScanFindingReport | null {
  const canonicalUrl = drops.url(f.canonicalUrl);
  if (canonicalUrl === null) return null;
  const fragment = fragmentOf(canonicalUrl, f.fragment);
  const kinds = runsCodeOf(f);
  const label = runsCodeLabel(f);
  const occurrences: ScanOccurrenceReport[] = f.occurrences
    .slice(0, MAX_OCCURRENCES)
    .map((o) => ({ file: sanitizePath(o.file), line: o.line, col: o.col }));
  return {
    canonicalUrl,
    ...(fragment !== undefined ? { fragment } : {}),
    verdict: f.verdict,
    reasonCode: f.reasonCode,
    confidence: f.confidence,
    unverified: f.unverified,
    ...(kinds.length > 0 && label !== undefined ? { runsCode: kinds, runsCodeLabel: label } : {}),
    ...(f.evidence.archiveHistory !== undefined ? { archiveHistory: f.evidence.archiveHistory } : {}),
    summary: summaryOf(f),
    occurrenceCount: f.occurrences.length,
    occurrences,
  };
}
