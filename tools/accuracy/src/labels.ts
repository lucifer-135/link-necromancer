/**
 * The labelled list in links.json: real links whose verdict a person has
 * confirmed by hand. `confirmed` stays false until that person has opened the
 * link and agrees with `expected`; the script refuses to print a rate from
 * unconfirmed entries unless it runs with --draft.
 */

import { VERDICT_PRECEDENCE, type Verdict } from "@link-necromancer/core";

export interface LabelledLink {
  url: string;
  /** ISO date (YYYY-MM-DD or full timestamp) the link was first added, when known. */
  linkedAt?: string;
  expected: Verdict;
  /** What the person saw when they checked the link. */
  note: string;
  confirmed: boolean;
}

export class LabelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LabelError";
  }
}

const FIELDS = new Set(["url", "linkedAt", "expected", "note", "confirmed"]);

function isVerdict(value: unknown): value is Verdict {
  return typeof value === "string" && (VERDICT_PRECEDENCE as readonly string[]).includes(value);
}

function parseEntry(value: unknown, n: number): LabelledLink {
  const at = `entry ${n}`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new LabelError(`${at}: not an object`);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!FIELDS.has(key)) throw new LabelError(`${at}: unknown field "${key}"`);
  }

  const { url, linkedAt, expected, note, confirmed } = record;
  if (typeof url !== "string") throw new LabelError(`${at}: url must be a string`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new LabelError(`${at}: url is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new LabelError(`${at}: url must be http(s)`);

  if (!isVerdict(expected)) {
    throw new LabelError(`${at}: expected must be one of ${VERDICT_PRECEDENCE.join(", ")} (got ${JSON.stringify(expected)})`);
  }
  if (typeof note !== "string" || note.trim() === "") throw new LabelError(`${at}: note must be a non-empty string`);
  if (typeof confirmed !== "boolean") throw new LabelError(`${at}: confirmed must be true or false`);

  const entry: LabelledLink = { url, expected, note, confirmed };
  if (linkedAt !== undefined) {
    if (typeof linkedAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(linkedAt) || !Number.isFinite(Date.parse(linkedAt))) {
      throw new LabelError(`${at}: linkedAt must be an ISO date`);
    }
    entry.linkedAt = linkedAt;
  }
  return entry;
}

/** Validates the parsed links.json. Throws LabelError naming the first bad entry (1-based). */
export function parseLabels(value: unknown): LabelledLink[] {
  if (!Array.isArray(value)) throw new LabelError("links.json must hold an array of entries");
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = parseEntry(item, index + 1);
    if (seen.has(entry.url)) throw new LabelError(`entry ${index + 1}: ${entry.url} is listed twice`);
    seen.add(entry.url);
    return entry;
  });
}
