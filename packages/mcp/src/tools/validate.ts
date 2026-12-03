/**
 * Argument validation for the four tools (requirements R6.5, R7.2, R10.1-R10.3).
 *
 * Pure: no file system, Git or network access, so it can run before any side
 * effect. Every failure is ToolError('INVALID_ARGUMENT', '<field>: <rule>').
 */
import { RepoError, checkPathInput, isSafeRef } from "@link-necromancer/core/node";
import { ToolError } from "../errors.js";
import { sanitizeText, sanitizeUrl } from "../output/sanitize.js";
import { INPUT_SCHEMAS, MAX_URL_INPUT, type ToolName } from "./schemas.js";

export interface LinkArgs {
  url: string;
  linkedAt?: Date;
}

export interface SeanceArgs {
  url: string;
  date: Date;
}

export interface ScanPathArgs {
  path: string;
  changedSince?: string;
}

export interface ToolArgs {
  check_link: LinkArgs;
  resurrect_link: LinkArgs;
  seance: SeanceArgs;
  scan_path: ScanPathArgs;
}

const DATE_FORMAT =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2})))?$/;
const EARLIEST = Date.UTC(1990, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Characters a URL argument may not contain: controls, space, zero-width and bidi controls. */
const URL_FORBIDDEN =
  /[\u0000-\u0020\u007F-\u009F\u00A0\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const MAX_NAME_IN_MESSAGE = 64;

function invalid(field: string, rule: string): never {
  throw new ToolError("INVALID_ARGUMENT", `${field}: ${rule}`);
}

/** A property name that is safe to echo in an error message. */
function safeName(name: string): string {
  const s = sanitizeText(name.replace(/[\r\n\u2028\u2029]+/g, " "), MAX_NAME_IN_MESSAGE);
  return s === "" ? "(unnamed property)" : s;
}

function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseUrl(field: string, value: string): string {
  if (URL_FORBIDDEN.test(value))
    invalid(field, "must not contain control, whitespace or invisible characters");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid(field, "must be an absolute http or https URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    invalid(field, "scheme must be http or https");
  if (url.username !== "" || url.password !== "")
    invalid(field, "must not contain user information");
  if (sanitizeUrl(value) === null)
    invalid(field, `must have at most ${MAX_URL_INPUT} characters once serialized`);
  return value;
}

function parseDate(field: string, value: string, now: Date): Date {
  const m = DATE_FORMAT.exec(value);
  if (!m) invalid(field, "must be an ISO 8601 date (YYYY-MM-DD) or date-time with offset");
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12) invalid(field, "month out of range");
  if (day < 1 || day > daysInMonth(year, month)) invalid(field, "not a calendar date");
  if (m[4] !== undefined) {
    if (Number(m[4]) > 23) invalid(field, "hour out of range");
    if (Number(m[5]) > 59) invalid(field, "minute out of range");
    if (m[6] !== undefined && Number(m[6]) > 59) invalid(field, "second out of range");
    if (m[8] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59))
      invalid(field, "offset out of range");
  }
  const date = new Date(m[4] === undefined ? `${value}T00:00:00Z` : value);
  const t = date.getTime();
  if (Number.isNaN(t)) invalid(field, "not a valid date");
  if (t < EARLIEST) invalid(field, "must not be before 1990-01-01");
  if (t > now.getTime() + DAY_MS) invalid(field, "must not be more than one day in the future");
  return date;
}

function parsePath(value: string): string {
  try {
    checkPathInput(value);
  } catch (err) {
    if (err instanceof RepoError) invalid("path", err.message.replace(/^invalid path: /, ""));
    throw err;
  }
  return value;
}

function parseRef(value: string): string {
  if (value.startsWith("-")) invalid("changed_since", "must not start with '-'");
  if (!isSafeRef(value)) invalid("changed_since", "must match ^[A-Za-z0-9._/@{}~^-]{1,200}$");
  return value;
}

/** Checks `args` against the tool's input schema: a closed object of bounded strings. */
function checkSchema(tool: ToolName, args: unknown): Record<string, string> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    invalid("arguments", "must be an object");
  }
  const schema = INPUT_SCHEMAS[tool];
  const record = args as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!Object.prototype.hasOwnProperty.call(schema.properties, key))
      invalid(safeName(key), "unknown property");
  }
  for (const key of schema.required) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) invalid(key, "is required");
  }
  const out: Record<string, string> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const value = record[key];
    if (typeof value !== "string") invalid(key, "must be a string");
    const len = codePointLength(value);
    if (prop.minLength !== undefined && len < prop.minLength)
      invalid(key, `must have at least ${prop.minLength} character`);
    if (len > prop.maxLength) invalid(key, `must have at most ${prop.maxLength} characters`);
    out[key] = value;
  }
  return out;
}

/**
 * Validates a tool's arguments and returns them in the form the tool uses
 * (`linked_at` becomes `linkedAt: Date`, `changed_since` becomes `changedSince`).
 */
export function validateArgs<T extends ToolName>(tool: T, args: unknown, now?: Date): ToolArgs[T];
export function validateArgs(
  tool: ToolName,
  args: unknown,
  now: Date = new Date(),
): ToolArgs[ToolName] {
  const a = checkSchema(tool, args);
  switch (tool) {
    case "check_link":
    case "resurrect_link": {
      const out: LinkArgs = { url: parseUrl("url", a.url) };
      if (a.linked_at !== undefined) out.linkedAt = parseDate("linked_at", a.linked_at, now);
      return out;
    }
    case "seance":
      return { url: parseUrl("url", a.url), date: parseDate("date", a.date, now) };
    case "scan_path": {
      const out: ScanPathArgs = { path: parsePath(a.path) };
      if (a.changed_since !== undefined) out.changedSince = parseRef(a.changed_since);
      return out;
    }
  }
}
