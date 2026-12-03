/**
 * GET /api/seance (a recall): fetches what a planned link's page said near
 * the date it was linked, and for pages that answer 200 what it says now.
 *
 * - `want=both`: core `runSeance` (archived capture and live page).
 * - `want=then`: archive only (lib/server/then-recall.ts); no live request.
 * - Both: the newest capture of the URL, for the date line.
 *
 * The tag binds key, URL and date to the scan, so the route cannot be used as
 * an open archive proxy. `want` only picks the cheaper path; it changes no
 * trust decision. A slow or failing archive answers 200 with `ran: false` and
 * `reason: 'archive-unavailable'`, so the browser's queue keeps moving.
 *
 * `lockEstimate`: when `want=both` found no capture and the repository's
 * `links.lock` (re-read at the token's commit) has a fingerprint for the
 * link, the live page is observed with core `observePage` and compared with
 * the fingerprint. The estimate is a display value only; it never changes a
 * verdict, and nothing from an invalid lock is used.
 */

import {
  InMemoryCache,
  observePage as coreObservePage,
  runSeance as coreRunSeance,
  Scheduler,
  type SchedulerLike,
} from "@link-necromancer/core";
import { estimateJaccard, type Ports, type SeanceResult } from "@link-necromancer/core/pure";
import type { ArchiveFacts, RecallResponse, RecallWant, ThenRecall } from "../api-types";
import { LIMITS, WEB_CONFIG } from "../config";
import { errorResponse, jsonResponse, toErrorResponse } from "../http/errors";
import { guardRequest } from "../http/guard";
import { readRawFile } from "../ports/raw";
import type { RateLimiter } from "../rate-limit";
import { verifyTag, type TokenPayload } from "../scan-token";
import type { ServerConfig } from "../server-config";
import { checkToken, isIsoDate, MAX_URL_CHARS } from "./check";
import { readLockAt, sharedLockCache, type LockCache, type ReadRepoFile } from "./lock-cache";
import { newestCapture as coreNewestCapture, recallThen as coreRecallThen } from "./then-recall";

const MAX_KEY_CHARS = 4096;
const MAX_TAG_CHARS = 64;
/** Per-request timeout for observing the live page (tech.md). */
const OBSERVE_TIMEOUT_MS = 10_000;

export interface SeanceDeps {
  config: ServerConfig;
  limiter: RateLimiter;
  /** The request's ports, built around its scheduler (lib/ports/index.ts in production). */
  makePorts(scheduler: SchedulerLike): Ports;
  /** Injectable for tests. */
  runSeance?: typeof coreRunSeance;
  recallThen?: typeof coreRecallThen;
  newestCapture?: typeof coreNewestCapture;
  observePage?: typeof coreObservePage;
  /** Reads a repository file at a pinned commit; defaults to lib/ports/raw.ts over the request's ports. */
  readFile?: ReadRepoFile;
  /** Defaults to the process-wide cache (50 scans). */
  lockCache?: LockCache;
  now?: () => number;
  deadlineMs?: number;
  appOrigin?: string;
}

interface RecallParams {
  url: string;
  date: string;
  key: string;
  scan: string;
  tag: string;
  want: RecallWant;
}

type Parsed = { ok: true; params: RecallParams } | { ok: false; response: Response };

function parseQuery(search: URLSearchParams): Parsed {
  const fail = (code: string, message: string): Parsed => ({ ok: false, response: errorResponse(400, code, message) });
  const url = search.get("url");
  const date = search.get("date");
  const key = search.get("key");
  const tag = search.get("tag");
  const want = search.get("want");
  const scan = search.get("scan") ?? "";
  if (url === null || date === null || key === null || tag === null || want === null) {
    return fail("invalid-request", "A recall needs url, date, key, scan, tag and want.");
  }
  if (want !== "both" && want !== "then") return fail("invalid-request", "want must be both or then.");
  if (url.length > MAX_URL_CHARS) return fail("url-too-long", "The URL is longer than 2,048 characters.");
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return fail("invalid-url", "The URL is not an http or https URL.");
  }
  if (protocol !== "http:" && protocol !== "https:") return fail("invalid-url", "The URL is not an http or https URL.");
  if (!isIsoDate(date)) return fail("invalid-date", "date must be an ISO 8601 date.");
  if (key.length > MAX_KEY_CHARS || tag.length > MAX_TAG_CHARS) return fail("invalid-request", "The key or tag is too long.");
  return { ok: true, params: { url, date, key, scan, tag, want } };
}

/** Resolves with `work`'s value, or with `onAbort()` as soon as `signal` aborts. Never rejects. */
function untilAbort<T>(work: () => Promise<T>, signal: AbortSignal, onAbort: () => T, onError: () => T): Promise<T> {
  if (signal.aborted) return Promise.resolve(onAbort());
  return new Promise<T>((resolve) => {
    let done = false;
    const finish = (value: T): void => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", aborted);
      resolve(value);
    };
    const aborted = (): void => finish(onAbort());
    signal.addEventListener("abort", aborted, { once: true });
    let started: Promise<T>;
    try {
      started = work();
    } catch {
      finish(onError());
      return;
    }
    started.then(
      (v) => finish(signal.aborted ? onAbort() : v),
      () => finish(signal.aborted ? onAbort() : onError()),
    );
  });
}

export function createSeanceHandler(deps: SeanceDeps): (req: Request) => Promise<Response> {
  const runSeance = deps.runSeance ?? coreRunSeance;
  const recallThen = deps.recallThen ?? coreRecallThen;
  const newestCapture = deps.newestCapture ?? coreNewestCapture;
  const observePage = deps.observePage ?? coreObservePage;
  const lockCache = deps.lockCache ?? sharedLockCache;
  const now = deps.now ?? Date.now;

  return async (req) => {
    const guarded = await guardRequest(req, {
      methods: ["GET"],
      serverConfig: deps.config,
      limiter: deps.limiter,
      ...(deps.appOrigin !== undefined ? { appOrigin: deps.appOrigin } : {}),
    });
    if (!guarded.ok) return guarded.response;

    try {
      const search = new URL(req.url).searchParams;
      const token = checkToken(search.get("scan") ?? "", guarded.config.keys.token, now());
      if (!token.ok) return token.response;
      const parsed = parseQuery(search);
      if (!parsed.ok) return parsed.response;
      const { url, date, key, tag, want } = parsed.params;
      if (!verifyTag(token.payload.sid, key, url, date, tag, guarded.config.keys.tag)) {
        return errorResponse(401, "bad-tag", "This link was not issued by the plan of this scan.");
      }
      return jsonResponse(await recall(url, new Date(date), key, want, token.payload, req.signal));
    } catch (err) {
      return toErrorResponse(err);
    }
  };

  /**
   * 1 − the estimated Jaccard similarity between the lock's fingerprint for
   * the link and a fresh fingerprint of the live page, or undefined when the
   * lock has none, is invalid or unreadable, or the page cannot be observed.
   */
  async function lockEstimate(
    key: string,
    token: TokenPayload,
    ports: Ports,
    scheduler: SchedulerLike,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    const hash = key.indexOf("#");
    const canonicalUrl = hash === -1 ? key : key.slice(0, hash);
    const readFile: ReadRepoFile =
      deps.readFile ?? ((ref, path, maxBytes, s) => readRawFile({ http: ports.http, dns: ports.dns, scheduler }, ref, path, maxBytes, s));
    const ref = { owner: token.o, repo: token.r, sha: token.sha };
    const lock = await lockCache.get(token.sid, () => readLockAt(readFile, ref, now(), signal));
    const recorded = lock?.links.get(canonicalUrl)?.fingerprint;
    if (recorded === null || recorded === undefined || signal.aborted) return undefined;

    const observed = await observePage(
      { canonicalUrl, linkedAt: null },
      ports,
      { cache: new InMemoryCache(), scheduler, signal },
      { archive: false, timeoutMs: OBSERVE_TIMEOUT_MS },
    );
    if (!observed.ok || observed.fingerprint === null) return undefined;
    const drift = 1 - estimateJaccard(recorded, observed.fingerprint);
    return Number.isFinite(drift) && drift >= 0 && drift <= 1 ? drift : undefined;
  }

  async function recall(
    url: string,
    linkedAt: Date,
    key: string,
    want: RecallWant,
    token: TokenPayload,
    requestSignal: AbortSignal,
  ): Promise<RecallResponse> {
    const deadline = new AbortController();
    const handle = setTimeout(() => deadline.abort(new Error("Recall deadline passed.")), deps.deadlineMs ?? LIMITS.recallDeadlineMs);
    const signal = AbortSignal.any([requestSignal, deadline.signal]);
    try {
      const scheduler = new Scheduler();
      const ports = deps.makePorts(scheduler);
      let failed = false;
      const markFailed = <T>(value: T) => (): T => {
        failed = true;
        return value;
      };

      const response: RecallResponse = { key, want, archive: { status: "unavailable" } };
      if (want === "both") {
        const seance = await untilAbort<SeanceResult>(
          () => runSeance(url, linkedAt, ports, WEB_CONFIG.seance ?? {}, { scheduler, signal }),
          signal,
          markFailed({ ran: false }),
          markFailed({ ran: false }),
        );
        response.seance = seance.ran ? seance : { ran: false };
      } else {
        response.then = await untilAbort<ThenRecall>(
          () => recallThen(url, linkedAt, ports.wayback, signal),
          signal,
          markFailed({ ran: false }),
          markFailed({ ran: false }),
        );
      }

      if (failed) {
        response.reason = "archive-unavailable";
        return response;
      }
      response.archive = await untilAbort<ArchiveFacts>(
        () => newestCapture(url, ports.wayback, signal),
        signal,
        () => ({ status: "unavailable" }),
        () => ({ status: "unavailable" }),
      );
      // Only a séance that found no capture; live text exists only for want=both.
      if (response.seance?.ran === false) {
        const estimate = await untilAbort<number | undefined>(
          () => lockEstimate(key, token, ports, scheduler, signal),
          signal,
          () => undefined,
          () => undefined,
        );
        if (estimate !== undefined) response.lockEstimate = estimate;
      }
      return response;
    } finally {
      clearTimeout(handle);
    }
  }
}
