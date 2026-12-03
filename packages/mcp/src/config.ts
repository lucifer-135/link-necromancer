/**
 * Workspace config for `scan_path` (requirements R5.7, R11.8).
 *
 * Reads `<root>/necromancer.config.json` through core's contained read (at
 * most 64 KiB). Only the keys below are taken; unknown keys and
 * `concurrency` are ignored, because the Scheduler is shared by all calls.
 * Values are checked by core `validateConfig`, so `ignoreUrls` entries stay
 * wildcard patterns, never regular expressions. Any failure is
 * CONFIG_INVALID. `seance.maxLinks` is capped at 25.
 */
import fs from "node:fs";
import path from "node:path";
import {
  NecroError,
  resolveConfig,
  validateConfig,
  type NecroConfig,
  type ResolvedNecroConfig,
} from "@link-necromancer/core";
import { CONFIG_FILE_NAME, MAX_CONFIG_BYTES, readContained } from "@link-necromancer/core/node";
import { ToolError } from "./errors.js";

export { CONFIG_FILE_NAME, MAX_CONFIG_BYTES };

export const MCP_MAX_SEANCE_LINKS = 25;

const TOP_KEYS = ["ignoreUrls", "seance", "fix", "failOnMinConfidence", "failOn", "timeoutMs"] as const;
const NESTED_KEYS: Readonly<Record<string, readonly string[]>> = {
  seance: ["enabled", "driftThreshold", "maxLinks"],
  fix: ["minConfidence", "pinDrift", "style"],
};

function invalid(message: string): ToolError {
  return new ToolError("CONFIG_INVALID", `${CONFIG_FILE_NAME}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** The accepted keys of `parsed`, copied into fresh objects; everything else is dropped. */
function pick(parsed: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of TOP_KEYS) {
    if (!own(parsed, key)) continue;
    const value = parsed[key];
    const nested = NESTED_KEYS[key];
    if (nested !== undefined && isRecord(value)) {
      const inner: Record<string, unknown> = {};
      for (const k of nested) if (own(value, k)) inner[k] = value[k];
      out[key] = inner;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function withMcpCaps(config: ResolvedNecroConfig): ResolvedNecroConfig {
  return {
    ...config,
    seance: { ...config.seance, maxLinks: Math.min(config.seance.maxLinks ?? MCP_MAX_SEANCE_LINKS, MCP_MAX_SEANCE_LINKS) },
  };
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.promises.lstat(file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw invalid("could not be read");
  }
}

/** The resolved config for `root` (canonical workspace root). */
export async function loadWorkspaceConfig(root: string): Promise<ResolvedNecroConfig> {
  if (!(await exists(path.join(root, CONFIG_FILE_NAME)))) return withMcpCaps(resolveConfig({}));

  const read = await readContained(root, CONFIG_FILE_NAME, { maxBytes: MAX_CONFIG_BYTES });
  if (read.status === "skipped") {
    if (read.reason === "too-large") throw invalid("larger than 64 KiB");
    if (read.reason === "binary") throw invalid("is not a text file");
    if (read.reason === "symlink" || read.reason === "outside-root")
      throw invalid("must be a regular file inside the workspace, not a link");
    throw invalid("could not be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.content.toString("utf8"));
  } catch {
    throw invalid("is not valid JSON");
  }
  if (!isRecord(parsed)) throw invalid("must be a JSON object");

  let config: NecroConfig;
  try {
    config = validateConfig(pick(parsed));
  } catch (err) {
    if (err instanceof NecroError) throw new ToolError("CONFIG_INVALID", err.message);
    throw err;
  }
  return withMcpCaps(resolveConfig(config));
}
