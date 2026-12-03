/**
 * Source 1: live permanent redirect.
 *
 * GETs the original URL through the verifier. When every hop is a 301/308,
 * the destination stays on the same registrable domain, is not the site root,
 * and itself verifies `alive`, the destination is proposed at 0.98.
 */

import type { FixCandidate } from "../types.js";
import type { FixSourceFn } from "./types.js";
import { isAcceptableTarget, registrableDomain, withFindingFragment } from "./url-utils.js";

export const LIVE_REDIRECT_CONFIDENCE = 0.98;

export const liveRedirect: FixSourceFn = async (ctx) => {
  const { finding } = ctx;
  // The site root is never the right fix for a deep link.
  if (finding.reasonCode === "redirect-to-root") return null;

  const original = finding.canonicalUrl;
  const first = await ctx.verify(original);
  if (!first || first.redirectChain.length === 0) return null;
  if (!first.redirectChain.every((hop) => hop.status === 301 || hop.status === 308)) return null;

  const dest = first.finalUrl;
  const originalDomain = registrableDomain(original);
  if (originalDomain === null || registrableDomain(dest) !== originalDomain) return null;
  if (!(await isAcceptableTarget(ctx, dest))) return null;

  const candidate: FixCandidate = {
    url: withFindingFragment(dest, finding),
    confidence: LIVE_REDIRECT_CONFIDENCE,
    source: "live-redirect",
    autoApply: true,
  };
  return candidate;
};
