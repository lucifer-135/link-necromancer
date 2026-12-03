/** Plain-text report of an accuracy run. */

import type { AccuracyReport } from "./run.js";

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)} %`;
}

export function formatReport(report: AccuracyReport): string {
  const mark = report.draft ? "DRAFT " : "";
  const { measures } = report;
  const lines: string[] = [];
  if (report.draft) {
    lines.push("DRAFT run: the entries are not all confirmed by hand. No figure below is a measured result.");
    lines.push("");
  }
  lines.push(
    `False dead rate: ${mark}${percent(measures.falseDeadRate)} (${measures.falseDead} of ${measures.aliveLabelled} entries labelled alive)`,
  );
  lines.push("");
  lines.push("Share of each verdict that matched the label:");
  const width = Math.max(...measures.perVerdict.map((v) => v.verdict.length));
  for (const row of measures.perVerdict) {
    lines.push(
      `  ${row.verdict.padEnd(width)}  ${String(row.results).padStart(3)} results  ${String(row.matched).padStart(3)} matched  ${mark}${percent(row.share)}`,
    );
  }
  lines.push("");
  lines.push(`Run time: ${mark}${(report.runTimeMs / 1000).toFixed(1)} s for ${report.linkCount} links`);
  lines.push(`Date: ${report.date}`);
  lines.push(`Commit: ${report.commit}`);
  if (measures.mismatches.length > 0) {
    lines.push("");
    lines.push("Results that differ from the label:");
    for (const m of measures.mismatches) {
      lines.push(`  ${m.url}: labelled ${m.expected}, got ${m.got}/${m.reasonCode}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
