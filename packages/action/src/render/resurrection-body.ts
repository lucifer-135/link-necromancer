/**
 * Renders the Resurrection_PR title and body for `patrol` mode, and the
 * review list that also goes to the step summary when nothing was applied.
 *
 * The body starts with the hidden marker, then the evidence table (one row
 * per applied fix), then the review list: findings that run code, then
 * vampires, then every other finding whose suggested fix was not applied.
 * Every value from a scanned file, a page or a fix candidate goes through
 * the Sanitizer.
 */

import { runsCodeOf, type AppliedFix, type Finding, type FixCandidate } from "@link-necromancer/core/pure";
import { bestFix, byCode, compareFindings, findingUrl, sortedOccurrences } from "./pr-comment.js";
import { cell, code, confidence, fitBody } from "./sanitize.js";

export const RESURRECTION_MARKER = "<!-- link-necromancer:resurrection -->";

const MAX_REVIEW = 50;
const DEAD = new Set(["vampire", "ghost", "zombie", "wanderer"]);

export function resurrectionTitle(n: number): string {
  return `Resurrection: ${n} links restored`;
}

function wasApplied(f: Finding, applied: readonly AppliedFix[]): boolean {
  return f.occurrences.some((o) =>
    applied.some((a) => a.file === o.file && a.line === o.line && (a.oldUrl === o.rawUrl || a.oldUrl === o.url)),
  );
}

/** Why the best suggestion for `f` was not applied automatically. */
function whyNotApplied(f: Finding, fix: FixCandidate, minConfidence: number): string {
  if (runsCodeOf(f).length > 0) return "links that run code are never changed automatically";
  if (f.reasonCode === "namespace-available") return "the owner check is unverified";
  if (f.occurrences.every((o) => o.kind === "bare-url")) return "bare URL in text, not rewritten automatically";
  if (!fix.autoApply) return "suggestion only, needs review";
  if (fix.confidence < minConfidence) return `confidence below ${confidence(minConfidence)}`;
  return "not applied";
}

/** Review order: code-running first, then vampires, then the rest by precedence. */
function compareReview(a: Finding, b: Finding): number {
  const rc = Number(runsCodeOf(b).length > 0) - Number(runsCodeOf(a).length > 0);
  if (rc !== 0) return rc;
  const v = Number(b.verdict === "vampire") - Number(a.verdict === "vampire");
  return v || compareFindings(a, b);
}

/** Findings a person should look at, in review order. */
export function reviewFindings(findings: readonly Finding[], applied: readonly AppliedFix[]): Finding[] {
  return findings
    .filter((f) => DEAD.has(f.verdict))
    .filter(
      (f) =>
        f.verdict === "vampire" ||
        runsCodeOf(f).length > 0 ||
        (f.fixes.length > 0 && !wasApplied(f, applied)),
    )
    .sort(compareReview);
}

/** Markdown lines of the review list; empty when there is nothing to review. */
export function renderReviewList(
  findings: readonly Finding[],
  applied: readonly AppliedFix[],
  minConfidence: number,
): string[] {
  const items = reviewFindings(findings, applied);
  if (items.length === 0) return [];
  const lines = ["### Needs review", "", "These were not changed automatically. Code-running links and vampires come first.", ""];
  for (const f of items.slice(0, MAX_REVIEW)) {
    const occ = sortedOccurrences(f)[0];
    const where = occ ? `${code(`${occ.file}:${occ.line}`)} ` : "";
    const kinds = runsCodeOf(f);
    const label = kinds.length > 0 ? ` **Runs code: ${kinds.join(", ")}**` : "";
    const fix = bestFix(f.fixes);
    let suggestion = "no fix found";
    if (fix) {
      const target = fix.source === "unlink" ? "remove the link, keep the text" : code(fix.url);
      suggestion = `suggested ${target} (${fix.source}, ${confidence(fix.confidence)}): ${whyNotApplied(f, fix, minConfidence)}`;
    }
    lines.push(
      `- ${f.verdict}/${f.reasonCode}${label} ${where}${code(occ ? occ.url : findingUrl(f))}: ${suggestion}`,
    );
  }
  if (items.length > MAX_REVIEW) lines.push(`- …and ${items.length - MAX_REVIEW} more`);
  return lines;
}

function evidenceRow(a: AppliedFix): string {
  const next = a.source === "unlink" ? "(link removed, text kept)" : cell(a.newUrl);
  return `| ${a.verdict} | ${cell(`${a.file}:${a.line}`)} | ${cell(a.oldUrl)} | ${next} | ${a.source} | ${confidence(a.confidence)} |`;
}

export function renderResurrectionBody(
  applied: readonly AppliedFix[],
  findings: readonly Finding[],
  o: { runUrl: string; minConfidence: number },
): string {
  const sorted = [...applied].sort((a, b) => byCode(a.file, b.file) || a.line - b.line);
  const review = renderReviewList(findings, applied, o.minConfidence);
  const tail = [...(review.length > 0 ? ["", ...review] : []), "", `[Workflow run](${o.runUrl})`].join("\n");
  if (sorted.length === 0) {
    const head = [
      RESURRECTION_MARKER,
      "## Link Necromancer: Resurrection",
      "",
      "The latest patrol run found no new fix to apply. The commits on this branch are unchanged.",
    ].join("\n");
    return fitBody(head, [], tail, o.runUrl);
  }
  const head = [
    RESURRECTION_MARKER,
    "## Link Necromancer: Resurrection",
    "",
    `This pull request restores ${sorted.length} ${sorted.length === 1 ? "link" : "links"}. Each change replaces only the URL; nothing else in the file changes.`,
    "",
    "| Verdict | file:line | Old URL | New URL | Source | Confidence |",
    "| --- | --- | --- | --- | --- | --- |",
  ].join("\n");
  return fitBody(head, sorted.map(evidenceRow), tail, o.runUrl);
}
