/**
 * Parser for `necromancer.config.json`.
 *
 * The config is data from a repository that may be untrusted. It is parsed
 * with `JSON.parse` only; this module never loads code. Every key is
 * optional; missing keys take the core defaults. `$schema` is ignored and
 * other unknown keys give warnings and are dropped. Values are checked by
 * core `validateConfig`, which throws `NecroError('INVALID_CONFIG')` naming
 * the key.
 */

import {
  NecroError,
  resolveConfig,
  validateConfig,
  type NecroConfig,
  type ResolvedNecroConfig,
} from "../config.js";

export const CONFIG_FILE_NAME = "necromancer.config.json";
/** Larger config files are rejected (mcp-and-power R11.8). */
export const MAX_CONFIG_BYTES = 64 * 1024;

export const DEFAULT_INCLUDE: readonly string[] = Object.freeze([
  "**/*.{md,mdx,html,htm}",
  "**/package.json",
  // Workflow files hold `uses:` lines, which run code (unbreakable-links R7.1).
  ".github/workflows/*.{yml,yaml}",
]);
export const DEFAULT_EXCLUDE: readonly string[] = Object.freeze(["**/node_modules/**", "**/.git/**", ".necromancer/**"]);

/** failOn values that make sense for CI; core also accepts `alive` and `unknown`, which never fail. */
const FAIL_ON = ["vampire", "ghost", "zombie", "wanderer", "none"];

/** Keys known to core `validateConfig`, by object path. */
const KNOWN_KEYS: Readonly<Record<string, readonly string[]>> = {
  "": [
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
  ],
  seance: ["enabled", "driftThreshold", "maxLinks"],
  fix: ["minConfidence", "pinDrift", "style"],
  concurrency: ["global", "perHost"],
};

/** Left in place so core rejects them; never copied by assignment. */
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface SurfaceConfig extends ResolvedNecroConfig {
  include: string[];
  exclude: string[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Copies `obj` keeping known keys (and prototype keys, as own properties, so
 * core can reject them). Unknown keys become warnings.
 */
function stripUnknown(obj: Record<string, unknown>, at: string, warn: (key: string) => void): Record<string, unknown> {
  const known = Object.hasOwn(KNOWN_KEYS, at) ? KNOWN_KEYS[at] : [];
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    const keyPath = at === "" ? key : `${at}.${key}`;
    if (!known.includes(key) && !PROTOTYPE_KEYS.has(key)) {
      warn(keyPath);
      continue;
    }
    const value = obj[key];
    const copy = at === "" && key !== "" && Object.hasOwn(KNOWN_KEYS, key) && isObject(value) ? stripUnknown(value, key, warn) : value;
    Object.defineProperty(out, key, { value: copy, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function invalid(source: string, message: string): never {
  throw new NecroError(`${source}: ${message}`.slice(0, 400), "INVALID_CONFIG");
}

/**
 * Parses config text. `source` names the file in messages and warnings.
 * Returns the fully resolved config plus `include` and `exclude`.
 */
export function parseConfigText(text: string, source: string): { config: SurfaceConfig; warnings: string[] } {
  if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) {
    invalid(source, `file is larger than ${MAX_CONFIG_BYTES} bytes`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
  } catch (err) {
    invalid(source, `not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isObject(json)) invalid(source, "config must be a JSON object");

  const warnings: string[] = [];
  const stripped = stripUnknown(json, "", (key) => warnings.push(`${source}: unknown key "${key}" ignored`));
  if (stripped.failOn !== undefined && !FAIL_ON.includes(stripped.failOn as string)) {
    invalid(source, `failOn: must be one of ${FAIL_ON.join(", ")}`);
  }

  let validated: NecroConfig;
  try {
    validated = validateConfig(stripped);
  } catch (err) {
    if (err instanceof NecroError) invalid(source, err.message);
    throw err;
  }
  return {
    config: {
      ...resolveConfig(validated),
      include: validated.include ?? [...DEFAULT_INCLUDE],
      exclude: validated.exclude ?? [...DEFAULT_EXCLUDE],
    },
    warnings,
  };
}
