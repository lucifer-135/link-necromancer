/**
 * Tool error codes (requirements R10.4) and the error type tool handlers throw.
 */

export const ERROR_CODES = [
  "INVALID_ARGUMENT",
  "WORKSPACE_ROOT_UNKNOWN",
  "PATH_OUTSIDE_WORKSPACE",
  "PATH_NOT_FOUND",
  "NOT_A_GIT_REPO",
  "UNKNOWN_REF",
  "LIMIT_EXCEEDED",
  "BUSY",
  "TIMEOUT",
  "CONFIG_INVALID",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * An error whose code and message may be shown to the client. The message is
 * still masked, sanitized and capped by `toolError` before it is sent.
 */
export class ToolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
