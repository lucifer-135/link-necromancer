/**
 * `check_link` (requirements R2.1-R2.5): one URL, its verdict and evidence.
 *
 * `checkUrls` is used instead of `checkUrl` because only a CheckTarget
 * carries `linkedAt`, which enables the re-registration check and the séance.
 */
import { DEFAULT_NECRO_CONFIG, type Finding } from "@link-necromancer/core";
import { fitCheckLink } from "../output/budget.js";
import { DropCounter, toLinkReport } from "../output/report.js";
import type { CheckLinkOutput } from "../output/types.js";
import type { ToolContext } from "./context.js";
import { validateArgs, type LinkArgs } from "./validate.js";

/** Runs core's check for one URL with the shared runtime. */
export async function checkOne(args: LinkArgs, ctx: ToolContext, signal: AbortSignal): Promise<Finding> {
  const [finding] = await ctx.core.checkUrls(
    [{ url: args.url, ...(args.linkedAt !== undefined ? { linkedAt: args.linkedAt } : {}) }],
    { seance: { ...DEFAULT_NECRO_CONFIG.seance, maxLinks: 1 } },
    ctx.ports,
    ctx.shared.forCall(signal),
  );
  if (finding === undefined) throw new Error("core returned no finding");
  return finding;
}

export async function checkLink(rawArgs: unknown, ctx: ToolContext, signal: AbortSignal): Promise<CheckLinkOutput> {
  const args = validateArgs("check_link", rawArgs);
  const finding = await checkOne(args, ctx, signal);
  const drops = new DropCounter();
  const link = toLinkReport(args.url, finding, drops);
  return fitCheckLink({ link, droppedUrls: drops.count });
}
