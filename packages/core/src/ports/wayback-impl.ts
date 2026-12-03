/**
 * Production WaybackClient.
 *
 * Every request carries a User-Agent (web.archive.org answers 400 without
 * one) and goes through guardedFetch (SSRF guard) inside the
 * process-wide WaybackSlot (1 concurrent, at least 2 s between requests,
 * exponential backoff on 429).
 *
 * Because this client takes the WaybackSlot itself, callers must NOT also
 * wrap its methods in `Scheduler.run('web.archive.org', ...)`: the slot has a
 * single permit, so a nested acquire would wait forever. guardedFetch is
 * given a pass-through scheduler for the same reason.
 *
 * A 429 is retried through the slot's backoff up to `maxAttempts` times in
 * total; after that `RateLimitedError` is thrown to the caller.
 */

import { DEFAULT_USER_AGENT } from "../check/http-check.js";
import { guardedFetch, type SchedulerLike } from "../check/ssrf.js";
import { getWaybackSlot } from "../scheduler/index.js";
import type { DnsResolver } from "./dns.js";
import type { HttpClient, HttpResponse } from "./http.js";
import {
  RateLimitedError,
  type CaptureResponse,
  type CdxCapture,
  type CdxQueryOptions,
  type WaybackClient,
} from "./wayback.js";

export const CDX_ENDPOINT = "https://web.archive.org/cdx/search/cdx";
const CAPTURE_BASE = "https://web.archive.org/web/";
const DAY_MS = 86_400_000;
const DEFAULT_MAX_ATTEMPTS = 3;

/** The part of WaybackSlot this client needs; injectable for tests. */
export interface SlotLike {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export interface WaybackClientImplOptions {
  http: HttpClient;
  dns: DnsResolver;
  /** Defaults to the process-wide WaybackSlot, looked up on every call. */
  slot?: SlotLike;
  /** Total attempts on repeated 429 before RateLimitedError is thrown. Default 3. */
  maxAttempts?: number;
}

const passThrough: SchedulerLike = { run: (_host, fn) => fn() };

/** Formats a Date as a CDX timestamp (YYYYMMDDHHmmss, UTC). */
function cdxTimestamp(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

export function buildCdxUrl(url: string, options: CdxQueryOptions): string {
  const p = new URLSearchParams();
  p.set("url", url);
  p.set("output", "json");
  p.set("fl", "timestamp,statuscode,original");

  if (options.statusFilter && options.statusFilter.length > 0) {
    const codes = options.statusFilter.map((s) => String(Math.trunc(s)));
    p.append("filter", codes.length === 1 ? `statuscode:${codes[0]}` : `statuscode:(${codes.join("|")})`);
  }

  let from: number | undefined;
  let to: number | undefined;
  if (options.nearDate && options.windowDays !== undefined) {
    from = options.nearDate.getTime() - options.windowDays * DAY_MS;
    to = options.nearDate.getTime() + options.windowDays * DAY_MS;
  }
  if (options.after) {
    const a = options.after.getTime() + 1000;
    from = from === undefined ? a : Math.max(from, a);
  }
  if (options.before) {
    const b = options.before.getTime() - 1000;
    to = to === undefined ? b : Math.min(to, b);
  }
  if (from !== undefined) p.set("from", cdxTimestamp(new Date(from)));
  if (to !== undefined) p.set("to", cdxTimestamp(new Date(to)));

  if (options.sort === "closest" && options.nearDate) {
    p.set("sort", "closest");
    p.set("closest", cdxTimestamp(options.nearDate));
  }

  if (options.limit !== undefined) {
    const n = Math.max(1, Math.trunc(options.limit));
    p.set("limit", String(options.sort === "newest" ? -n : n));
  }
  // sort 'newest' without a limit fetches the full ascending list; it is reversed after parsing.

  return `${CDX_ENDPOINT}?${p.toString()}`;
}

export function parseCdxRows(text: string): CdxCapture[] {
  if (text.trim() === "") return [];
  const json: unknown = JSON.parse(text);
  if (!Array.isArray(json)) throw new Error("CDX response is not a JSON array");
  if (json.length === 0) return [];

  const header = json[0];
  if (!Array.isArray(header)) throw new Error("CDX response has no header row");
  const iTs = header.indexOf("timestamp");
  const iStatus = header.indexOf("statuscode");
  const iUrl = header.indexOf("original");
  if (iTs < 0 || iStatus < 0 || iUrl < 0) throw new Error("CDX header is missing a field");

  const out: CdxCapture[] = [];
  for (const row of json.slice(1)) {
    if (!Array.isArray(row)) continue;
    const ts = row[iTs];
    const st = row[iStatus];
    const u = row[iUrl];
    if (typeof ts !== "string" || !/^\d{14}$/.test(ts) || typeof u !== "string") continue;
    if (typeof st !== "string" || !/^\d{3}$/.test(st)) continue;
    out.push({ timestamp: ts, status: Number(st), url: u });
  }
  return out;
}

/** Retry-After in whole seconds (delta-seconds or HTTP-date); 0 when absent. */
function retryAfterSeconds(headers: Record<string, string>): number {
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (raw === undefined) return 0;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? 0 : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function withoutLocation(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== "location") out[k] = v;
  return out;
}

const RATE_LIMITED = Symbol("rate-limited");
type RateLimited = { [RATE_LIMITED]: true; retryAfter: number };

export function createWaybackClient(opts: WaybackClientImplOptions): WaybackClient {
  const ports = { http: opts.http, dns: opts.dns };
  const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const slot = (): SlotLike => opts.slot ?? getWaybackSlot();

  /**
   * One guarded request inside the slot. A 429 is thrown as RateLimitedError
   * so the slot backs off and retries, until the last attempt, whose 429 is
   * returned and rethrown here, outside the slot.
   */
  async function politely<T>(attempt: () => Promise<{ response: HttpResponse; value: () => Promise<T> }>): Promise<T> {
    let attempts = 0;
    const result = await slot().run(async (): Promise<T | RateLimited> => {
      attempts++;
      const { response, value } = await attempt();
      if (response.status === 429) {
        const retryAfter = retryAfterSeconds(response.headers);
        if (attempts < maxAttempts) throw new RateLimitedError(retryAfter);
        return { [RATE_LIMITED]: true, retryAfter };
      }
      return value();
    });
    if (typeof result === "object" && result !== null && RATE_LIMITED in result) {
      throw new RateLimitedError((result as RateLimited).retryAfter);
    }
    return result as T;
  }

  return {
    cdxQuery(url: string, options: CdxQueryOptions): Promise<CdxCapture[]> {
      const target = buildCdxUrl(url, options);
      return politely(async () => {
        const { response } = await guardedFetch(
          target,
          { method: "GET", redirect: "manual", headers: { "User-Agent": DEFAULT_USER_AGENT } },
          ports,
          passThrough,
        );
        return {
          response,
          value: async () => {
            if (response.status !== 200) throw new Error(`CDX query failed: HTTP ${response.status}`);
            const rows = parseCdxRows(await response.bodyText());
            return options.sort === "newest" ? rows.reverse() : rows;
          },
        };
      });
    },

    fetchCapture(timestamp: string, url: string): Promise<CaptureResponse> {
      if (!/^\d{1,14}$/.test(timestamp)) {
        return Promise.reject(new TypeError(`Invalid CDX timestamp: ${timestamp}`));
      }
      const target = `${CAPTURE_BASE}${timestamp}id_/${url}`;
      return politely(async () => {
        // The archived redirect is the evidence, so the capture's own 3xx must
        // be returned, not followed. The HTTP port is wrapped so guardedFetch
        // sees no Location and treats the 3xx as final; the guard still runs.
        let location: string | undefined;
        const noFollow: HttpClient = {
          async fetch(u, o) {
            const r = await ports.http.fetch(u, o);
            if (r.status >= 300 && r.status < 400) {
              location = r.headers["location"] ?? r.headers["Location"];
              return { ...r, headers: withoutLocation(r.headers) };
            }
            return r;
          },
        };
        const { response } = await guardedFetch(
          target,
          { method: "GET", redirect: "manual", headers: { "User-Agent": DEFAULT_USER_AGENT } },
          { http: noFollow, dns: ports.dns },
          passThrough,
        );
        return {
          response,
          value: async () => {
            const headers = { ...response.headers };
            if (location !== undefined) headers["location"] = location;
            return { status: response.status, headers, body: await response.bodyText() };
          },
        };
      });
    },
  };
}
