/**
 * CI failure signal (R13.7).
 *
 * `shouldFail` is true when any finding has confidence >= failOnMinConfidence
 * (default 0.8) and a verdict at or above the failOn severity (default
 * 'vampire'). Severity order: vampire > ghost > zombie > wanderer.
 * `alive` and `unknown` findings never fail a build, whatever failOn says,
 * because unknown is never counted as dead. failOn 'none' always returns false.
 */

import { DEFAULT_NECRO_CONFIG, type NecroConfig } from "../config.js";
import { compareVerdicts, type Verdict } from "../verdicts.js";
import type { Finding } from "../types.js";

const FAILING_VERDICTS: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie", "wanderer"]);

export function shouldFail(findings: Finding[], config: NecroConfig): boolean {
  const failOn = config.failOn ?? DEFAULT_NECRO_CONFIG.failOn;
  if (failOn === "none") return false;
  const minConfidence = config.failOnMinConfidence ?? DEFAULT_NECRO_CONFIG.failOnMinConfidence;

  return findings.some(
    (f) =>
      FAILING_VERDICTS.has(f.verdict) &&
      compareVerdicts(f.verdict, failOn) <= 0 &&
      f.confidence >= minConfidence,
  );
}
