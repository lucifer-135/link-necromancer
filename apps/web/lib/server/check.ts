/**
 * POST /api/check: decides one batch of at most 20 planned targets with core
 * `checkUrls` (séance off) and streams each finding as NDJSON the moment it
 * settles, then the fix candidates of fixable findings.
 *
 * Only targets from a plan are accepted: the scan token must verify and be
 * younger than 30 minutes, and every target's tag must verify. Deciding stops
 * at 120 s and fix searches at 200 s; what is left is streamed as `unchecked`
 * or `fix-timeout`. The server never invents a verdict.
 */

import {
  checkUrls as coreCheckUrls,
  InMemoryCache,
  resurrect as coreResurrect,
  Scheduler,
  type SchedulerLike,
} from "@link-necromancer/core";
import type { Finding, Ports, Runtime, Verdict } from "@link-necromancer/core/pure";
import type { CheckEvent, CheckRequestTarget } from "../api-types";
import { LIMITS, WEB_CONFIG } from "../config";
import { errorResponse, toErrorResponse } from "../http/errors";
import { guardRequest } from "../http/guard";
import type { RateLimiter } from "../rate-limit";
import { verifyTag, verifyToken, type TokenPayload } from "../scan-token";
import type { ServerConfig } from "../server-config";
import { encodeFinding } from "../wire";

export const CHECK_MAX_BODY_BYTES = 32 * 1024;
export const MAX_URL_CHARS = 2048;
const MAX_KEY_CHARS = 4096;
const MAX_TAG_CHARS = 64;

const FIXABLE: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie", "wanderer"]);

export interface CheckDeps {
  config: ServerConfig;
  limiter: RateLimiter;
  /** The request's ports, built around its scheduler (lib/ports/index.ts in production). */
  makePorts(scheduler: SchedulerLike): Ports;
  /** Injectable for tests; core `checkUrls` and `resurrect` by default. */
  checkUrls?: typeof coreCheckUrls;
  resurrect?: typeof coreResurrect;
  now?: () => number;
  checkDeadlineMs?: number;
  fixDeadlineMs?: number;
  appOrigin?: string;
}

// ── Validation ──────────────────────────────────────────────────────────────

// Fixed-shape pattern with bounded quantifiers: linear time.
const ISO_DATE =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

/** An ISO 8601 calendar date or UTC/offset date-time that parses to a real instant. */
export function isIsoDate(value: string): boolean {
  return value.length <= 40 && ISO_DATE.test(value) && Number.isFinite(Date.parse(value));
}

type Invalid = { ok: false; response: Response };

function invalid(status: number, code: string, message: string): Invalid {
  return { ok: false, response: errorResponse(status, code, message) };
}

/** Verifies the scan token: 401 `bad-token` or `expired-token`. */
export function checkToken(
  value: unknown,
  key: Buffer,
  now: number,
): { ok: true; payload: TokenPayload } | Invalid {
  if (typeof value !== "string" || value === "") {
    return invalid(401, "bad-token", "This scan's token is missing or not valid. Start the scan again.");
  }
  const result = verifyToken(value, key, now);
  if (result === "bad") return invalid(401, "bad-token", "This scan's token is missing or not valid. Start the scan again.");
  if (result === "expired") return invalid(401, "expired-token", "This scan expired. Start it again.");
  return { ok: true, payload: result };
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parseTargets(value: unknown): { ok: true; targets: CheckRequestTarget[] } | Invalid {
  if (!Array.isArray(value) || value.length === 0) {
    return invalid(400, "invalid-request", "Send between 1 and 20 targets.");
  }
  if (value.length > LIMITS.batchSize) return invalid(400, "too-many-targets", "Send at most 20 targets per request.");
  const targets: CheckRequestTarget[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) return invalid(400, "invalid-request", "Each target needs a key, a URL and a tag.");
    const { key, url, tag, linkedAt } = raw;
    if (typeof key !== "string" || typeof url !== "string" || typeof tag !== "string") {
      return invalid(400, "invalid-request", "Each target needs a key, a URL and a tag.");
    }
    if (url.length > MAX_URL_CHARS) return invalid(400, "url-too-long", "A URL is longer than 2,048 characters.");
    if (key.length > MAX_KEY_CHARS || tag.length > MAX_TAG_CHARS) {
      return invalid(400, "invalid-request", "A target key or tag is too long.");
    }
    if (linkedAt !== undefined && (typeof linkedAt !== "string" || !isIsoDate(linkedAt))) {
      return invalid(400, "invalid-date", "linkedAt must be an ISO 8601 date.");
    }
    const t: CheckRequestTarget = { key, url, tag };
    if (linkedAt !== undefined) t.linkedAt = linkedAt;
    targets.push(t);
  }
  return { ok: true, targets };
}

// ── Streaming ───────────────────────────────────────────────────────────────

function timer(ms: number): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const handle = setTimeout(() => controller.abort(new Error("Deadline passed.")), ms);
  return { signal: controller.signal, clear: () => clearTimeout(handle) };
}

/**
 * Resolves once `work` settles or `signal` aborts, whichever is first, and
 * calls exactly one of the handlers.
 */
function settleOnce<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  handlers: { value(v: T): void; error(): void; abort(): void },
): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", onAbort);
      fn();
      resolve();
    };
    const onAbort = (): void => finish(handlers.abort);
    if (signal.aborted) {
      finish(handlers.abort);
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    let started: Promise<T>;
    try {
      started = work();
    } catch {
      finish(handlers.error);
      return;
    }
    started.then(
      (v) => finish(() => handlers.value(v)),
      () => finish(handlers.error),
    );
  });
}

export function createCheckHandler(deps: CheckDeps): (req: Request) => Promise<Response> {
  const checkUrls = deps.checkUrls ?? coreCheckUrls;
  const resurrect = deps.resurrect ?? coreResurrect;
  const now = deps.now ?? Date.now;

  return async (req) => {
    const guarded = await guardRequest(req, {
      methods: ["POST"],
      maxBodyBytes: CHECK_MAX_BODY_BYTES,
      serverConfig: deps.config,
      limiter: deps.limiter,
      ...(deps.appOrigin !== undefined ? { appOrigin: deps.appOrigin } : {}),
    });
    if (!guarded.ok) return guarded.response;

    try {
      const body = guarded.body;
      if (!isRecord(body)) return errorResponse(400, "invalid-request", "Send a JSON object.");
      const token = checkToken(body.scanToken, guarded.config.keys.token, now());
      if (!token.ok) return token.response;
      const parsed = parseTargets(body.targets);
      if (!parsed.ok) return parsed.response;
      const { sid } = token.payload;
      const tagKey = guarded.config.keys.tag;
      if (!parsed.targets.every((t) => verifyTag(sid, t.key, t.url, t.linkedAt, t.tag, tagKey))) {
        return errorResponse(401, "bad-tag", "A target in this request was not issued by the plan.");
      }
      return stream(parsed.targets, req.signal);
    } catch (err) {
      return toErrorResponse(err);
    }
  };

  function stream(targets: CheckRequestTarget[], requestSignal: AbortSignal): Response {
    const encoder = new TextEncoder();
    const cancelled = new AbortController();
    let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
    let closed = false;
    const write = (event: CheckEvent): void => {
      if (closed || sink === undefined) return;
      try {
        sink.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      } catch {
        closed = true;
      }
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        sink = controller;
      },
      cancel() {
        closed = true;
        cancelled.abort();
      },
    });

    const fixTimer = timer(deps.fixDeadlineMs ?? LIMITS.fixDeadlineMs);
    const decideTimer = timer(deps.checkDeadlineMs ?? LIMITS.checkDeadlineMs);
    const fixSignal = AbortSignal.any([requestSignal, cancelled.signal, fixTimer.signal]);
    const decideSignal = AbortSignal.any([fixSignal, decideTimer.signal]);
    const scheduler = new Scheduler();
    const runtime: Runtime = { scheduler, cache: new InMemoryCache(), signal: decideSignal };
    const ports = deps.makePorts(scheduler);
    const fixJobs: Promise<void>[] = [];

    const findFixes = (key: string, finding: Finding): Promise<void> =>
      settleOnce(() => resurrect(finding, ports, WEB_CONFIG, { scheduler, signal: fixSignal }), fixSignal, {
        value: (fixes) => write({ type: "fixes", key, fixes }),
        error: () => write({ type: "fixes", key, fixes: [] }),
        abort: () => write({ type: "fix-timeout", key }),
      });

    const decide = (t: CheckRequestTarget): Promise<void> => {
      const unchecked = (): void => write({ type: "unchecked", key: t.key, reason: "time-limit" });
      const target = t.linkedAt === undefined ? { url: t.url } : { url: t.url, linkedAt: new Date(t.linkedAt) };
      return settleOnce(() => checkUrls([target], { seance: { enabled: false } }, ports, runtime), decideSignal, {
        value: ([found]) => {
          if (found === undefined) return unchecked();
          const finding: Finding = { ...found, occurrences: [] };
          write({ type: "finding", key: t.key, finding: encodeFinding(finding), checkedAt: new Date(now()).toISOString() });
          if (FIXABLE.has(finding.verdict) && finding.fixes.length === 0) fixJobs.push(findFixes(t.key, finding));
        },
        error: unchecked,
        abort: unchecked,
      });
    };

    void (async () => {
      try {
        await Promise.all(targets.map(decide));
        await Promise.all(fixJobs);
        write({ type: "done" });
      } finally {
        fixTimer.clear();
        decideTimer.clear();
        if (!closed && sink !== undefined) {
          closed = true;
          try {
            sink.close();
          } catch {
            // Already closed by the reader.
          }
        }
      }
    })();

    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
}
