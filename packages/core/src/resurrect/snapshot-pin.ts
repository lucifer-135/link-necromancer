/**
 * Source 6: Wayback snapshot pin, plus the vampire fallback.
 *
 * - `ghost`: the 200 capture closest to linkedAt (newest when unknown), 0.90.
 * - `zombie/content-drift`: only when `fix.pinDrift` is true; pins the séance
 *   snapshot, else the capture closest to linkedAt. Without either, nothing,
 *   because the newest capture of a drifted page is the drifted content.
 * - `vampire`: the last 200 capture before the domain changed hands (the RDAP
 *   registration date when it is after linkedAt, else linkedAt); when there
 *   is none, `unlink`. For `page-hijacked`, the séance's capture, which was
 *   checked not to be spam. The
 *   confidence never exceeds the finding's own, so an unverified vampire
 *   (0.6) is not applied at the default `fix.minConfidence`.
 *
 * A capture counts as verified when the CDX lists it with status 200 and a
 * well-formed timestamp. Pins point at web.archive.org, so they are not sent
 * through the target verifier.
 */

import type { CdxQueryOptions } from "../ports/index.js";
import type { FixCandidate } from "../types.js";
import type { FixSourceFn, ResurrectContext } from "./types.js";
import { cdxQuery, isValidTimestamp, snapshotUrl, toCdxTimestamp } from "./archive.js";
import { contextLinkedAt, contextTakeoverDate, parseHttpUrl, withFindingFragment } from "./url-utils.js";

export const SNAPSHOT_PIN_CONFIDENCE = 0.9;

async function findCapture(ctx: ResurrectContext, options: CdxQueryOptions): Promise<{ timestamp: string; url: string } | null> {
  const original = ctx.finding.canonicalUrl;
  const captures = await cdxQuery(ctx, original, { statusFilter: [200], limit: 1, ...options });
  for (const c of captures) {
    if (c.status !== 200 || !isValidTimestamp(c.timestamp)) continue;
    if (options.before && c.timestamp >= toCdxTimestamp(options.before)) continue;
    const url = parseHttpUrl(c.url)?.toString() ?? original;
    return { timestamp: c.timestamp, url };
  }
  return null;
}

function pin(ctx: ResurrectContext, timestamp: string, url: string, confidence: number): FixCandidate {
  return {
    url: withFindingFragment(snapshotUrl(timestamp, url), ctx.finding),
    confidence,
    source: "snapshot-pin",
    autoApply: true,
  };
}

function nearLinkedAt(linkedAt: Date | undefined): CdxQueryOptions {
  return linkedAt ? { nearDate: linkedAt, sort: "closest" } : { sort: "newest" };
}

async function vampireFix(ctx: ResurrectContext): Promise<FixCandidate> {
  const { finding } = ctx;
  const confidence = Math.min(SNAPSHOT_PIN_CONFIDENCE, finding.confidence);
  // A hijacked page: the séance's archived copy is the one shown not to be spam.
  const seanceTs = finding.evidence.seance?.snapshotTimestamp;
  if (finding.reasonCode === "page-hijacked" && seanceTs !== undefined && isValidTimestamp(seanceTs)) {
    return pin(ctx, seanceTs, finding.canonicalUrl, confidence);
  }
  const takeover = contextTakeoverDate(ctx) ?? contextLinkedAt(ctx);
  if (takeover) {
    try {
      const capture = await findCapture(ctx, { before: takeover, sort: "newest" });
      if (capture) return pin(ctx, capture.timestamp, capture.url, confidence);
    } catch {
      // fall through to unlink
    }
  }
  return { url: "", confidence: finding.confidence, source: "unlink", autoApply: true };
}

export const snapshotPin: FixSourceFn = async (ctx) => {
  const { finding } = ctx;
  const linkedAt = contextLinkedAt(ctx);

  if (finding.verdict === "vampire") return vampireFix(ctx);

  if (finding.verdict === "ghost") {
    const capture = await findCapture(ctx, nearLinkedAt(linkedAt));
    return capture ? pin(ctx, capture.timestamp, capture.url, SNAPSHOT_PIN_CONFIDENCE) : null;
  }

  if (finding.verdict === "zombie" && finding.reasonCode === "content-drift") {
    if (!ctx.fix.pinDrift) return null;
    const seanceTs = finding.evidence.seance?.snapshotTimestamp;
    if (seanceTs && isValidTimestamp(seanceTs)) {
      return pin(ctx, seanceTs, finding.canonicalUrl, SNAPSHOT_PIN_CONFIDENCE);
    }
    if (!linkedAt) return null;
    const capture = await findCapture(ctx, nearLinkedAt(linkedAt));
    return capture ? pin(ctx, capture.timestamp, capture.url, SNAPSHOT_PIN_CONFIDENCE) : null;
  }

  return null;
};
