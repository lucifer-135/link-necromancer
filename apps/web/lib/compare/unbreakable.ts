/**
 * Adapter from the core unbreakable-links data (`links.lock` entries,
 * runs-code kinds, archive history) to what the screen shows.
 *
 * A `links.lock` comes from the scanned repository, so every value is
 * hostile even after the core validator accepted it: each field is checked
 * again here, cut to 300 characters, stripped of control, bidi and markup,
 * and kept only when it is the type and form the screen expects. The view
 * carries recorded facts only; nothing in it can change a verdict.
 */

import {
  LOCK_LIMITS,
  cleanLockTitle,
  type ExecutionKind,
  type Finding,
  type Occurrence,
} from "@link-necromancer/core/pure";
import type { LockView } from "../api-types";

export type { LockView };

/** Longest string taken from a lock entry: the core title limit. */
export const LOCK_STRING_MAX: number = LOCK_LIMITS.maxTitle;

const SNAPSHOT_HOST = "web.archive.org";
const SNAPSHOT_PATH = /^\/web\/\d{14}(?:id_)?\//;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** An HTML tag, comment, doctype or processing instruction. */
const TAG = /<\/?[A-Za-z!?][^<>]*>/g;

/** Short names for what a code-running link does, shown after "Runs code". */
export const RUNS_CODE_LABELS: Readonly<Record<ExecutionKind, string>> = Object.freeze({
  "pipe-to-shell": "curl | sh",
  "git-clone": "git clone",
  "package-install": "package install",
  "script-src": "<script src>",
  "workflow-uses": "uses:",
});

function capWithEllipsis(value: string): string {
  if (value.length <= LOCK_STRING_MAX) return value;
  let cut = value.slice(0, LOCK_STRING_MAX - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** The title as plain text: no control, bidi or markup, whitespace collapsed, at most 300 characters. */
function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let current: string | null = value;
  // Each pass removes at least one tag or ends the loop, so it terminates.
  for (;;) {
    current = cleanLockTitle(current);
    if (current === null) return undefined;
    const stripped = current.replace(TAG, "");
    if (stripped === current) return current;
    current = stripped;
  }
}

/** Parsed http(s) URL without credentials, or undefined. */
function httpUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > LOCK_LIMITS.maxUrl) return undefined;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  if (u.username !== "" || u.password !== "") return undefined;
  return u;
}

/**
 * The serialized form is used, never the raw string: the URL parser drops
 * tabs and newlines and percent-encodes controls, `<` and `>`.
 */
function finalUrlOf(value: unknown): string | undefined {
  const u = httpUrl(value);
  return u === undefined ? undefined : capWithEllipsis(u.href);
}

/** A snapshot link is kept only whole, over https, as a capture on web.archive.org. */
function snapshotUrlOf(snapshot: unknown): string | undefined {
  if (typeof snapshot !== "object" || snapshot === null) return undefined;
  const u = httpUrl(Object.getOwnPropertyDescriptor(snapshot, "url")?.value);
  if (u === undefined || u.protocol !== "https:" || u.hostname !== SNAPSHOT_HOST || u.port !== "") return undefined;
  if (!SNAPSHOT_PATH.test(u.pathname)) return undefined;
  return u.href.length <= LOCK_STRING_MAX ? u.href : undefined;
}

function writtenAtOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !ISO_RE.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? value : undefined;
}

function own(o: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(o, key)?.value;
}

/**
 * Maps a core `LockEntry` to a `LockView`. `writtenAt` is the entry's
 * `linkedAt`: when the link was written. Unknown fields are ignored.
 */
export function lockViewFrom(entry: unknown): LockView | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
  const fingerprint = own(entry, "fingerprint");
  const view: LockView = { hasFingerprint: typeof fingerprint === "object" && fingerprint !== null };
  const writtenAt = writtenAtOf(own(entry, "linkedAt"));
  const title = cleanTitle(own(entry, "title"));
  const finalUrl = finalUrlOf(own(entry, "finalUrl"));
  const snapshotUrl = snapshotUrlOf(own(entry, "snapshot"));
  if (writtenAt !== undefined) view.writtenAt = writtenAt;
  if (title !== undefined) view.title = title;
  if (finalUrl !== undefined) view.finalUrl = finalUrl;
  if (snapshotUrl !== undefined) view.snapshotUrl = snapshotUrl;
  return view;
}

/** The runs-code label for an occurrence, or undefined for an ordinary link. */
export function runsCodeLabel(o: Occurrence): string | undefined {
  const kind = o.execution;
  if (kind === undefined || !Object.hasOwn(RUNS_CODE_LABELS, kind)) return undefined;
  return RUNS_CODE_LABELS[kind];
}

/**
 * Core's archive-history answer: true when its Wayback query found no capture
 * at any time, false when one exists, undefined when the check did not run.
 */
export function coreNoRecord(f: Finding): boolean | undefined {
  switch (f.evidence.archiveHistory) {
    case "never-captured":
      return true;
    case "captured":
      return false;
    default:
      return undefined;
  }
}
