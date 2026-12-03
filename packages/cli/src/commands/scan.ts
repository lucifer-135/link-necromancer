/**
 * `necro scan`: report every link problem; exit 1 when core `shouldFail`
 * says the visible findings meet the failure threshold.
 */

import path from "node:path";
import { formatReport, shouldFail } from "@link-necromancer/core";
import type { Command } from "../args.js";
import type { ExitCode } from "../main.js";
import { writeReport } from "../output.js";
import { formatPretty, shouldColor } from "../pretty.js";
import { prepare, type CommandContext } from "./prepare.js";

type ScanCommand = Extract<Command, { name: "scan" }>;

/** Diagnostic for occurrences hidden by the baseline; empty when none. */
export function hiddenNote(hidden: number): string | undefined {
  if (hidden === 0) return undefined;
  return `necro: ${hidden} ${hidden === 1 ? "occurrence" : "occurrences"} hidden by the baseline (.necromancer/baseline.json); run with --no-baseline to show ${hidden === 1 ? "it" : "them"}.`;
}

export async function scanCommand(cmd: ScanCommand, ctx: CommandContext): Promise<ExitCode> {
  const p = await prepare(
    {
      paths: cmd.paths,
      seance: cmd.seance,
      baseline: cmd.baseline,
      ...(cmd.changedSince !== undefined ? { changedSince: cmd.changedSince } : {}),
      ...(cmd.failOn !== undefined ? { failOn: cmd.failOn } : {}),
    },
    ctx,
  );

  const { stdout, env } = ctx.deps;
  let text: string;
  if (cmd.format === "pretty") {
    const toTerminal = cmd.output === undefined;
    const columns = (stdout as { columns?: unknown }).columns;
    text = formatPretty(p.visible, {
      color: toTerminal && shouldColor(stdout, env),
      hidden: p.hiddenOccurrences,
      skippedSeance: p.result.skippedSeanceCount,
      fixesSearched: false,
      ...(toTerminal && stdout.isTTY === true && typeof columns === "number" ? { width: columns } : {}),
    });
  } else {
    text = formatReport(p.visible, cmd.format, p.config);
  }

  const note = hiddenNote(p.hiddenOccurrences);
  if (note !== undefined) ctx.warn(note);
  await writeReport(text, {
    stdout,
    ...(cmd.output !== undefined ? { file: path.resolve(ctx.root, cmd.output) } : {}),
  });
  return shouldFail(p.visible, p.config) ? 1 : 0;
}
