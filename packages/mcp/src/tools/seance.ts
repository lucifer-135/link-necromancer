/**
 * `seance` (requirements R4.1-R4.4, R8.2): the live page against its Wayback
 * capture nearest to a date. The only tool that returns page-derived text,
 * and only as a short, sanitized, labelled diff.
 */
import { DEFAULT_NECRO_CONFIG } from "@link-necromancer/core";
import { fitSeance } from "../output/budget.js";
import { DropCounter, toLinkReport } from "../output/report.js";
import { sanitizeTextDetailed } from "../output/sanitize.js";
import type { SeanceOutput } from "../output/types.js";
import { untrusted, type UntrustedText } from "../output/untrusted.js";
import type { ToolContext } from "./context.js";
import { validateArgs } from "./validate.js";

export const DIFF_MAX_LINES = 40;
export const DIFF_MAX_LINE = 160;
export const DIFF_MAX_TOTAL = 2000;
const CDX_TIMESTAMP = /^\d{14}$/;

function cut(line: string, max: number): string {
  if (line.length <= max) return line;
  let end = 0;
  for (const ch of line) {
    if (end + ch.length > max) break;
    end += ch.length;
  }
  return line.slice(0, end);
}

/**
 * Added and removed text of `wordDiff` as Untrusted_Text with the snapshot
 * URL as its source: at most 40 lines of at most 160 characters and 2,000
 * characters in total. Null when the source URL is not usable.
 *
 * Core's diff has one word per line, so each run of consecutive added (or
 * removed) lines becomes one output line, its words joined by spaces. The
 * run is sanitized as a whole, which lets the instruction filter see phrases
 * instead of single words. Context lines and headers are never included.
 */
export function shortDiff(wordDiff: string, snapshotUrl: string): UntrustedText | null {
  const lines: string[] = [];
  let total = 0;
  let truncated = false;
  let redactions = 0;
  let full = false;

  const emit = (sign: string, words: string[]): void => {
    if (full || words.length === 0) return;
    const clean = sanitizeTextDetailed(words.join(" "), DIFF_MAX_LINE * 4);
    const body = clean.text.replace(/\n+/g, " ").trim();
    if (body === "") return;
    if (lines.length >= DIFF_MAX_LINES) {
      truncated = true;
      full = true;
      return;
    }
    redactions += clean.redactions;
    let line = `${sign}${body}`;
    if (clean.truncated || line.length > DIFF_MAX_LINE) truncated = true;
    line = cut(line, DIFF_MAX_LINE);
    const sep = lines.length === 0 ? 0 : 1;
    if (total + sep + line.length > DIFF_MAX_TOTAL) {
      truncated = true;
      full = true;
      const room = DIFF_MAX_TOTAL - total - sep;
      if (room > 1) lines.push(cut(line, room));
      return;
    }
    lines.push(line);
    total += sep + line.length;
  };

  let runSign = "";
  let run: string[] = [];
  const flush = (): void => {
    emit(runSign, run);
    run = [];
    runSign = "";
  };
  for (const raw of wordDiff.split("\n")) {
    if (full) break;
    const sign = raw[0];
    const changed = (sign === "+" || sign === "-") && !raw.startsWith("+++") && !raw.startsWith("---");
    if (!changed) {
      flush();
      continue;
    }
    if (sign !== runSign) flush();
    runSign = sign;
    // A single word can be long; bound the run so sanitizing stays cheap.
    if (run.join(" ").length <= DIFF_MAX_LINE * 4) run.push(raw.slice(1).replace(/\r$/, ""));
    else truncated = true;
  }
  flush();
  return untrusted(snapshotUrl, lines.join("\n"), DIFF_MAX_TOTAL, { truncated, redactions });
}

export async function seanceTool(rawArgs: unknown, ctx: ToolContext, signal: AbortSignal): Promise<SeanceOutput> {
  const args = validateArgs("seance", rawArgs);
  const driftThreshold = DEFAULT_NECRO_CONFIG.seance.driftThreshold ?? 0.6;
  const [finding] = await ctx.core.checkUrls(
    [{ url: args.url, linkedAt: args.date }],
    { seance: { enabled: true, driftThreshold, maxLinks: 1 } },
    ctx.ports,
    ctx.shared.forCall(signal),
  );
  if (finding === undefined) throw new Error("core returned no finding");
  const drops = new DropCounter();
  const link = toLinkReport(args.url, finding, drops);
  const seance = finding.evidence.seance;
  if (seance === undefined) {
    const reason: SeanceOutput["reason"] = finding.evidence.httpStatus === 200 ? "no-capture" : "live-not-ok";
    return fitSeance({
      link,
      ran: false,
      reason,
      driftThreshold,
      truncated: false,
      droppedUrls: drops.count,
    });
  }
  const out: SeanceOutput = {
    link,
    ran: true,
    drift: seance.drift,
    driftThreshold,
    drifted: seance.drift >= driftThreshold,
    truncated: false,
    droppedUrls: drops.count,
  };
  if (CDX_TIMESTAMP.test(seance.snapshotTimestamp)) out.snapshotTimestamp = seance.snapshotTimestamp;
  // link.evidence.seance holds the sanitized snapshot URL when it was usable (already counted otherwise).
  const snapshotUrl = link.evidence.seance?.snapshotUrl;
  if (snapshotUrl !== undefined) {
    out.snapshotUrl = snapshotUrl;
    const diff = shortDiff(seance.wordDiff, snapshotUrl);
    if (diff !== null) {
      out.diff = diff;
      if (diff.truncated) out.truncated = true;
    }
  }
  return fitSeance(out);
}
