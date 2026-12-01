/**
 * Configuration shape for Link Necromancer core, with defaults and a merge helper.
 */

import type { Verdict } from "./verdicts.js";

// ── Report format ─────────────────────────────────────────────────────────────

export type ReportFormat = "json" | "sarif" | "markdown" | "patch";

// ── Sub-configs ───────────────────────────────────────────────────────────────

export interface SeanceConfig {
  /** Default: true */
  enabled?: boolean;
  /** Default: 0.6 */
  driftThreshold?: number;
  /** 100 for CLI/Action, 25 for web. Default: 100 */
  maxLinks?: number;
}

export interface FixConfig {
  /** Default: 0.9 */
  minConfidence?: number;
  /** Default: false; enables snapshot-pin for zombie/content-drift */
  pinDrift?: boolean;
  /** Default: 'replace' */
  style?: "replace" | "annotate";
}

// ── Top-level config ──────────────────────────────────────────────────────────

export interface NecroConfig {
  /**
   * List of regex strings (compiled with `new RegExp(pattern)`).
   * URLs matching any pattern are recorded as unknown/skipped.
   */
  ignoreUrls?: string[];
  seance?: SeanceConfig;
  fix?: FixConfig;
  /** Default: 0.8 */
  failOnMinConfidence?: number;
  /** Default: 'json' */
  format?: ReportFormat;
  concurrency?: {
    /** Default: 16 */
    global?: number;
    /** Default: 2 */
    perHost?: number;
  };
  /** Default: 10000 */
  timeoutMs?: number;
  /**
   * Minimum verdict severity that triggers a CI failure signal.
   * Findings with confidence >= failOnMinConfidence and verdict at or above this
   * severity cause shouldFail() to return true.
   * Severity order (highest to lowest): vampire > ghost > zombie > wanderer.
   * 'none' disables CI failure entirely.
   * Default: 'vampire'
   */
  failOn?: Verdict | "none";
}

// ── Fully-resolved defaults ───────────────────────────────────────────────────

/**
 * Complete default configuration with all optional fields populated.
 * Consumers may read this directly or call `resolveConfig()`.
 */
export const DEFAULT_NECRO_CONFIG: Required<
  Omit<NecroConfig, "ignoreUrls">
> & { ignoreUrls: string[] } = {
  ignoreUrls: [],
  seance: {
    enabled: true,
    driftThreshold: 0.6,
    maxLinks: 100,
  },
  fix: {
    minConfidence: 0.9,
    pinDrift: false,
    style: "replace",
  },
  failOnMinConfidence: 0.8,
  format: "json",
  concurrency: {
    global: 16,
    perHost: 2,
  },
  timeoutMs: 10000,
  failOn: "vampire",
};

/**
 * Merge a user-supplied (possibly partial) `NecroConfig` onto the defaults.
 * Nested objects (seance, fix, concurrency) are shallow-merged field by field
 * so a user override of `seance.driftThreshold` does not wipe `seance.maxLinks`.
 */
export function resolveConfig(user: NecroConfig): Required<
  Omit<NecroConfig, "ignoreUrls">
> & { ignoreUrls: string[] } {
  return {
    ignoreUrls: user.ignoreUrls ?? DEFAULT_NECRO_CONFIG.ignoreUrls,
    seance: {
      ...DEFAULT_NECRO_CONFIG.seance,
      ...user.seance,
    },
    fix: {
      ...DEFAULT_NECRO_CONFIG.fix,
      ...user.fix,
    },
    failOnMinConfidence:
      user.failOnMinConfidence ?? DEFAULT_NECRO_CONFIG.failOnMinConfidence,
    format: user.format ?? DEFAULT_NECRO_CONFIG.format,
    concurrency: {
      ...DEFAULT_NECRO_CONFIG.concurrency,
      ...user.concurrency,
    },
    timeoutMs: user.timeoutMs ?? DEFAULT_NECRO_CONFIG.timeoutMs,
    failOn: user.failOn ?? DEFAULT_NECRO_CONFIG.failOn,
  };
}

// ── NecroError ────────────────────────────────────────────────────────────────

export class NecroError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "INVALID_CONFIG"
      | "UNSUPPORTED_FORMAT"
      | "PATCH_CONFLICT",
  ) {
    super(message);
    this.name = "NecroError";
    // Maintain proper prototype chain in compiled ES5 output.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
