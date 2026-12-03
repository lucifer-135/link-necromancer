/**
 * Renders the Summary_Comment body for `pr` mode.
 *
 * The hidden marker is always the first line and is written only here. Every
 * value that comes from a scanned file, a fetched page or a fix candidate
 * goes through the Sanitizer (`cell` in the table, `code` in lists), so it is
 * shown as inert code and can neither break the table nor fake the marker.
 */

import {
  NO_HISTORY_SENTENCE,
  VERDICT_PRECEDENCE,
  runsCodeOf,
  type Finding,
  type FixCandidate,
  type Occurrence,
  type Verdict,
} from "@link-necromancer/core/pure";
import { cell, code, confidence, fitBody } from "./sanitize.js";

export { NO_HISTORY_SENTENCE };

export const SUMMARY_MARKER = "<!-- link-necromancer:summary -->";

/** Kept as an alias: core findings now carry `runsCode`, `execution` and `archiveHistory`. */
export type CommentFinding = Finding;

export interface PrCommentOptions {
  /** Occurrences hidden by the baseline read from Base_Commit. */
  hiddenOccurrences: number;
  /** Annotations not emitted because of the 10-per-level cap. */
  omittedAnnotations: { error: number; warning: number };
  /** Workflow run URL (validated in the context). */
  runUrl: string;
  /**
   * URLs whose `links.lock` entry the pull request changes or removes,
   * compared with the base commit (unbreakable-links R5.2).
   */
  lockChanges?: readonly string[];
  /**
   * Findings whose fix search finished. A finding without fixes that is not
   * in this set shows "not searched", never "none found".
   */
  searched?: ReadonlySet<Finding>;
}

const DECIDED: readonly Verdict[] = ["vampire", "ghost", "zombie", "wanderer"];
const MAX_UNDECIDED = 30;
const MAX_LOCK_CHANGES = 50;

export function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Code-running findings first, then verdict precedence, then URL. */
export function compareFindings(a: Finding, b: Finding): number {
  const rc = Number(runsCodeOf(b).length > 0) - Number(runsCodeOf(a).length > 0);
  if (rc !== 0) return rc;
  const v = VERDICT_PRECEDENCE.indexOf(a.verdict) - VERDICT_PRECEDENCE.indexOf(b.verdict);
  return v || byCode(a.canonicalUrl, b.canonicalUrl) || byCode(a.fragment ?? "", b.fragment ?? "");
}

export function sortedOccurrences(f: Finding): Occurrence[] {
  return [...f.occurrences].sort((a, b) => byCode(a.file, b.file) || a.line - b.line || a.col - b.col);
}

export function findingUrl(f: Finding): string {
  return f.fragment === undefined ? f.canonicalUrl : `${f.canonicalUrl}#${f.fragment}`;
}

/** Highest confidence first; on a tie an auto-applicable candidate wins. */
export function bestFix(fixes: readonly FixCandidate[]): FixCandidate | undefined {
  let best: FixCandidate | undefined;
  for (const c of fixes) {
    if (!best || c.confidence > best.confidence || (c.confidence === best.confidence && c.autoApply && !best.autoApply)) {
      best = c;
    }
  }
  return best;
}

function fixCell(f: CommentFinding, searched: ReadonlySet<Finding>): string {
  const fix = bestFix(f.fixes);
  if (!fix) return searched.has(f) ? "none found" : "not searched";
  const target = fix.source === "unlink" ? "remove the link, keep the text" : cell(fix.url);
  const review = !fix.autoApply || runsCodeOf(f).length > 0 ? ", needs review" : "";
  return `${target} (${fix.source}, ${confidence(fix.confidence)}${review})`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function rowsFor(f: CommentFinding, searched: ReadonlySet<Finding>): string[] {
  const kinds = runsCodeOf(f);
  const verdict = kinds.length > 0 ? `${f.verdict} · **Runs code: ${kinds.join(", ")}**` : f.verdict;
  const reason =
    f.evidence.archiveHistory === "never-captured" ? `${cell(f.reasonCode)} ${NO_HISTORY_SENTENCE}` : cell(f.reasonCode);
  const conf = f.unverified ? `${confidence(f.confidence)} (unverified)` : confidence(f.confidence);
  const fix = fixCell(f, searched);
  const occs = sortedOccurrences(f);
  const locations: Array<{ where: string; url: string }> =
    occs.length > 0
      ? occs.map((o) => ({ where: `${o.file}:${o.line}`, url: o.url }))
      : [{ where: "", url: findingUrl(f) }];
  return locations.map((l) => `| ${verdict} | ${cell(l.where)} | ${cell(l.url)} | ${reason} | ${conf} | ${fix} |`);
}

function undecidedList(unknown: readonly CommentFinding[]): string[] {
  if (unknown.length === 0) return [];
  const lines = [
    "",
    `**Could not decide (${unknown.length})**: the site blocked the check or did not answer. These are not counted as dead.`,
    "",
  ];
  for (const f of unknown.slice(0, MAX_UNDECIDED)) {
    const occ = sortedOccurrences(f)[0];
    const where = occ ? `${code(`${occ.file}:${occ.line}`)} ` : "";
    const kinds = runsCodeOf(f);
    const label = kinds.length > 0 ? ` (**Runs code: ${kinds.join(", ")}**)` : "";
    lines.push(`- ${where}${code(occ ? occ.url : findingUrl(f))}: ${f.reasonCode}${label}`);
  }
  if (unknown.length > MAX_UNDECIDED) lines.push(`- …and ${unknown.length - MAX_UNDECIDED} more`);
  return lines;
}

/** Lock entries the pull request changed or removed; the URLs are Untrusted_Text. */
function lockChangeList(urls: readonly string[]): string[] {
  if (urls.length === 0) return [];
  const lines = [
    "",
    "**Lock entries changed in this pull request**: drift was judged against the base branch's `links.lock`.",
    "",
  ];
  for (const url of urls.slice(0, MAX_LOCK_CHANGES)) lines.push(`- ${code(url)}`);
  if (urls.length > MAX_LOCK_CHANGES) lines.push(`- …and ${urls.length - MAX_LOCK_CHANGES} more`);
  return lines;
}

/**
 * Builds the comment body, or returns null when there is nothing to report
 * (no finding other than `alive` and no changed lock entry), so the caller
 * can post the all-clear text to an existing comment instead.
 */
export function renderPrComment(findings: readonly CommentFinding[], o: PrCommentOptions): string | null {
  const shown = findings.filter((f) => f.verdict !== "alive").sort(compareFindings);
  const lockChanges = o.lockChanges ?? [];
  if (shown.length === 0 && lockChanges.length === 0) return null;
  const decided = shown.filter((f) => f.verdict !== "unknown");
  const unknown = shown.filter((f) => f.verdict === "unknown");

  const head: string[] = [SUMMARY_MARKER, "## Link Necromancer", ""];
  if (decided.length > 0) {
    const counts = DECIDED.map((v) => [v, decided.filter((f) => f.verdict === v).length] as const)
      .filter(([, n]) => n > 0)
      .map(([v, n]) => `${n} ${v}`);
    const rc = decided.filter((f) => runsCodeOf(f).length > 0).length;
    head.push(
      `Found ${plural(decided.length, "link problem", "link problems")} in the changed lines: ${counts.join(", ")}.${
        rc > 0 ? ` ${plural(rc, "of them runs", "of them run")} code.` : ""
      }`,
      "",
      "| Verdict | Location | URL | Reason | Confidence | Suggested fix |",
      "| --- | --- | --- | --- | --- | --- |",
    );
  } else {
    head.push("No dead links found in the changed lines.");
  }

  const searched = o.searched ?? new Set<Finding>();
  const rows = decided.flatMap((f) => rowsFor(f, searched));

  const notes: string[] = [];
  const unsearched = decided.filter((f) => f.fixes.length === 0 && !searched.has(f)).length;
  if (unsearched > 0) {
    notes.push(
      `${plural(unsearched, "link problem was", "link problems were")} not searched for a fix: the search covers a limited number of findings and stops at a time limit. \`necro fix --dry-run\` searches every finding.`,
    );
  }
  const { error, warning } = o.omittedAnnotations;
  if (error > 0 || warning > 0) {
    const parts: string[] = [];
    if (error > 0) parts.push(plural(error, "error annotation", "error annotations"));
    if (warning > 0) parts.push(plural(warning, "warning annotation", "warning annotations"));
    notes.push(
      `${parts.join(" and ")} were not shown on the diff (at most 10 per level); every finding is listed here.`,
    );
  }
  if (o.hiddenOccurrences > 0) {
    notes.push(
      `${plural(o.hiddenOccurrences, "occurrence", "occurrences")} hidden by the baseline (\`.necromancer/baseline.json\` at the base commit).`,
    );
  }

  const tail: string[] = [...undecidedList(unknown), ...lockChangeList(lockChanges)];
  if (notes.length > 0) tail.push("", ...notes);
  tail.push("", `[Workflow run](${o.runUrl})`);

  return fitBody(head.join("\n"), rows, tail.join("\n"), o.runUrl);
}

/** Body used to update an existing Summary_Comment when nothing is left to report. */
export function renderAllClear(runUrl: string): string {
  return [
    SUMMARY_MARKER,
    "## Link Necromancer",
    "",
    "All clear: no link problems in the changed lines.",
    "",
    `[Workflow run](${runUrl})`,
  ].join("\n");
}
