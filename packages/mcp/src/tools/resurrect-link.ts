/**
 * `resurrect_link` (requirements R3.1-R3.5): the best replacement for a
 * broken, hijacked or moved URL, and up to 5 alternatives, in core's order.
 */
import { resolveConfig } from "@link-necromancer/core";
import { fitResurrectLink } from "../output/budget.js";
import { DropCounter, MAX_ALTERNATIVES, guardVampireFixes, toFixReport, toLinkReport } from "../output/report.js";
import type { FixReport, ResurrectLinkOutput } from "../output/types.js";
import { checkOne } from "./check-link.js";
import type { ToolContext } from "./context.js";
import { validateArgs } from "./validate.js";

export async function resurrectLink(
  rawArgs: unknown,
  ctx: ToolContext,
  signal: AbortSignal,
): Promise<ResurrectLinkOutput> {
  const args = validateArgs("resurrect_link", rawArgs);
  const finding = await checkOne(args, ctx, signal);
  const drops = new DropCounter();
  const link = toLinkReport(args.url, finding, drops);
  if (finding.verdict === "alive" || finding.verdict === "unknown") {
    return fitResurrectLink({ link, best: null, alternatives: [], droppedUrls: drops.count });
  }
  const candidates = await ctx.core.resurrect(finding, ctx.ports, resolveConfig({}), {
    scheduler: ctx.shared.scheduler,
    signal,
    ...(args.linkedAt !== undefined ? { linkedAt: args.linkedAt } : {}),
  });
  const reports: FixReport[] = [];
  for (const fix of guardVampireFixes(args.url, finding.verdict, candidates)) {
    const report = toFixReport(fix, drops);
    if (report !== null) reports.push(report);
  }
  return fitResurrectLink({
    link,
    best: reports[0] ?? null,
    alternatives: reports.slice(1, 1 + MAX_ALTERNATIVES),
    droppedUrls: drops.count,
  });
}
