/**
 * Server configuration: reads the environment once, checks the two secrets and
 * derives the scan-token and target-tag keys. Server-only (uses node:crypto).
 */

import { hkdfSync } from "node:crypto";

type Missing = "NECRO_SERVER_SECRET" | "GITHUB_TOKEN";

export type ServerConfig =
  | { ok: true; githubToken: string; keys: { token: Buffer; tag: Buffer }; demoRepo: string }
  /** `message` is for visitors and names no variable; `logMessage` is for the server log and names the missing ones. */
  | { ok: false; missing: Missing[]; message: string; logMessage: string };

/** What visitors read, on the pages and in the 503 body, while scans are off. */
export const SCANS_OFF_MESSAGE = "Scans are off on this server. You can still open the demo scan.";

export const MIN_SECRET_CHARS = 32;
const HKDF_SALT = "link-necromancer/web";
const TOKEN_LABEL = "scan-token/v1";
const TAG_LABEL = "target-tag/v1";

/** HKDF-SHA256 with a distinct label per key, so a tag can never verify as a token. */
export function deriveKeys(secret: string): { token: Buffer; tag: Buffer } {
  return {
    token: Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, TOKEN_LABEL, 32)),
    tag: Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, TAG_LABEL, 32)),
  };
}

let memo: { secret?: string; token?: string; demo?: string; config: ServerConfig } | undefined;

/**
 * Builds the server configuration. The result is memoised for the process and
 * recomputed only when the relevant variables change. Only `logMessage` names
 * the missing variables, and neither message holds a value.
 */
export function loadServerConfig(env: Record<string, string | undefined>): ServerConfig {
  const secret = env.NECRO_SERVER_SECRET;
  const token = env.GITHUB_TOKEN;
  const demo = env.NEXT_PUBLIC_DEMO_REPO;
  if (memo && memo.secret === secret && memo.token === token && memo.demo === demo)
    return memo.config;

  const missing: Missing[] = [];
  if (secret === undefined || secret.length < MIN_SECRET_CHARS) missing.push("NECRO_SERVER_SECRET");
  if (token === undefined || token.trim() === "") missing.push("GITHUB_TOKEN");

  const config: ServerConfig =
    missing.length > 0 || secret === undefined || token === undefined
      ? {
          ok: false,
          missing,
          message: SCANS_OFF_MESSAGE,
          logMessage: `Scans are off: this server has no ${missing.join(" or ")} set. See apps/web/README.md.`,
        }
      : { ok: true, githubToken: token, keys: deriveKeys(secret), demoRepo: demo ?? "" };

  memo = { secret, token, demo, config };
  return config;
}
