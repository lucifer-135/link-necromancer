/**
 * Archive-only parts of a recall:
 *
 * - `recallThen`: what the page said near the link date, for pages that no
 *   longer answer 200. Closest 200 capture within 365 days, main text through
 *   core `extractMainText`. No live request is made.
 * - `newestCapture`: the newest capture of the URL, any status, for the date
 *   line and the "no record" proof.
 *
 * Both use the core Wayback client as is. It takes the process-wide Wayback
 * slot itself, so nothing here is wrapped in `scheduler.run('web.archive.org')`.
 */

import { extractMainText } from "@link-necromancer/core";
import type { WaybackClient } from "@link-necromancer/core/pure";
import type { ArchiveFacts, ThenRecall } from "../api-types";
import { LIMITS } from "../config";

const CAPTURE_BASE = "https://web.archive.org/web/";
const WINDOW_DAYS = 365;

/** C0/C1 controls and the bidi embedding, override, isolate and mark characters. */
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

function cleanText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").replace(CONTROL_OR_BIDI, "").replace(/ {2,}/g, " ").trim();
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Recall aborted.");
}

/** Rejects as soon as `signal` aborts, whatever `work` is doing. */
function raced<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error("Recall aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * `{ ran: false }` when no usable capture exists. Rejects when the archive
 * fails, rate-limits or the signal aborts, so the caller can say the archive
 * was unavailable instead of claiming there is no copy.
 */
export async function recallThen(
  url: string,
  linkedAt: Date,
  wayback: WaybackClient,
  signal?: AbortSignal,
): Promise<ThenRecall> {
  throwIfAborted(signal);
  const rows = await raced(
    wayback.cdxQuery(url, { statusFilter: [200], nearDate: linkedAt, windowDays: WINDOW_DAYS, sort: "closest", limit: 1 }),
    signal,
  );
  const capture = rows[0];
  if (capture === undefined) return { ran: false };
  throwIfAborted(signal);

  const original = capture.url || url;
  const response = await raced(wayback.fetchCapture(capture.timestamp, original), signal);
  if (response.status !== 200) return { ran: false };
  const archiveText = cleanText(extractMainText(response.body), LIMITS.textCap);
  if (archiveText === "") return { ran: false };
  return {
    ran: true,
    snapshotTimestamp: capture.timestamp,
    snapshotUrl: `${CAPTURE_BASE}${capture.timestamp}id_/${original}`,
    archiveText,
  };
}

/** Newest capture, any status, no date window. Never throws. */
export async function newestCapture(url: string, wayback: WaybackClient, signal?: AbortSignal): Promise<ArchiveFacts> {
  try {
    const rows = await raced(wayback.cdxQuery(url, { sort: "newest", limit: 1 }), signal);
    const newest = rows[0];
    return newest === undefined
      ? { status: "ok" }
      : { status: "ok", newest: { timestamp: newest.timestamp, status: newest.status } };
  } catch {
    return { status: "unavailable" };
  }
}
