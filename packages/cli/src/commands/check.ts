/**
 * `necro check <url>`: the full evidence for one URL, plus fix candidates
 * when the verdict is a decided problem.
 */

import { checkUrls, createResurrectCache, resurrect, shouldFail, type CheckTarget, type FixCandidate } from "@link-necromancer/core";
import type { Command } from "../args.js";
import type { ExitCode } from "../main.js";
import { writeReport } from "../output.js";
import { formatCheck, shouldColor } from "../pretty.js";
import { runtimeFor, type CommandContext } from "./prepare.js";

type CheckCommand = Extract<Command, { name: "check" }>;

export async function checkCommand(cmd: CheckCommand, ctx: CommandContext): Promise<ExitCode> {
  const config = ctx.config;
  const { cache, scheduler, lockReference } = await runtimeFor(ctx);
  const target: CheckTarget = { url: cmd.url, ...(cmd.linkedAt !== undefined ? { linkedAt: cmd.linkedAt } : {}) };
  const [finding] = await checkUrls(
    [target],
    {
      seance: config.seance,
      timeoutMs: config.timeoutMs,
      ignoreUrls: config.ignoreUrls,
      concurrency: config.concurrency,
    },
    ctx.ports,
    { ...(cache ? { cache } : {}), ...(scheduler ? { scheduler } : {}), ...(lockReference ? { lockReference } : {}) },
  );
  if (finding === undefined) throw new Error("core checkUrls returned no finding");

  let fixes: readonly FixCandidate[] = finding.fixes;
  if (finding.verdict !== "alive" && finding.verdict !== "unknown" && fixes.length === 0) {
    fixes = await resurrect(finding, ctx.ports, config, { scheduler: ctx.scheduler, cache: createResurrectCache() });
  }
  const text = formatCheck(finding, fixes, { color: shouldColor(ctx.deps.stdout, ctx.deps.env) });
  await writeReport(text, { stdout: ctx.deps.stdout });
  return shouldFail([{ ...finding, fixes: [...fixes] }], config) ? 1 : 0;
}
