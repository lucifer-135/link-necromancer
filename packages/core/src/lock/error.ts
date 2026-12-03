/**
 * Error thrown for an invalid lock file or fingerprint.
 *
 * `path` is a JSON path such as `$.links["https://a.dev/"].title`, and `rule`
 * is a short identifier for the rule that failed (for example `title-chars`).
 *
 * Kept in its own module so minhash.ts and validate.ts can both use it
 * without importing each other.
 */
export class LockError extends Error {
  constructor(
    message: string,
    readonly path: string,
    readonly rule: string,
  ) {
    super(`${path}: ${message} (${rule})`);
    this.name = "LockError";
  }
}
