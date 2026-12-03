/**
 * Séance (Step 9): compare the live page with its Wayback capture from
 * around the date the link was first committed (R8).
 *
 * 1. Live text comes from the body the check already buffered, or from one
 *    guardedFetch of the URL when the caller has none.
 * 2. CDX is asked for 200 captures closest to linkedAt within 365 days.
 * 3. Up to 3 captures, closest first, are fetched raw (`id_`). A capture is
 *    used only when it answered 200, is HTML, is not a parking or for-sale
 *    lander, and has at least 25 words of
 *    main text; otherwise the next one is tried.
 * 4. Drift = 1 − Jaccard of 5-word shingles over the full main texts.
 * 5. Stored texts are capped at 20,000 characters each and the word diff is
 *    computed on the capped texts with a time limit.
 *
 * Wayback calls go straight to `ports.wayback`: the production client takes
 * the single web.archive.org slot and retries 429 itself, so wrapping it in
 * `Scheduler.run('web.archive.org', ...)` would deadlock.
 *
 * Archived and live pages are untrusted. They are reduced to plain text and
 * never returned as HTML. runSeance never throws, and an archive failure only
 * ever produces `{ ran: false }`: it does not make a link dead or alive.
 */

import { createTwoFilesPatch } from "diff";
import { guardedFetch } from "../check/ssrf.js";
import { hasParkingSignature } from "../check/parked.js";
import { BROWSER_ACCEPT, DEFAULT_TIMEOUT_MS, DEFAULT_USER_AGENT } from "../check/http-check.js";
import { Scheduler } from "../scheduler/index.js";
import { RateLimitedError } from "../ports/wayback.js";
import type { Ports } from "../ports/index.js";
import type { SeanceConfig } from "../config.js";
import type { Runtime } from "../runtime.js";
import type { SeanceEvidence, SeanceNotRunReason, SeanceResult, ThenRecall } from "../types.js";
import { extractMainText, parseDocument } from "./readability.js";
import { shingleJaccard, tokenize } from "./shingle.js";
import { SEANCE_MAX_CAPTURE_ATTEMPTS, rankCapturesNear, rawCaptureUrl, seanceCdxOptions } from "./cdx.js";

export { applySeance } from "./apply.js";
export { allocateSeanceBudget } from "./budget.js";

/** Below this many words on either side the séance says nothing about drift. */
export const MIN_SEANCE_WORDS = 25;
/** Cap on `liveText` and `archiveText`, and on the text the word diff sees. */
export const MAX_SEANCE_TEXT_CHARS = 20_000;
/** Cap on `liveTitle` and `archiveTitle`. */
export const MAX_TITLE_CHARS = 300;
/** Time limit for the word diff (the `timeout` option of the diff package). */
export const DEFAULT_DIFF_TIMEOUT_MS = 1_000;

/**
 * The parts of the scan Runtime the séance uses. The scheduler is used for
 * the live fetch only and defaults to a new Scheduler.
 */
export type SeanceRuntime = Pick<Runtime, "scheduler" | "signal">;

export interface RunSeanceOptions {
  /** Body of the final 200 response the check already buffered. */
  liveBody?: string | Uint8Array;
  /** Timeout for the live fetch when no body is given. Default 10 000 ms. */
  timeoutMs?: number;
  /** Time limit for the word diff. Default 1 000 ms. */
  diffTimeoutMs?: number;
  userAgent?: string;
}

/** C0/C1 controls and the bidi embedding, override, isolate and mark characters. */
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Cuts `text` to at most `max` UTF-16 units without splitting a surrogate pair. */
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

/** Whitespace to single spaces, controls and bidi characters removed, trimmed. */
function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").replace(CONTROL_OR_BIDI, "").replace(/ {2,}/g, " ").trim();
}

/**
 * Page title for evidence: control and bidi characters removed, whitespace
 * collapsed, at most 300 characters. Null when nothing is left.
 */
export function sanitizeTitle(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const clean = capText(cleanText(raw), MAX_TITLE_CHARS).trim();
  return clean === "" ? null : clean;
}

function pageTitle(html: string): string | null {
  try {
    return sanitizeTitle(parseDocument(html).querySelector("title")?.textContent);
  } catch {
    return null;
  }
}

function header(headers: Record<string, string>, name: string): string | undefined {
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return undefined;
}

/** True for an HTML content type, or, without one, a body that looks like HTML. */
function isHtml(headers: Record<string, string>, body: string): boolean {
  const type = header(headers, "content-type") ?? header(headers, "x-archive-orig-content-type");
  if (type !== undefined && type.trim() !== "") return /\btext\/html\b|\bapplication\/xhtml\+xml\b/i.test(type);
  return /<(?:!doctype\s+html|html|head|body)[\s>]/i.test(body.slice(0, 2048));
}

interface PageText {
  /** Full main text, used for drift. */
  text: string;
  words: number;
}

function mainText(html: string): PageText {
  const text = cleanText(extractMainText(html));
  return { text, words: tokenize(text).length };
}

function liveSignal(timeoutMs: number, signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function liveHtml(
  url: string,
  ports: Pick<Ports, "http" | "dns">,
  runtime: SeanceRuntime,
  options: RunSeanceOptions,
): Promise<string | undefined> {
  const given = options.liveBody;
  if (given !== undefined) return typeof given === "string" ? given : new TextDecoder("utf-8").decode(given);

  const scheduler = runtime.scheduler ?? new Scheduler();
  const signal = liveSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, runtime.signal);
  const { response } = await guardedFetch(
    url,
    {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT, Accept: BROWSER_ACCEPT },
      signal,
    },
    ports,
    scheduler,
  );
  if (response.status !== 200) return undefined;
  const body = await response.bodyText();
  return isHtml(response.headers, body) ? body : undefined;
}

function wordLines(text: string): string {
  const words = text.split(" ").filter((w) => w !== "");
  return words.length === 0 ? "" : `${words.join("\n")}\n`;
}

/**
 * Unified diff of the two texts with one word per line, archive as old and
 * live as new. Empty when the diff runs out of time.
 */
function wordDiff(archiveText: string, liveText: string, timeoutMs: number): string {
  const patch = createTwoFilesPatch("archive", "live", wordLines(archiveText), wordLines(liveText), undefined, undefined, {
    context: 3,
    timeout: Math.max(0, timeoutMs),
  });
  return patch ?? "";
}

/**
 * A run stopped for another cause (aborted, invalid date, live page not 200
 * HTML, live fetch failed) carries no reason.
 */
const notRun = (reason?: SeanceNotRunReason): { ran: false; reason?: SeanceNotRunReason } =>
  reason === undefined ? { ran: false } : { ran: false, reason };

/** Tracks why the tried captures were unusable, to name a reason when none is used. */
class CaptureMisses {
  private failed = false;
  private answered = false;
  private short = false;
  fetchFailed(): void {
    this.failed = true;
  }
  unusable(): void {
    this.answered = true;
  }
  tooShort(): void {
    this.answered = true;
    this.short = true;
  }
  /**
   * Too little text wins, since the archive did answer. Archive unavailable
   * only when every tried capture fetch failed. Otherwise no capture.
   */
  reason(): SeanceNotRunReason {
    if (this.short) return "page-too-short";
    if (this.failed && !this.answered) return "archive-unavailable";
    return "no-capture";
  }
}

/**
 * Runs one séance for a URL whose final response was 200. Returns
 * `{ ran: false }` when séance is disabled, the live page or every tried
 * capture is unusable, either side has fewer than 25 words, or any request
 * fails, with `reason` set when the cause is one of `SeanceNotRunReason`.
 * Never throws.
 */
export async function runSeance(
  url: string,
  linkedAt: Date,
  ports: Pick<Ports, "http" | "dns" | "wayback">,
  config: SeanceConfig,
  runtime: SeanceRuntime = {},
  options: RunSeanceOptions = {},
): Promise<SeanceResult> {
  try {
    return await seance(url, linkedAt, ports, config, runtime, options);
  } catch {
    return notRun();
  }
}

async function seance(
  url: string,
  linkedAt: Date,
  ports: Pick<Ports, "http" | "dns" | "wayback">,
  config: SeanceConfig,
  runtime: SeanceRuntime,
  options: RunSeanceOptions,
): Promise<SeanceResult> {
  if (config.enabled === false) return notRun("disabled");
  if (!Number.isFinite(linkedAt.getTime()) || runtime.signal?.aborted) return notRun();

  const liveBody = await liveHtml(url, ports, runtime, options);
  if (liveBody === undefined) return notRun();
  const live = mainText(liveBody);
  if (live.words < MIN_SEANCE_WORDS) return notRun("page-too-short");

  if (runtime.signal?.aborted) return notRun();
  let listed;
  try {
    listed = await ports.wayback.cdxQuery(url, seanceCdxOptions(linkedAt));
  } catch {
    return notRun("archive-unavailable");
  }
  const captures = rankCapturesNear(listed, linkedAt).slice(0, SEANCE_MAX_CAPTURE_ATTEMPTS);
  const misses = new CaptureMisses();

  for (const capture of captures) {
    if (runtime.signal?.aborted) return notRun();
    const original = capture.url || url;
    let response;
    try {
      response = await ports.wayback.fetchCapture(capture.timestamp, original);
    } catch (err) {
      // The client has already backed off and retried; asking again now only adds load.
      if (err instanceof RateLimitedError) return notRun("archive-unavailable");
      misses.fetchFailed();
      continue;
    }
    if (response.status !== 200 || !isHtml(response.headers, response.body) || hasParkingSignature(response.body)) {
      misses.unusable();
      continue;
    }
    const archive = mainText(response.body);
    if (archive.words < MIN_SEANCE_WORDS) {
      misses.tooShort();
      continue;
    }

    const drift = 1 - shingleJaccard(live.text, archive.text);
    const liveText = capText(live.text, MAX_SEANCE_TEXT_CHARS);
    const archiveText = capText(archive.text, MAX_SEANCE_TEXT_CHARS);
    const evidence: SeanceEvidence = {
      snapshotTimestamp: capture.timestamp,
      snapshotUrl: rawCaptureUrl(capture.timestamp, original),
      drift,
      liveText,
      archiveText,
      wordDiff: wordDiff(archiveText, liveText, options.diffTimeoutMs ?? DEFAULT_DIFF_TIMEOUT_MS),
      liveTitle: pageTitle(liveBody),
      archiveTitle: pageTitle(response.body),
    };
    return { ran: true, evidence };
  }
  return notRun(misses.reason());
}

/**
 * The archived main text of `url` closest to `linkedAt`: the nearest 200
 * HTML capture within 365 days whose main text is not empty and that is not
 * a parking or for-sale lander, trying up to 3
 * captures. Unlike `runSeance` it needs no live page, so it works for links
 * that are gone. Returns `{ ran: false }` when there is no such capture, the
 * archive fails, `linkedAt` is invalid or the signal aborts, with `reason`
 * set as for `runSeance` ("page-too-short" here means no main text at all).
 * Never throws.
 */
export async function recallThen(
  url: string,
  linkedAt: Date,
  ports: Pick<Ports, "wayback">,
  runtime: Pick<Runtime, "signal"> = {},
): Promise<ThenRecall> {
  try {
    if (!Number.isFinite(linkedAt.getTime()) || runtime.signal?.aborted) return notRun();
    let listed;
    try {
      listed = await ports.wayback.cdxQuery(url, seanceCdxOptions(linkedAt));
    } catch {
      return notRun("archive-unavailable");
    }
    const misses = new CaptureMisses();
    for (const capture of rankCapturesNear(listed, linkedAt).slice(0, SEANCE_MAX_CAPTURE_ATTEMPTS)) {
      if (runtime.signal?.aborted) return notRun();
      const original = capture.url || url;
      let response;
      try {
        response = await ports.wayback.fetchCapture(capture.timestamp, original);
      } catch (err) {
        if (err instanceof RateLimitedError) return notRun("archive-unavailable");
        misses.fetchFailed();
        continue;
      }
      if (response.status !== 200 || !isHtml(response.headers, response.body) || hasParkingSignature(response.body)) {
        misses.unusable();
        continue;
      }
      const archive = mainText(response.body);
      if (archive.words === 0) {
        misses.tooShort();
        continue;
      }
      return {
        ran: true,
        snapshotTimestamp: capture.timestamp,
        snapshotUrl: rawCaptureUrl(capture.timestamp, original),
        archiveText: capText(archive.text, MAX_SEANCE_TEXT_CHARS),
      };
    }
    return notRun(misses.reason());
  } catch {
    return notRun();
  }
}
