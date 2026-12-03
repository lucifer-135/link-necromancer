/**
 * Configuration shape for Link Necromancer core, with defaults, a merge helper
 * and a validator for untrusted config files.
 */

import { VERDICT_PRECEDENCE, type Verdict } from "./verdicts.js";
import { compileWildcard } from "./wildcard.js";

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
   * Wildcard patterns (see src/wildcard.ts): `*` matches any run of
   * characters, everything else is literal, and a pattern must match the whole
   * canonical URL. Never regular expressions, because a config file can come
   * from a hostile repository. Matching URLs are recorded as unknown/skipped.
   */
  ignoreUrls?: string[];
  /**
   * Globs (POSIX paths relative to the scan root) selecting the files to scan.
   * Core does not apply them; surfaces own the defaults and the matching.
   */
  include?: string[];
  /** Globs excluding files from the scan; applied by surfaces like `include`. */
  exclude?: string[];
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
 * A config with every core option populated. `include` and `exclude` stay
 * optional: core has no defaults for them, the surfaces that select files do.
 */
export type ResolvedNecroConfig = Required<
  Omit<NecroConfig, "ignoreUrls" | "include" | "exclude">
> & { ignoreUrls: string[]; include?: string[]; exclude?: string[] };

/**
 * Complete default configuration with all optional fields populated.
 * Consumers may read this directly or call `resolveConfig()`.
 */
export const DEFAULT_NECRO_CONFIG: ResolvedNecroConfig = {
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
export function resolveConfig(user: NecroConfig): ResolvedNecroConfig {
  const resolved: ResolvedNecroConfig = {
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
  if (user.include !== undefined) resolved.include = user.include;
  if (user.exclude !== undefined) resolved.exclude = user.exclude;
  return resolved;
}

// ── ignoreUrls ────────────────────────────────────────────────────────────────

/**
 * Compiles `ignoreUrls` into one predicate over canonical URLs. Each entry is
 * a wildcard pattern matched against the whole canonical URL in linear time.
 */
export function ignoreMatcher(patterns: readonly string[] | undefined): (canonicalUrl: string) => boolean {
  const matchers = (patterns ?? []).map(compileWildcard);
  if (matchers.length === 0) return () => false;
  return (canonicalUrl) => matchers.some((m) => m.test(canonicalUrl));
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

// ── validateConfig ────────────────────────────────────────────────────────────

/**
 * Limits applied by `validateConfig`. Config files come from repositories
 * that may be hostile, so pattern lists are bounded in count and length.
 */
export const CONFIG_LIMITS = Object.freeze({
  /** Maximum entries in each of ignoreUrls, include and exclude. */
  maxPatterns: 200,
  /** Maximum characters in one pattern. */
  maxPatternLength: 500,
  timeoutMs: Object.freeze({ min: 1_000, max: 30_000 }),
  maxLinks: Object.freeze({ min: 1, max: 10_000 }),
  concurrencyGlobal: Object.freeze({ min: 1, max: 64 }),
  concurrencyPerHost: Object.freeze({ min: 1, max: 16 }),
});

const REPORT_FORMATS: readonly ReportFormat[] = ["json", "sarif", "markdown", "patch"];
const FAIL_ON_VALUES: readonly (Verdict | "none")[] = [...VERDICT_PRECEDENCE, "none"];
const FIX_STYLES: readonly NonNullable<FixConfig["style"]>[] = ["replace", "annotate"];
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const MAX_MESSAGE_LENGTH = 300;
const MAX_KEY_ECHO = 60;

type Obj = Record<string, unknown>;

/** Renders a key path for an error message: printable ASCII only, bounded. */
function showPath(path: string): string {
  const clean = path.replace(/[^\x20-\x7e]/g, "?");
  return clean.length > MAX_KEY_ECHO ? `${clean.slice(0, MAX_KEY_ECHO)}...` : clean;
}

function fail(path: string, problem: string): never {
  const where = path === "" ? "config" : showPath(path);
  const message = `Invalid config: ${where}: ${problem}`;
  throw new NecroError(message.slice(0, MAX_MESSAGE_LENGTH), "INVALID_CONFIG");
}

function join(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

function isPlainObject(value: unknown): value is Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Checks own keys of `obj`: no prototype keys, none outside `allowed`. */
function checkKeys(obj: Obj, allowed: readonly string[], path: string): void {
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (PROTOTYPE_KEYS.has(key)) fail(join(path, key), "prototype keys are not allowed");
  }
  for (const key of keys) {
    if (!allowed.includes(key)) fail(join(path, key), "unknown key");
  }
}

function objectAt(value: unknown, path: string): Obj {
  if (!isPlainObject(value)) fail(path, "must be an object");
  return value;
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path, "must be a boolean");
  return value;
}

function numberAt(value: unknown, path: string, min: number, max: number, integer: boolean): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(path, "must be a finite number");
  if (integer && !Number.isInteger(value)) fail(path, "must be an integer");
  if (value < min || value > max) fail(path, `must be between ${min} and ${max}`);
  return value;
}

function enumAt<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    fail(path, `must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

/** True when `s` contains a C0 control character or DEL. */
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** A bounded list of non-empty pattern strings without control characters. */
function patternsAt(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) fail(path, "must be an array of strings");
  if (value.length > CONFIG_LIMITS.maxPatterns) {
    fail(path, `must have at most ${CONFIG_LIMITS.maxPatterns} entries`);
  }
  const out: string[] = [];
  value.forEach((item: unknown, i: number) => {
    const at = `${path}[${i}]`;
    if (typeof item !== "string") fail(at, "must be a string");
    if (item.length === 0) fail(at, "must not be empty");
    if (item.length > CONFIG_LIMITS.maxPatternLength) {
      fail(at, `must be at most ${CONFIG_LIMITS.maxPatternLength} characters`);
    }
    if (hasControlChar(item)) fail(at, "must not contain control characters");
    out.push(item);
  });
  return out;
}

function validateSeance(value: unknown, path: string): SeanceConfig {
  const obj = objectAt(value, path);
  checkKeys(obj, ["enabled", "driftThreshold", "maxLinks"], path);
  const out: SeanceConfig = {};
  if (obj.enabled !== undefined) out.enabled = booleanAt(obj.enabled, join(path, "enabled"));
  if (obj.driftThreshold !== undefined) {
    out.driftThreshold = numberAt(obj.driftThreshold, join(path, "driftThreshold"), 0, 1, false);
  }
  if (obj.maxLinks !== undefined) {
    const { min, max } = CONFIG_LIMITS.maxLinks;
    out.maxLinks = numberAt(obj.maxLinks, join(path, "maxLinks"), min, max, true);
  }
  return out;
}

function validateFix(value: unknown, path: string): FixConfig {
  const obj = objectAt(value, path);
  checkKeys(obj, ["minConfidence", "pinDrift", "style"], path);
  const out: FixConfig = {};
  if (obj.minConfidence !== undefined) {
    out.minConfidence = numberAt(obj.minConfidence, join(path, "minConfidence"), 0, 1, false);
  }
  if (obj.pinDrift !== undefined) out.pinDrift = booleanAt(obj.pinDrift, join(path, "pinDrift"));
  if (obj.style !== undefined) out.style = enumAt(obj.style, join(path, "style"), FIX_STYLES);
  return out;
}

function validateConcurrency(value: unknown, path: string): NonNullable<NecroConfig["concurrency"]> {
  const obj = objectAt(value, path);
  checkKeys(obj, ["global", "perHost"], path);
  const out: NonNullable<NecroConfig["concurrency"]> = {};
  if (obj.global !== undefined) {
    const { min, max } = CONFIG_LIMITS.concurrencyGlobal;
    out.global = numberAt(obj.global, join(path, "global"), min, max, true);
  }
  if (obj.perHost !== undefined) {
    const { min, max } = CONFIG_LIMITS.concurrencyPerHost;
    out.perHost = numberAt(obj.perHost, join(path, "perHost"), min, max, true);
  }
  return out;
}

const TOP_LEVEL_KEYS: readonly string[] = [
  "$schema",
  "ignoreUrls",
  "include",
  "exclude",
  "seance",
  "fix",
  "failOnMinConfidence",
  "format",
  "concurrency",
  "timeoutMs",
  "failOn",
];

/**
 * Checks an untrusted value (usually parsed `necromancer.config.json`) and
 * returns a fresh `NecroConfig` holding only the keys that were present.
 *
 * Throws `NecroError` with code `INVALID_CONFIG` naming the offending key for
 * unknown keys, prototype keys (`__proto__`, `constructor`, `prototype`),
 * wrong types, numbers out of range, and over-long or too many patterns.
 * `ignoreUrls` entries are wildcard patterns, so any string without control
 * characters is a valid one. `$schema` is accepted (as a string) and
 * dropped. Run it before any network activity.
 */
export function validateConfig(value: unknown): NecroConfig {
  const obj = objectAt(value, "");
  checkKeys(obj, TOP_LEVEL_KEYS, "");
  if (obj.$schema !== undefined && typeof obj.$schema !== "string") fail("$schema", "must be a string");

  const out: NecroConfig = {};
  if (obj.ignoreUrls !== undefined) out.ignoreUrls = patternsAt(obj.ignoreUrls, "ignoreUrls");
  if (obj.include !== undefined) out.include = patternsAt(obj.include, "include");
  if (obj.exclude !== undefined) out.exclude = patternsAt(obj.exclude, "exclude");
  if (obj.seance !== undefined) out.seance = validateSeance(obj.seance, "seance");
  if (obj.fix !== undefined) out.fix = validateFix(obj.fix, "fix");
  if (obj.failOnMinConfidence !== undefined) {
    out.failOnMinConfidence = numberAt(obj.failOnMinConfidence, "failOnMinConfidence", 0, 1, false);
  }
  if (obj.format !== undefined) out.format = enumAt(obj.format, "format", REPORT_FORMATS);
  if (obj.concurrency !== undefined) out.concurrency = validateConcurrency(obj.concurrency, "concurrency");
  if (obj.timeoutMs !== undefined) {
    const { min, max } = CONFIG_LIMITS.timeoutMs;
    out.timeoutMs = numberAt(obj.timeoutMs, "timeoutMs", min, max, true);
  }
  if (obj.failOn !== undefined) out.failOn = enumAt(obj.failOn, "failOn", FAIL_ON_VALUES);
  return out;
}
