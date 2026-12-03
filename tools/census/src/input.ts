/**
 * Census input: `tools/census/repos.json` (R11.1).
 *
 * Error messages name the field by index only, never the slug text, so that
 * no output of the census names a repository.
 */

import { createHash } from "node:crypto";
import { isValidOwner } from "@link-necromancer/core";

export interface CensusInput {
  /** Day the sample was chosen, `YYYY-MM-DD`. */
  selectedAt: string;
  /** How the sample was chosen, in the maintainer's own words. */
  method: string;
  /** Repository slugs, `owner/name`. */
  repos: string[];
}

export const MAX_INPUT_BYTES = 1024 * 1024;
export const MAX_REPOS = 2000;
export const MAX_METHOD_LENGTH = 1000;

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FIELDS = new Set(["selectedAt", "method", "repos"]);

export type InputRule =
  | "too-large"
  | "not-utf8"
  | "not-json"
  | "not-object"
  | "unknown-field"
  | "type"
  | "date"
  | "empty"
  | "control-character"
  | "too-long"
  | "too-many"
  | "slug"
  | "duplicate"
  | "names-repository";

export class CensusInputError extends Error {
  readonly path: string;
  readonly rule: InputRule;

  constructor(path: string, rule: InputRule, detail: string) {
    super(`census input ${path}: ${detail}`);
    this.name = "CensusInputError";
    this.path = path;
    this.rule = rule;
  }
}

/** True when `slug` is `owner/name` with a valid GitHub owner and repository name. */
export function isValidSlug(slug: string): boolean {
  const slash = slug.indexOf("/");
  if (slash === -1 || slug.indexOf("/", slash + 1) !== -1) return false;
  const owner = slug.slice(0, slash);
  const name = slug.slice(slash + 1);
  return isValidOwner(owner) && NAME_RE.test(name);
}

/** True for C0 and C1 controls and the line and paragraph separators. */
export function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) return true;
  }
  return false;
}

export function isValidDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export function parseInput(bytes: Uint8Array): CensusInput {
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new CensusInputError("$", "too-large", `larger than ${MAX_INPUT_BYTES} bytes`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CensusInputError("$", "not-utf8", "not valid UTF-8");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new CensusInputError("$", "not-json", "not valid JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new CensusInputError("$", "not-object", "must be a JSON object");
  }
  for (const key of Object.keys(doc)) {
    if (!FIELDS.has(key)) {
      throw new CensusInputError("$", "unknown-field", "has a field other than selectedAt, method and repos");
    }
  }
  const record = doc as Record<string, unknown>;

  const selectedAt = record["selectedAt"];
  if (typeof selectedAt !== "string" || !isValidDate(selectedAt)) {
    throw new CensusInputError("selectedAt", "date", "must be a calendar date YYYY-MM-DD");
  }

  const method = record["method"];
  if (typeof method !== "string") {
    throw new CensusInputError("method", "type", "must be a string");
  }
  if (method.trim() === "") throw new CensusInputError("method", "empty", "must not be empty");
  if (hasControlCharacter(method)) {
    throw new CensusInputError("method", "control-character", "must not contain control characters");
  }
  if (method.length > MAX_METHOD_LENGTH) {
    throw new CensusInputError("method", "too-long", `longer than ${MAX_METHOD_LENGTH} characters`);
  }

  const repos = record["repos"];
  if (!Array.isArray(repos)) throw new CensusInputError("repos", "type", "must be an array");
  if (repos.length > MAX_REPOS) {
    throw new CensusInputError("repos", "too-many", `more than ${MAX_REPOS} repositories`);
  }
  const seen = new Set<string>();
  const slugs: string[] = [];
  repos.forEach((slug: unknown, i) => {
    const path = `repos[${i}]`;
    if (typeof slug !== "string" || !isValidSlug(slug)) {
      throw new CensusInputError(path, "slug", "is not a valid owner/name slug");
    }
    const key = slug.toLowerCase();
    if (seen.has(key)) throw new CensusInputError(path, "duplicate", "repeats an earlier entry");
    seen.add(key);
    slugs.push(slug);
  });

  const lowerMethod = method.toLowerCase();
  const named = slugs.findIndex((s) => lowerMethod.includes(s.toLowerCase()));
  if (named !== -1) {
    throw new CensusInputError("method", "names-repository", `contains the slug at repos[${named}]`);
  }

  return { selectedAt, method, repos: slugs };
}

/** SHA-256 of the canonical JSON of the input: sorted keys, repos in list order. */
export function inputDigest(input: CensusInput): string {
  const canonical = JSON.stringify({
    method: input.method,
    repos: [...input.repos],
    selectedAt: input.selectedAt,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
