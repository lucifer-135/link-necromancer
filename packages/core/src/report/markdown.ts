/**
 * Markdown report formatter (R13.3).
 *
 * Findings whose links run code come first under "Runs code", each with a
 * `Runs code: <kinds>` label (unbreakable-links R9). The other findings are
 * grouped by verdict in precedence order, so vampire findings come next.
 * Each entry shows the POSIX path and line of every
 * occurrence, the URL, the reason code and the confidence, plus the best
 * fix when there is one. Unverified findings carry an `[unverified]` marker.
 * Notes follow: the GitHub owner warning, the drift source, and the
 * missing-history sentence.
 *
 * URLs are written as code spans, never as links, so a reader cannot click
 * through to a vampire domain from the report. File names and URLs pass
 * through `code()`, which replaces line breaks and control characters, so a
 * hostile name cannot forge a heading, a table or another entry.
 */

import type { NecroConfig } from "../config.js";
import type { Finding, FixCandidate } from "../types.js";
import { VERDICT_PRECEDENCE, type Verdict } from "../verdicts.js";
import { findingUrl, toPosixPath } from "./paths.js";
import { runsCode, sortFindings } from "./order.js";
import { findingNotes, runsCodeLabel } from "./summary.js";

const HEADINGS: Record<Verdict, string> = {
  vampire: "Vampire",
  ghost: "Ghost",
  zombie: "Zombie",
  wanderer: "Wanderer",
  alive: "Alive",
  unknown: "Unknown",
};

export function formatMarkdown(findings: Finding[], _config?: NecroConfig): string {
  const lines: string[] = ["# Link Necromancer report", ""];

  if (findings.length === 0) {
    lines.push("No findings.", "");
    return lines.join("\n");
  }

  const sorted = sortFindings(findings);
  const codeRunning = sorted.filter(runsCode);
  const groups = new Map<Verdict, Finding[]>();
  for (const f of sorted) {
    if (runsCode(f)) continue;
    const group = groups.get(f.verdict) ?? [];
    group.push(f);
    groups.set(f.verdict, group);
  }

  const counts = new Map<Verdict, number>();
  for (const f of findings) counts.set(f.verdict, (counts.get(f.verdict) ?? 0) + 1);
  const summary = VERDICT_PRECEDENCE.filter((v) => counts.has(v))
    .map((v) => `${counts.get(v)!} ${v}`)
    .join(", ");
  lines.push(`${findings.length} ${findings.length === 1 ? "finding" : "findings"}: ${summary}.`, "");

  // Links that run code come first, whatever their verdict (R9.1).
  if (codeRunning.length > 0) {
    lines.push(`## Runs code (${codeRunning.length})`, "");
    for (const f of codeRunning) lines.push(...entry(f));
    lines.push("");
  }
  for (const verdict of VERDICT_PRECEDENCE) {
    const group = groups.get(verdict);
    if (!group) continue;
    lines.push(`## ${HEADINGS[verdict]} (${group.length})`, "");
    for (const f of group) lines.push(...entry(f));
    lines.push("");
  }
  return lines.join("\n");
}

function entry(f: Finding): string[] {
  const locations = f.occurrences.map((o) => code(`${toPosixPath(o.file)}:${o.line}`));
  const url = f.occurrences[0]?.url ?? findingUrl(f.canonicalUrl, f.fragment);
  const where = locations.length > 0 ? `${locations.join(", ")}: ` : "";
  const marker = f.unverified ? " **[unverified]**" : "";
  const status = f.evidence.httpStatus !== undefined ? `, HTTP ${f.evidence.httpStatus}` : "";
  const label = runsCodeLabel(f);
  const lead = label === undefined ? "" : `**${label}** `;
  const out = [
    `- ${lead}${where}${code(url)} (${code(`${f.verdict}/${f.reasonCode}`)}, confidence ${f.confidence.toFixed(2)}${status})${marker}`,
  ];
  if (f.evidence.finalUrl !== undefined) out.push(`  - Redirects to ${code(f.evidence.finalUrl)}`);
  for (const note of findingNotes(f)) out.push(`  - ${note}`);
  const fix = bestFix(f.fixes);
  if (fix) {
    const target = fix.source === "unlink" ? "remove the link, keep the text" : code(fix.url);
    const manual = label === undefined ? "" : "; suggestion only, a link that runs code is never fixed automatically";
    out.push(`  - Fix: ${target} (${fix.source}, confidence ${fix.confidence.toFixed(2)}${manual})`);
  }
  return out;
}

function bestFix(fixes: FixCandidate[]): FixCandidate | undefined {
  let best: FixCandidate | undefined;
  for (const f of fixes) if (!best || f.confidence > best.confidence) best = f;
  return best;
}

/**
 * Markdown code span that stays inert and on one line whatever it holds.
 *
 * File names and URLs come from the scanned repository, so they may contain
 * line breaks or control characters that would end the list entry and start
 * a forged heading, table or entry. CR, LF, TAB and the other line
 * separators (VT, FF, NEL, U+2028, U+2029) become spaces. Other C0 and C1
 * controls, DEL and bidirectional formatting characters become U+FFFD. The
 * fence is one backtick longer than the longest backtick run inside, with a
 * space of padding when the value holds a backtick. With no line break left,
 * a `|` cannot start a table and stays literal inside the span.
 */
function code(text: string): string {
  let clean = "";
  let longest = 0;
  let run = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 96) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
    clean += isLineBreak(c) ? " " : isControl(c) ? "\uFFFD" : ch;
  }
  if (clean === "") return "` `";
  const fence = "`".repeat(longest + 1);
  return longest === 0 ? `${fence}${clean}${fence}` : `${fence} ${clean} ${fence}`;
}

/** TAB, LF, VT, FF, CR, NEL, LINE SEPARATOR, PARAGRAPH SEPARATOR. */
function isLineBreak(c: number): boolean {
  return (c >= 9 && c <= 13) || c === 0x85 || c === 0x2028 || c === 0x2029;
}

/** C0 and C1 controls, DEL, and bidirectional formatting characters. */
function isControl(c: number): boolean {
  return (
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x061c ||
    c === 0x200e ||
    c === 0x200f ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069)
  );
}
