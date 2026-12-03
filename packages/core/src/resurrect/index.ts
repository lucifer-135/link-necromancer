/**
 * Resurrector: finds and ranks fix candidates for a broken finding.
 *
 * Pipeline order for `ghost` and `zombie`:
 *   live-redirect → archived-redirect → github-rename → github-move →
 *   sitemap → snapshot-pin
 * `wanderer` tries only live-redirect; `vampire` only gets the pre-takeover
 * pin or `unlink`; `alive` and `unknown` get nothing.
 *
 * Every applicable source runs. The first verified candidate in pipeline
 * order is returned first; the rest follow sorted by confidence descending,
 * ties broken by pipeline order. For `ghost`, the snapshot pin is offered
 * only when neither redirect source produced an auto-applicable candidate.
 * Errors in a source are absorbed so the other sources still contribute.
 *
 * `options.cache` shares robots.txt, sitemap and GitHub lookups across the
 * findings of one scan.
 *
 * Every candidate for a finding whose link runs code, or for
 * `namespace-available`, has `autoApply: false`.
 */

import type { NecroConfig } from "../config.js";
import { resolveConfig } from "../config.js";
import type { Ports } from "../ports/index.js";
import { Scheduler } from "../scheduler/index.js";
import type { FixCandidate, FixSource, Finding } from "../types.js";
import { liveRedirect } from "./live-redirect.js";
import { archivedRedirect } from "./archived-redirect.js";
import { githubRename } from "./github-rename.js";
import { githubMove } from "./github-move.js";
import { sitemapMatch } from "./sitemap.js";
import { snapshotPin } from "./snapshot-pin.js";
import { createTargetVerifier } from "../check/index.js";
import { registrableDomain, urlKey } from "./url-utils.js";
import type { FixSourceFn, ResurrectContext, ResurrectOptions, TargetCheck } from "./types.js";
import { createResurrectCache } from "./cache.js";
import { runsCode } from "../report/order.js";

export type { TargetCheck, VerifyTarget, ResurrectOptions, ResurrectContext, ResurrectCache } from "./types.js";
export { createResurrectCache } from "./cache.js";

/** Matches DEFAULT_NECRO_CONFIG.fix.minConfidence, whose type is optional. */
const DEFAULT_MIN_CONFIDENCE = 0.9;

/** Tie-break order; `unlink` shares snapshot-pin's slot as the vampire fallback. */
const SOURCE_ORDER: Record<FixSource, number> = {
  "live-redirect": 0,
  "archived-redirect": 1,
  "github-rename": 2,
  "github-move": 3,
  sitemap: 4,
  "snapshot-pin": 5,
  unlink: 5,
};

/** Builds the per-call context, wiring the verifier with caching and vampire tracking. */
export function createResurrectContext(
  finding: Finding,
  ports: Ports,
  config: NecroConfig,
  options: ResurrectOptions = {},
): ResurrectContext {
  const resolved = resolveConfig(config);
  const scheduler =
    options.scheduler ??
    new Scheduler({
      globalConcurrency: resolved.concurrency.global,
      perHostConcurrency: resolved.concurrency.perHost,
    });

  // The default verifier is the full classifier, so no fix points at a
  // parked, hijacked, soft-404 or dead page.
  const verifyTarget =
    options.verifyTarget ??
    createTargetVerifier(ports, config, { scheduler, ...(options.signal ? { signal: options.signal } : {}) });

  const vampireDomains = new Set<string>();
  const cache = new Map<string, Promise<TargetCheck | null>>();

  const record = (result: TargetCheck, url: string): TargetCheck => {
    if (result.verdict === "vampire") {
      for (const u of [url, result.finalUrl]) {
        const d = registrableDomain(u);
        if (d !== null) vampireDomains.add(d);
      }
    }
    return result;
  };

  const verify = (url: string): Promise<TargetCheck | null> => {
    let pending = cache.get(url);
    if (!pending) {
      pending = verifyTarget(url).then(
        (r) => record(r, url),
        () => null,
      );
      cache.set(url, pending);
    }
    return pending;
  };

  return {
    finding,
    ports,
    fix: {
      minConfidence: resolved.fix.minConfidence ?? DEFAULT_MIN_CONFIDENCE,
      pinDrift: resolved.fix.pinDrift === true,
    },
    scheduler,
    ...(options.signal ? { signal: options.signal } : {}),
    cache: options.cache ?? createResurrectCache(),
    ...(options.linkedAt !== undefined && finding.occurrences.length === 0 ? { linkedAt: options.linkedAt } : {}),
    vampireDomains,
    verify,
  };
}

/**
 * Orders candidates: the first (pipeline winner) stays first, the rest are
 * sorted by confidence descending then pipeline order. Duplicate URLs keep
 * their first occurrence, and any candidate on a vampire domain is dropped.
 */
export function rankCandidates(candidates: FixCandidate[], vampireDomains: ReadonlySet<string>): FixCandidate[] {
  const seen = new Set<string>();
  const kept: FixCandidate[] = [];
  for (const c of candidates) {
    if (c.source !== "unlink") {
      const d = registrableDomain(c.url);
      if (d === null || vampireDomains.has(d)) continue;
      const key = urlKey(c.url);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    kept.push(c);
  }
  const [winner, ...rest] = kept;
  if (!winner) return [];
  rest.sort((a, b) => b.confidence - a.confidence || SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source]);
  return [winner, ...rest];
}

async function runSource(source: FixSourceFn, ctx: ResurrectContext): Promise<FixCandidate | null> {
  try {
    return await source(ctx);
  } catch {
    return null;
  }
}

/** Find fix candidates for a finding. */
export async function resurrect(
  finding: Finding,
  ports: Ports,
  config: NecroConfig,
  options?: ResurrectOptions,
): Promise<FixCandidate[]> {
  const ctx = createResurrectContext(finding, ports, config, options);
  const found: FixCandidate[] = [];
  const add = (c: FixCandidate | null): void => {
    if (c) found.push(c);
  };

  switch (finding.verdict) {
    case "vampire":
      add(await runSource(snapshotPin, ctx));
      break;
    case "wanderer":
      add(await runSource(liveRedirect, ctx));
      break;
    case "ghost":
    case "zombie": {
      add(await runSource(liveRedirect, ctx));
      add(await runSource(archivedRedirect, ctx));
      // A redirect suggestion (not auto-applicable) must not hide the pin.
      const redirectFound = found.some((c) => c.autoApply);
      add(await runSource(githubRename, ctx));
      add(await runSource(githubMove, ctx));
      add(await runSource(sitemapMatch, ctx));
      if (finding.verdict !== "ghost" || !redirectFound) add(await runSource(snapshotPin, ctx));
      break;
    }
    default:
      return [];
  }

  const ranked = rankCandidates(found, ctx.vampireDomains);
  // Links that run code and unverified owner warnings are only ever suggested (C10, R9.3).
  if (runsCode(finding) || finding.reasonCode === "namespace-available") {
    return ranked.map((c) => ({ ...c, autoApply: false }));
  }
  return ranked;
}
