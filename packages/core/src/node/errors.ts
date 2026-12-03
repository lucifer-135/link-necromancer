/**
 * Error type for the Node helpers (git, file selection, baseline).
 *
 * Messages never contain a canonical path computed from user input, so a
 * caller can show them without revealing where a symlink points.
 */

export type RepoErrorCode =
  | "NOT_FOUND"
  | "OUTSIDE_ROOT"
  | "SYMLINK"
  | "INVALID_PATH"
  | "NOT_A_REPO"
  | "BAD_REF"
  | "MISSING_COMMIT"
  | "GIT_FAILED"
  | "BAD_BASELINE";

export class RepoError extends Error {
  constructor(
    message: string,
    public readonly code: RepoErrorCode,
  ) {
    super(message);
    this.name = "RepoError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
