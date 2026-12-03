/**
 * Builds tool results (requirements R8.1, R10.4, R10.5).
 *
 * Success: Notice block, JSON block, structuredContent.
 * Error: isError, Notice block, JSON block, structuredContent { error: { code, message } }.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ToolError, type ErrorCode } from "../errors.js";
import { sanitizeText } from "./sanitize.js";
import { NOTICE } from "./untrusted.js";

export const MAX_ERROR_MESSAGE = 300;

const INTERNAL_MESSAGE = "internal error; see the server log";
const MASK = "***";

/** Environment variables whose values are treated as secrets. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i;
/** Shortest value masked for a secret-named variable other than GITHUB_TOKEN, to avoid masking "1" or "true". */
const MIN_SECRET_LENGTH = 8;
/** Token formats masked even when the value is not in the environment. */
const TOKEN_SHAPES: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{20,255}/g,
  /github_pat_[A-Za-z0-9_]{20,255}/g,
];

type Env = Readonly<Record<string, string | undefined>>;

/** Replaces the value of GITHUB_TOKEN and other secret environment variables, and token-shaped strings, with `***`. */
export function maskSecrets(text: string, env: Env = process.env): string {
  const secrets = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value === "") continue;
    if (name === "GITHUB_TOKEN" || (SECRET_NAME.test(name) && value.length >= MIN_SECRET_LENGTH))
      secrets.add(value);
  }
  let out = text;
  // Longest first, so a secret that contains another is masked whole.
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join(MASK);
  for (const re of TOKEN_SHAPES) out = out.replace(re, MASK);
  return out;
}

export function toolResult(payload: object): CallToolResult {
  return {
    content: [
      { type: "text", text: NOTICE },
      { type: "text", text: JSON.stringify(payload) },
    ],
    structuredContent: payload as Record<string, unknown>,
  };
}

/** One-line, masked, sanitized message of at most 300 characters. */
function safeMessage(message: string, env: Env): string {
  const oneLine = maskSecrets(message, env).replace(/[\r\n\u2028\u2029]+/g, " ");
  const masked = maskSecrets(sanitizeText(oneLine, MAX_ERROR_MESSAGE), env);
  // Masking a one-character token can lengthen the text; a prefix cannot reveal a masked value.
  return masked.length > MAX_ERROR_MESSAGE ? sanitizeText(masked, MAX_ERROR_MESSAGE) : masked;
}

/**
 * Error result. A ToolError keeps its code and its sanitized message; anything
 * else becomes INTERNAL with a fixed message, so stack traces, file paths and
 * library messages never reach the client.
 */
export function toolError(err: unknown, env: Env = process.env): CallToolResult {
  let code: ErrorCode = "INTERNAL";
  let message = INTERNAL_MESSAGE;
  if (err instanceof ToolError) {
    code = err.code;
    message = safeMessage(err.message, env);
  }
  const error = { code, message };
  return {
    isError: true,
    content: [
      { type: "text", text: NOTICE },
      { type: "text", text: JSON.stringify({ error }) },
    ],
    structuredContent: { error },
  };
}
